const {defineConfig}=require('vite');
const react=require('@vitejs/plugin-react');
module.exports=defineConfig({plugins:[react()],server:{port:5174,proxy:{'/api':'http://localhost:3003','/health':'http://localhost:3003'}}});
