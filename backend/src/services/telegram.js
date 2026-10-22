const axios=require('axios');
const db=require('../models');
const {decrypt}=require('../utils/crypto');
const {observe}=require('./connection-diagnostics');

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
  async send(text,{strict=false,parseMode}={}){if(process.env.DISABLE_NOTIFICATIONS==='true'){if(strict)throw Object.assign(Error('El envío de notificaciones está deshabilitado en este servidor.'),{status:400,code:'TELEGRAM_DISABLED_BY_SERVER'});return {ok:false,disabled:true};}
    if(typeof text!=='string'||!text.trim())return {ok:false,ignored:true};
    if(text.length>4096)return {ok:false,retryable:false,errorCode:'MESSAGE_TOO_LONG'};
    let x;
    try{
    x=await db.TelegramConfiguration.findOne();
    if(!x?.enabled){if(strict)throw Object.assign(Error('Active Telegram antes de probar la conexión.'),{status:400,code:'TELEGRAM_DISABLED'});return {ok:false,disabled:true};}
      const token=decrypt({ciphertext:x.tokenCiphertext,iv:x.tokenIv,tag:x.tokenTag});
      const chatId=decrypt({ciphertext:x.chatIdCiphertext,iv:x.chatIdIv,tag:x.chatIdTag});
      const response=await observe('telegram','sendMessage','api.telegram.org',()=>axios.post(`https://api.telegram.org/bot${token}/sendMessage`,{chat_id:chatId,text,...(parseMode==='HTML'?{parse_mode:'HTML'}:{})},{timeout:10000}));
      if(response.data?.ok!==true || !Number.isInteger(response.data?.result?.message_id))
        throw Object.assign(Error('Telegram response not confirmed'),{response:{status:response.data?.error_code||response.status,data:response.data},code:response.data?.ok===false?'TELEGRAM_RESPONSE_REJECTED':'TELEGRAM_RESPONSE_INVALID'});
      // An ancillary configuration write must not turn API acceptance into a
      // failed send and cause a second physical message.
      if(x.status!=='CONNECTED')await x.update({status:'CONNECTED'}).catch(()=>{});
      return {ok:true,httpStatus:response.status,messageId:response.data.result.message_id};
    }catch(error){
      const message=error.code==='TELEGRAM_DISABLED'?error.message:explanation(error);if(x)await x.update({status:'ERROR'}).catch(()=>{});
      const httpStatus=Number.isInteger(error.response?.status)?error.response.status:null;
      const retryAfter=Number(error.response?.data?.parameters?.retry_after);
      const retryable=httpStatus===429 || httpStatus>=500 || httpStatus===null || error.code==='TELEGRAM_RESPONSE_INVALID';
      const ambiguous=httpStatus===null || httpStatus>=500 || error.code==='TELEGRAM_RESPONSE_INVALID';
      const errorCode=httpStatus===429?'RATE_LIMITED':httpStatus>=500?'TELEGRAM_SERVER_ERROR':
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
