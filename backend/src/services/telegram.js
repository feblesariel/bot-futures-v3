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
    let x;
    try{
    x=await db.TelegramConfiguration.findOne();
    if(!x?.enabled){if(strict)throw Object.assign(Error('Active Telegram antes de probar la conexión.'),{status:400,code:'TELEGRAM_DISABLED'});return {ok:false,disabled:true};}
      const token=decrypt({ciphertext:x.tokenCiphertext,iv:x.tokenIv,tag:x.tokenTag});
      const chatId=decrypt({ciphertext:x.chatIdCiphertext,iv:x.chatIdIv,tag:x.chatIdTag});
      await observe('telegram','sendMessage','api.telegram.org',()=>axios.post(`https://api.telegram.org/bot${token}/sendMessage`,{chat_id:chatId,text,...(parseMode==='HTML'?{parse_mode:'HTML'}:{})},{timeout:10000}));
      if(x.status!=='CONNECTED')await x.update({status:'CONNECTED'});
      return {ok:true};
    }catch(error){
      const message=error.code==='TELEGRAM_DISABLED'?error.message:explanation(error);if(x)await x.update({status:'ERROR'}).catch(()=>{});
      await this.events.add('TELEGRAM_ERROR',message,'WARN').catch(()=>{});
      if(strict)throw Object.assign(Error(message),{status:400,code:'TELEGRAM_CONNECTION_ERROR'});
      return {ok:false,message};
    }
  }
}
module.exports=TelegramService;
