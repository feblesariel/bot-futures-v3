const db=require('../models');
const {encrypt,decrypt}=require('../utils/crypto');
class SecretsService{
  async saveBinance(apiKey,apiSecret){const a=encrypt(apiKey),b=encrypt(apiSecret);const values={apiKeyMasked:`********${apiKey.slice(-4)}`,apiKeyCiphertext:a.ciphertext,apiKeyIv:a.iv,apiKeyTag:a.tag,apiSecretCiphertext:b.ciphertext,apiSecretIv:b.iv,apiSecretTag:b.tag,status:'SAVED'};const record=await db.ExchangeCredential.findOne();return record?record.update(values):db.ExchangeCredential.create(values);}
  async binance(){const x=await db.ExchangeCredential.findOne();if(!x)throw Object.assign(Error('Configure primero las credenciales Binance.'),{code:'BINANCE_CREDENTIALS_REQUIRED'});return {apiKey:decrypt({ciphertext:x.apiKeyCiphertext,iv:x.apiKeyIv,tag:x.apiKeyTag}),apiSecret:decrypt({ciphertext:x.apiSecretCiphertext,iv:x.apiSecretIv,tag:x.apiSecretTag})};}
  async saveTelegram(token,chatId,enabled){const a=encrypt(token),b=encrypt(chatId),values={enabled,tokenCiphertext:a.ciphertext,tokenIv:a.iv,tokenTag:a.tag,chatIdCiphertext:b.ciphertext,chatIdIv:b.iv,chatIdTag:b.tag,status:enabled?'SAVED':'DISABLED'};const record=await db.TelegramConfiguration.findOne();return record?record.update(values):db.TelegramConfiguration.create(values);}
}
module.exports=SecretsService;
