const jwt=require('jsonwebtoken');
const name='v3_session';
const options=req=>({httpOnly:true,sameSite:'strict',secure:req.secure,path:'/',maxAge:12*60*60*1000});
function issue(req,res,id,secret){res.cookie(name,jwt.sign({id},secret,{expiresIn:'12h'}),options(req));}
function identity(req,secret){
  const raw=String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(name+'='));
  return jwt.verify(raw?decodeURIComponent(raw.slice(name.length+1)):'',secret);
}
function clear(req,res){const {maxAge,...opts}=options(req);res.clearCookie(name,opts);}
function writeGuard(req,res,next){
  if(['GET','HEAD','OPTIONS'].includes(req.method)||!req.path.startsWith('/api'))return next();
  if(req.headers['x-requested-with']!=='TradingBotV3')return res.status(403).json({code:'REQUEST_ORIGIN_REQUIRED',message:'Solicitud no autorizada. Recargá la aplicación.'});
  const origin=req.headers.origin;
  if(origin&&origin!==`${req.protocol}://${req.get('host')}`&&origin!==require('../config').frontendUrl)return res.status(403).json({code:'REQUEST_ORIGIN_INVALID',message:'Origen de solicitud no autorizado.'});
  next();
}
module.exports={issue,identity,clear,writeGuard};
