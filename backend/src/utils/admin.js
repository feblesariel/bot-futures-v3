const bcrypt=require('bcryptjs');
const {User}=require('../models');

function validateAdmin(email,password){
  if(typeof email!=='string'||email.trim().length<3||email.length>254||/\s/.test(email))throw new Error('Enter a username or email (3–254 characters, without spaces).');
  if(typeof password!=='string'||password.length<12)throw new Error('Administrator password must contain at least 12 characters.');
}

async function createAdmin(email,password,{updateExisting=false}={}){
  validateAdmin(email,password);
  const existing=await User.findOne({where:{email}});
  if(existing&&!updateExisting)return {user:existing,created:false};
  if(!existing&&await User.count())throw new Error('The application already has an owner. Use the existing login.');
  const passwordHash=await bcrypt.hash(password,12);
  if(existing){await existing.update({passwordHash});return {user:existing,created:false,updated:true};}
  const user=await User.create({email,passwordHash});
  return {user,created:true};
}

module.exports={createAdmin,validateAdmin};
