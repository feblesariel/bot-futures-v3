import { access, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import {createServer as createNetServer} from 'node:net';
export async function availablePort(){const server=createNetServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));return port;}
const require = createRequire(import.meta.url);
const WebSocket = require('../../backend/node_modules/ws');
export const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function browserBinary() {
  const candidates = [process.env.CHROME_BIN, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  for (const candidate of candidates) try { await access(candidate); return candidate; } catch { /* Try the next local browser. */ }
}
export async function devtools(profile, pagePath='/__product-test.html') {
  for (let i = 0; i < 100; i++) {
    try {
      const port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
      const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = targets.find(target => target.type === 'page' && target.url.includes(pagePath));
      if (page) return page;
    } catch { /* Wait for this test's page, ignoring browser extension targets. */ }
    await pause(100);
  }
  throw Error('El navegador de tests no publicó DevTools a tiempo.');
}
export function protocol(socket) {
  let sequence = 0;
  const pending = new Map();
  socket.on('message', buffer => {
    const message = JSON.parse(buffer.toString()), waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    message.error ? waiter.reject(Error(message.error.message)) : waiter.resolve(message.result);
  });
  return (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
}
