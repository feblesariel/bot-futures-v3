const axios=require('axios');
const db=require('../models');
const {decrypt}=require('../utils/crypto');
const {observe}=require('./connection-diagnostics');
const {telegramAvailability}=require('./credential-status');

function explanation(error){
  const status=error.response?.status;
  if(status===403)return 'Telegram rechazó el mensaje (403). Verifique Bot Token y Chat ID y asegúrese de haber iniciado conversación con el bot.';
  if(status===404)return 'Telegram no reconoce el Bot Token. Revíselo en BotFather.';
  if(status===400)return 'Telegram rechazó el Chat ID o el mensaje. Revise la configuración del chat.';
  if(status===429)return 'Telegram limitó temporalmente los mensajes. Intente nuevamente más tarde.';
  return 'No se pudo conectar con Telegram. Revise la red y la configuración.';
}
class TelegramService{
  constructor(events){this.events=events;}
  async availability(){return telegramAvailability(await db.TelegramConfiguration.findOne());}
  async send(text,{strict=false,parseMode}={}){if(process.env.DISABLE_NOTIFICATIONS==='true'){if(strict)throw Object.assign(Error('El envío de notificaciones está deshabilitado en este servidor.'),{status:400,code:'TELEGRAM_DISABLED_BY_SERVER'});return {ok:false,disabled:true};}
    if(typeof text!=='string'||!text.trim())return {ok:false,ignored:true};
    if(text.length>4096)return {ok:false,retryable:false,errorCode:'MESSAGE_TOO_LONG'};
    let x;
    try{
    x=await db.TelegramConfiguration.findOne();
    const availability=telegramAvailability(x);
    if(!availability.ready){if(strict)throw Object.assign(Error(availability.disabled?'Active Telegram antes de probar la conexión.':'Complete las credenciales de Telegram.'),{status:400,code:availability.errorCode});return {ok:false,...availability};}
      let token,chatId;
      try{token=decrypt({ciphertext:x.tokenCiphertext,iv:x.tokenIv,tag:x.tokenTag});chatId=decrypt({ciphertext:x.chatIdCiphertext,iv:x.chatIdIv,tag:x.chatIdTag});}
      catch{throw Object.assign(Error('Credenciales Telegram no utilizables.'),{code:'TELEGRAM_CREDENTIALS_INVALID'});}
      const response=await observe('telegram','sendMessage','api.telegram.org',()=>axios.post(`https://api.telegram.org/bot${token}/sendMessage`,{chat_id:chatId,text,...(parseMode==='HTML'?{parse_mode:'HTML'}:{})},{timeout:10000}));
      if(response.data?.ok!==true || !Number.isInteger(response.data?.result?.message_id))
        throw Object.assign(Error('Telegram response not confirmed'),{response:{status:response.data?.error_code||response.status,data:response.data},code:response.data?.ok===false?'TELEGRAM_RESPONSE_REJECTED':'TELEGRAM_RESPONSE_INVALID'});
      // An ancillary configuration write must not turn API acceptance into a
      // failed send and cause a second physical message.
      if(x.status!=='CONNECTED')await x.update({status:'CONNECTED'}).catch(()=>{});
      return {ok:true,httpStatus:response.status,messageId:response.data.result.message_id};
    }catch(error){
      if(['TELEGRAM_DISABLED','TELEGRAM_CREDENTIALS_REQUIRED'].includes(error.code)){if(strict)throw error;return {ok:false,disabled:error.code==='TELEGRAM_DISABLED',retryable:false,errorCode:error.code};}
      const credentialError=error.code==='TELEGRAM_CREDENTIALS_INVALID'||[401,403,404].includes(error.response?.status)||error.response?.status===400&&/chat not found|bot token|chat_id/i.test(error.response?.data?.description||'');
      const connectionState=credentialError?'INVALID_CREDENTIALS':error.response?.status===400?'MESSAGE_REJECTED':'TEMPORARY_ERROR';
      const message=credentialError?'Telegram no pudo validar las credenciales o el acceso al chat.':explanation(error);if(x&&x.status!==connectionState)await x.update({status:connectionState}).catch(()=>{});
      const httpStatus=Number.isInteger(error.response?.status)?error.response.status:null;
      const retryAfter=Number(error.response?.data?.parameters?.retry_after);
      const retryable=!credentialError&&(httpStatus===429 || httpStatus>=500 || httpStatus===null || error.code==='TELEGRAM_RESPONSE_INVALID');
      const ambiguous=!credentialError&&(httpStatus===null || httpStatus>=500 || error.code==='TELEGRAM_RESPONSE_INVALID');
      const errorCode=credentialError?'TELEGRAM_CREDENTIALS_INVALID':httpStatus===429?'RATE_LIMITED':httpStatus>=500?'TELEGRAM_SERVER_ERROR':
        httpStatus>=400?'TELEGRAM_REJECTED':error.code==='ECONNABORTED'||error.code==='ETIMEDOUT'?'TIMEOUT':'TRANSPORT_UNCONFIRMED';
      await this.events?.add('TELEGRAM_ERROR',message,'WARN',{httpStatus,errorCode,retryable,ambiguous,
        retryAfterMs:Number.isFinite(retryAfter)&&retryAfter>=0?retryAfter*1000:null}).catch(()=>{});
      if(strict)throw Object.assign(Error(message),{status:400,code:'TELEGRAM_CONNECTION_ERROR'});
      return {ok:false,message,httpStatus,errorCode,retryable,ambiguous,
        retryAfterMs:Number.isFinite(retryAfter)&&retryAfter>=0?retryAfter*1000:null};
    }
  }
}
module.exports=TelegramService;
