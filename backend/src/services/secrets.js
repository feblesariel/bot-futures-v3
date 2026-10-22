const db=require('../models');
const {encrypt,decrypt}=require('../utils/crypto');
class SecretsService{
  async saveBinance(apiKey,apiSecret){if(typeof apiKey!=="string"||!apiKey.trim()||typeof apiSecret!=="string"||!apiSecret.trim())throw Object.assign(Error("Ingrese API Key y API Secret."),{status:400,code:"CREDENTIALS_REQUIRED"});const a=encrypt(apiKey),b=encrypt(apiSecret);const values={apiKeyMasked:`********${apiKey.slice(-4)}`,apiKeyCiphertext:a.ciphertext,apiKeyIv:a.iv,apiKeyTag:a.tag,apiSecretCiphertext:b.ciphertext,apiSecretIv:b.iv,apiSecretTag:b.tag,status:'SAVED',verification:{},lastVerifiedAt:null};const record=await db.ExchangeCredential.findOne();return record?record.update(values):db.ExchangeCredential.create(values);}
  async binance(){const x=await db.ExchangeCredential.findOne();if(!x)throw Object.assign(Error('Configure primero las credenciales Binance.'),{code:'BINANCE_CREDENTIALS_REQUIRED'});return {apiKey:decrypt({ciphertext:x.apiKeyCiphertext,iv:x.apiKeyIv,tag:x.apiKeyTag}),apiSecret:decrypt({ciphertext:x.apiSecretCiphertext,iv:x.apiSecretIv,tag:x.apiSecretTag})};}
  async saveTelegram(token,chatId,enabled){
    const record=await db.TelegramConfiguration.findOne();
    // Durable activation boundary in the existing JSON; ordinary status writes
    // must never move it. No replay of facts that occurred with notifications off.
    const notificationPreferences={...record?.notificationPreferences,
      ...(!record?.enabled&&enabled?{_delivery:{enabledAt:new Date().toISOString()}}:{})};
    const hasToken=typeof token==='string'&&token.trim().length>0,hasChat=typeof chatId==='string'&&chatId.trim().length>0;
    if(!hasToken&&!hasChat&&require('./credential-status').credentialView(record,'telegram').credentialsConfigured)
      return record.update({enabled,status:enabled?'SAVED':'DISABLED',notificationPreferences});
    if(!hasToken||!hasChat)throw Object.assign(Error('Ingrese Bot Token y Chat ID; los campos vacíos conservan las credenciales guardadas.'),{status:400,code:'CREDENTIALS_REQUIRED'});
    const a=encrypt(token),b=encrypt(chatId),values={enabled,tokenCiphertext:a.ciphertext,tokenIv:a.iv,tokenTag:a.tag,chatIdCiphertext:b.ciphertext,chatIdIv:b.iv,chatIdTag:b.tag,status:enabled?'SAVED':'DISABLED',notificationPreferences,lastVerifiedAt:null};
    return record?record.update(values):db.TelegramConfiguration.create(values);
  }
}
module.exports=SecretsService;
