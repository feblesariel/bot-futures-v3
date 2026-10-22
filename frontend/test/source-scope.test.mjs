import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir,readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{parseSync,traverse}=require('@babel/core');
// Scope lint using the parser already installed by the React build plugin.
const globals=new Set('window document navigator location history localStorage sessionStorage console fetch URL URLSearchParams AbortController AbortSignal FormData Event CustomEvent HTMLInputElement HTMLElement WebSocket ResizeObserver IntersectionObserver requestAnimationFrame cancelAnimationFrame setTimeout clearTimeout setInterval clearInterval queueMicrotask alert confirm prompt performance Intl TextEncoder TextDecoder File Blob FileReader structuredClone crypto btoa atob MutationObserver'.split(' '));
function undefinedNames(source,filename){
  const issues=[],ast=parseSync(source,{filename,configFile:false,babelrc:false,parserOpts:{sourceType:'module',plugins:['jsx']}});
  traverse(ast,{ReferencedIdentifier(p){const name=p.node.name;
    if(!p.scope.hasBinding(name)&&!globals.has(name)&&!(p.isJSXIdentifier()&&/^[a-z]/.test(name)))issues.push({filename,line:p.node.loc.start.line,name});
  }});return issues;
}
test('scope lint detects an undefined reference even behind an untested conditional',()=>{
  assert.deepEqual(undefinedNames('const show=false; const title=show?volatilityStale:false;','regression.jsx').map(x=>x.name),['volatilityStale']);
});
test('frontend JavaScript and JSX have no undefined scoped references',async()=>{
  const issues=[];
  async function scan(directory){for(const e of await readdir(directory,{withFileTypes:true})){
    const file=new URL(e.name+(e.isDirectory()?'/':''),directory);
    if(e.isDirectory())await scan(file);else if(/\.(js|jsx|mjs)$/.test(e.name))issues.push(...undefinedNames(await readFile(file,'utf8'),file.pathname));
  }}
  await scan(new URL('../src/',import.meta.url));assert.deepEqual(issues,[]);
});
