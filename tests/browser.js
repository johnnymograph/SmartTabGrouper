// Abre Chrome con un perfil temporal y la extensión cargada. No toca el navegador del usuario.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const EXTENSION = fileURLToPath(new URL('../STG-Extension', import.meta.url));
const CHROME = [
  process.env.CHROME_PATH,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome'
].find(path => path && existsSync(path));

export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// Páginas de prueba: http://cualquier-sitio.test/Titulo%20de%20la%20pagina
async function startServer() {
  const server = http.createServer((request, response) => {
    const title = decodeURIComponent(request.url.slice(1)).replace(/</g, '&lt;');
    response.setHeader('content-type', 'text/html; charset=utf-8');
    response.end(`<title>${title}</title>`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

export async function launch() {
  if (!CHROME) throw new Error('No se encontró Chrome. Indica su ruta en la variable CHROME_PATH.');
  const server = await startServer();
  const profile = mkdtempSync(join(tmpdir(), 'stg-test-'));
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`,
    '--remote-debugging-pipe', '--enable-unsafe-extension-debugging',
    `--host-resolver-rules=MAP * 127.0.0.1:${server.address().port}`,
    'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

  // Protocolo de depuración: mensajes JSON separados por \0
  const errors = [];
  const pending = new Map();
  let lastId = 0;
  let buffer = '';
  chrome.stdio[4].setEncoding('utf8').on('data', data => {
    const messages = (buffer + data).split('\0');
    buffer = messages.pop();
    for (const message of messages.map(text => JSON.parse(text))) {
      if (message.id) {
        const { resolve, reject } = pending.get(message.id);
        pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message));
        else resolve(message.result);
      } else if (message.method === 'Runtime.exceptionThrown') {
        errors.push(message.params.exceptionDetails.exception?.description);
      } else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        errors.push(message.params.args.map(arg => arg.description ?? arg.value).join(' '));
      }
    }
  });
  const cdp = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    pending.set(++lastId, { resolve, reject });
    chrome.stdio[3].write(`${JSON.stringify({ id: lastId, method, params, sessionId })}\0`);
  });

  async function attach(targetId) {
    const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true });
    await cdp('Runtime.enable', {}, sessionId);
    // Ejecuta una función dentro de la página y devuelve su resultado
    const run = async (task, ...args) => {
      const { result, exceptionDetails } = await cdp('Runtime.evaluate', {
        expression: `(${task})(...${JSON.stringify(args)})`,
        awaitPromise: true, returnByValue: true, userGesture: true
      }, sessionId);
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
      return result.value;
    };
    return { sessionId, run };
  }

  async function close() {
    const exited = new Promise(resolve => chrome.once('exit', resolve));
    await Promise.race([cdp('Browser.close').catch(() => {}), sleep(2000)]);
    await Promise.race([exited, sleep(3000)]);
    if (chrome.exitCode === null) chrome.kill();
    server.closeAllConnections();
    server.close();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (e) {
      console.warn(`No se pudo borrar el perfil temporal ${profile}`);
    }
  }

  try {
    const { id } = await cdp('Extensions.loadUnpacked', { path: EXTENSION });
    const openPage = async path => {
      const { targetId } = await cdp('Target.createTarget', { url: `chrome-extension://${id}/${path}` });
      await cdp('Target.activateTarget', { targetId });
      const page = await attach(targetId);
      await sleep(800);
      return page;
    };
    return { cdp, openPage, errors, close };
  } catch (error) {
    await close();
    throw error;
  }
}
