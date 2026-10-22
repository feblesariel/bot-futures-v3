const parts = {
  binance: ['apiKey', 'apiSecret'],
  telegram: ['token', 'chatId'],
};
const fields = kind => parts[kind].flatMap(name => ['Ciphertext', 'Iv', 'Tag'].map(suffix => name + suffix));
const present = value => typeof value === 'string' && value.trim().length > 0;
const complete = (record, name) => ['Ciphertext', 'Iv', 'Tag'].every(suffix => present(record?.[name + suffix]));

function telegramAvailability(record) {
  const disabled=process.env.DISABLE_NOTIFICATIONS==='true' || record?.enabled!==true;
  const configured=parts.telegram.every(name=>complete(record,name));
  return {ready:!disabled&&configured,disabled,state:disabled?'DISABLED':configured?'READY':'MISSING_CREDENTIALS',
    errorCode:disabled?'TELEGRAM_DISABLED':configured?null:'TELEGRAM_CREDENTIALS_REQUIRED',retryable:false,
    enabledAt:record?.notificationPreferences?._delivery?.enabledAt||null};
}
function credentialView(record, kind) {
  const configured = parts[kind].every(name => complete(record, name));
  const any = fields(kind).some(field => present(record?.[field]));
  return {
    credentialsConfigured: configured,
    credentialsState: configured ? 'CONFIGURED' : any ? 'INCOMPLETE' : 'NOT_CONFIGURED',
    status: record?.status || null,
    lastVerifiedAt: record?.lastVerifiedAt || null,
    ...(kind === "binance" ? {apiKeyMasked: record?.apiKeyMasked || null, verification: record?.verification || {}} : {notificationPreferences: record?.notificationPreferences || {}}),
    ...(kind === 'telegram' ? {enabled: record?.enabled === true} : {}),
  };
}

module.exports = {credentialView, credentialFields: fields, telegramAvailability};
