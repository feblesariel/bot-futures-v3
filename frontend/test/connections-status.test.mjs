import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire,Module} from 'node:module';
import {fileURLToPath} from 'node:url';
import {dirname} from 'node:path';
const require=createRequire(import.meta.url),React=require('react'),{renderToStaticMarkup:render}=require('react-dom/server');
const filename=fileURLToPath(new URL('../src/components/connections.jsx',import.meta.url));
const source=(await readFile(filename,'utf8')).replace("from '../trading-context'","from '__fixture_context'").replace("from '../api'","from '__fixture_api'");
const {outputFiles}=require('esbuild').buildSync({stdin:{contents:source,resolveDir:dirname(filename),loader:'jsx'},bundle:true,platform:'node',format:'cjs',packages:'external',write:false,logLevel:'silent'});
let telegram;
const compiled=new Module(filename);compiled.filename=filename;compiled.paths=Module._nodeModulePaths(dirname(filename));
const originalRequire=compiled.require.bind(compiled);
compiled.require=name=>name==='__fixture_context'?{useApiResource:()=>({data:{binance:{},telegram},reload:()=>{throw Error('No real API');}})}:name==='__fixture_api'?{api:new Proxy({},{get(){throw Error('No real API');}})}:originalRequire(name);
compiled._compile(outputFiles[0].text,filename);
for(const [enabled,configured,status,label]of [
  [false,true,'CONNECTED','Deshabilitado'],[true,false,'SAVED','Faltan credenciales'],
  [true,true,'INVALID_CREDENTIALS','Credenciales inválidas'],[true,true,'TEMPORARY_ERROR','Fallo temporal'],
  [true,true,'CONNECTED','Operativo'],[true,true,'SAVED','Sin verificar'],
])test(`Telegram UI: ${label} reflects current state despite a previous successful test`,()=>{
  telegram={enabled,credentialsConfigured:configured,status,lastVerifiedAt:'2026-10-22T12:00:00Z',token:'must-never-appear',chatId:'private-chat'};
  const html=render(React.createElement(compiled.exports.default));
  const card=html.split('<h2>Telegram</h2>')[1].split('</section>')[0];
  assert.ok(card.includes(label));assert.doesNotMatch(html,/must-never-appear|private-chat/);
  assert.equal(card.includes('Enviar prueba'),enabled&&configured);
});
