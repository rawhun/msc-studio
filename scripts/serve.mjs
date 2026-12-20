import { createReadStream, realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PUBLIC_FILES = Object.freeze([
  'index.html',
  'styles.css',
  'src/app.js',
  'src/archive.js',
  'src/engine.js',
  'src/search.js',
  'src/storage.js',
  'src/validate-wire.js',
  'src/wire-schemas.js',
  'src/workspace.js'
]);

export const SECURITY_HEADERS = Object.freeze({
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()'
});

const TYPES = Object.freeze({ '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' });
const paths = new Set(PUBLIC_FILES.map((path) => '/' + path));
const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export function parsePort(value = '4173') {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,4}$/u.test(value) || Number(value) > 65535) {
    throw new Error('PORT must be an integer from 1 through 65535.');
  }
  return Number(value);
}

function validHost(request, configuredHost) {
  const entries = request.rawHeaders?.filter((_, index, all) => index % 2 === 0 && all[index].toLowerCase() === 'host').length;
  const host = request.headers.host;
  if (entries !== 1 || typeof host !== 'string' || host.length > 255 || /[\s/@\\?#]/u.test(host)) return false;
  let parsed;
  try { parsed = new URL('http://' + host); } catch { return false; }
  const hostname = parsed.hostname.replace(/^\[|\]$/gu, '').toLowerCase();
  const localAddress = request.socket.localAddress?.replace(/^::ffff:/u, '').toLowerCase();
  const allowed = new Set(['127.0.0.1', 'localhost', '::1', localAddress, configuredHost?.replace(/^\[|\]$/gu, '').toLowerCase()]);
  if (!allowed.has(hostname)) return false;
  const port = request.socket.localPort;
  return !parsed.port || Number(parsed.port) === port;
}

export function createStudioServer(root, { production = false, host = '127.0.0.1' } = {}) {
  const directory = realpathSync(resolve(root));
  if (!statSync(directory).isDirectory()) throw new Error('Studio root must be a directory.');
  return createServer((request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    response.setHeader('Cache-Control', 'no-store');
    const send = (status, message, headers = {}) => {
      response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
      response.end(request.method === 'HEAD' ? undefined : message);
    };
    if (!validHost(request, host)) { send(400, 'Invalid Host header'); return; }
    if (request.method !== 'GET' && request.method !== 'HEAD') { send(405, 'Method not allowed', { Allow: 'GET, HEAD' }); return; }
    const url = request.url;
    if (typeof url !== 'string' || url.length > 4096 || !url.startsWith('/') || url.startsWith('//') || /[\u0000-\u0020\u007f#]/u.test(url)) { send(400, 'Invalid request target'); return; }
    let pathname;
    try { pathname = decodeURIComponent(url.split('?')[0]); }
    catch { send(400, 'Invalid request target'); return; }
    if (/[\u0000-\u001f\u007f\\]/u.test(pathname)) { send(400, 'Invalid request target'); return; }
    if (pathname.split('/').some((part) => part === '.' || part === '..')) { send(403, 'Forbidden'); return; }
    if (pathname === '/') pathname = '/index.html';
    if (!paths.has(pathname)) { send(404, 'Not found'); return; }
    const target = resolve(directory, '.' + pathname);
    let info;
    try {
      const real = realpathSync(target);
      if (!real.startsWith(directory + sep)) { send(403, 'Forbidden'); return; }
      info = statSync(real);
      if (!info.isFile()) { send(404, 'Not found'); return; }
    } catch { send(404, 'Not found'); return; }
    const headers = {
      'Content-Type': TYPES[extname(target)],
      'Content-Length': info.size,
      'Cache-Control': production && pathname !== '/index.html' ? 'public, max-age=0, must-revalidate' : 'no-store'
    };
    if (request.method === 'HEAD') { response.writeHead(200, headers).end(); return; }
    const stream = createReadStream(target);
    stream.once('error', () => {
      if (!response.headersSent) send(500, 'Could not read asset');
      else response.destroy();
    });
    stream.once('open', () => { response.writeHead(200, headers); stream.pipe(response); });
    response.once('close', () => stream.destroy());
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.some((arg) => arg !== '--production') || new Set(args).size !== args.length) throw new Error('Usage: node scripts/serve.mjs [--production]');
    const production = args.includes('--production');
    const port = parsePort(process.env.PORT ?? '4173');
    const host = process.env.HOST ?? '127.0.0.1';
    if (!host || /[\s/@\\?#]/u.test(host)) throw new Error('HOST must be a hostname or IP address.');
    const root = production ? resolve(projectRoot, 'dist') : projectRoot;
    const server = createStudioServer(root, { production, host });
    server.on('error', (error) => {
      console.error(error.code === 'EADDRINUSE' ? 'Port ' + port + ' is in use. Set PORT to an available port.' : 'Could not start MSC Studio (' + (error.code || 'server error') + ').');
      process.exitCode = 1;
    });
    server.listen(port, host, () => console.log('MSC Studio ' + (production ? 'production' : 'development') + ' server: http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port));
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
  } catch (error) {
    console.error(error.code === 'ENOENT' ? 'Production files are missing. Run npm run build first.' : error.message);
    process.exitCode = 1;
  }
}
