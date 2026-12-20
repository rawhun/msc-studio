import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Writable } from 'node:stream';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildStudio } from '../scripts/build.mjs';
import { createStudioServer, parsePort, PUBLIC_FILES, SECURITY_HEADERS } from '../scripts/serve.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'msc-server-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const path of [...PUBLIC_FILES, 'README.md', '.git/config', 'src/private.js', 'work/workspace.json']) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), path === 'index.html' ? '<!doctype html><title>MSC test</title>' : 'test-content:' + path);
  }
  return directory;
}

async function serve(t, directory, options = {}) {
  const server = createStudioServer(directory, options);
  // The sandbox denies opening a loopback listener (EPERM). Exercise the real
  // Node HTTP request handler and real asset streams with a Writable response.
  assert.equal(server.listening, false, 'import/factory must not start a listener');
  return server.listeners('request')[0];
}

async function get(handler, path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    const response = new Writable({ write(chunk, encoding, done) { chunks.push(Buffer.from(chunk)); done(); } });
    response.headers = {};
    response.headersSent = false;
    response.setHeader = (name, value) => { response.headers[name.toLowerCase()] = value; };
    response.writeHead = (status, values = {}) => { response.statusCode = status; for (const [name, value] of Object.entries(values)) response.setHeader(name, value); response.headersSent = true; return response; };
    response.on('error', reject);
    response.on('finish', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') }));
    const rawHeaders = Array.isArray(headers) ? headers : Object.entries({ Host: '127.0.0.1:4173', ...headers }).flat();
    const normalized = {};
    for (let i = 0; i < rawHeaders.length; i += 2) normalized[rawHeaders[i].toLowerCase()] ??= rawHeaders[i + 1];
    handler({
      method, url: path, rawHeaders, headers: normalized,
      socket: { localAddress: '127.0.0.1', localPort: 4173 }
    }, response);
  });
}

async function fileTree(directory, prefix = '') {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const relative = prefix + entry.name;
    if (entry.isDirectory()) result.push(...await fileTree(join(directory, entry.name), relative + '/'));
    else result.push(relative);
  }
  return result.sort();
}

test('server serves exact assets and HEAD with security and correct cache headers', async (t) => {
  const directory = await fixture(t); const port = await serve(t, directory);
  const page = await get(port, '/');
  assert.equal(page.status, 200); assert.match(page.body, /MSC test/u);
  assert.equal(page.headers['content-type'], 'text/html; charset=utf-8');
  assert.equal(page.headers['cache-control'], 'no-store');
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) assert.equal(page.headers[name.toLowerCase()], value);
  assert.doesNotMatch(page.headers['content-security-policy'], /unsafe-inline|unsafe-eval|https:/u);
  for (const path of PUBLIC_FILES) {
    const asset = await get(port, '/' + path + '?v=test');
    assert.equal(asset.status, 200, path);
    assert.equal(asset.headers['cache-control'], 'no-store');
  }
  const head = await get(port, '/src/app.js', { method: 'HEAD' });
  assert.equal(head.status, 200); assert.equal(head.body, '');
  assert.equal(Number(head.headers['content-length']), (await readFile(join(directory, 'src/app.js'))).length);
  const productionPort = await serve(t, directory, { production: true });
  assert.equal((await get(productionPort, '/')).headers['cache-control'], 'no-store');
  assert.equal((await get(productionPort, '/styles.css')).headers['cache-control'], 'public, max-age=0, must-revalidate');
});

test('server denies source-adjacent files, unknown scripts, traversal, and malformed targets', async (t) => {
  const directory = await fixture(t); const port = await serve(t, directory);
  for (const path of ['/README.md', '/.git/config', '/src/private.js', '/work/workspace.json', '/manifest.json', '/src/', '/scripts/serve.mjs', '/missing']) {
    const result = await get(port, path); assert.equal(result.status, 404, path); assert.equal(result.body, 'Not found');
  }
  for (const path of ['/../README.md', '/src/../index.html', '/%2e%2e/README.md', '/src/%2E%2e/index.html']) assert.equal((await get(port, path)).status, 403, path);
  for (const path of ['//evil.example/index.html', '/%ZZ', '/%00', '/src%5capp.js', '/index.html#fragment', 'http://evil.example/']) assert.equal((await get(port, path)).status, 400, path);
});

test('server checks method and Host, and never returns error-path contents', async (t) => {
  const directory = await fixture(t); const port = await serve(t, directory);
  const post = await get(port, '/', { method: 'POST' });
  assert.equal(post.status, 405); assert.equal(post.headers.allow, 'GET, HEAD');
  for (const Host of ['evil.example', '127.0.0.1:1', 'user@127.0.0.1', '127.0.0.1/path']) assert.equal((await get(port, '/', { headers: { Host } })).status, 400, Host);
  const duplicate = await get(port, '/', { headers: ['Host', 'localhost:4173', 'Host', '127.0.0.1:4173'] });
  assert.equal(duplicate.status, 400);
  await rm(join(directory, 'src/app.js'));
  const missing = await get(port, '/src/app.js');
  assert.equal(missing.status, 404); assert.equal(missing.body, 'Not found');
  assert.equal(missing.headers['x-content-type-options'], 'nosniff');
});

test('server prevents an allowed asset symlink from exposing another directory', async (t) => {
  const directory = await fixture(t); const port = await serve(t, directory);
  const outside = await mkdtemp(join(tmpdir(), 'msc-outside-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'private.txt'), 'PRIVATE DATA');
  await rm(join(directory, 'src/app.js'));
  await symlink(join(outside, 'private.txt'), join(directory, 'src/app.js'));
  const result = await get(port, '/src/app.js');
  assert.equal(result.status, 403); assert.doesNotMatch(result.body, /PRIVATE DATA/u);
});

test('PORT parser rejects malformed, coercible, empty, and out-of-range configuration', () => {
  assert.equal(parsePort(), 4173); assert.equal(parsePort('65535'), 65535); assert.equal(parsePort('1'), 1);
  for (const value of ['', '0', '-1', '65536', '4173.0', '1e3', ' 4173 ', '0012', 'NaN', 4173, null]) assert.throws(() => parsePort(value), /PORT/u);
});

test('production build contains only allowlisted assets and a stable verifiable manifest', async (t) => {
  const directory = await fixture(t); const outputRoot = join(directory, 'dist');
  const manifest = await buildStudio({ sourceRoot: directory, outputRoot });
  const firstManifest = await readFile(join(outputRoot, 'manifest.json'), 'utf8');
  assert.deepEqual(await fileTree(outputRoot), [...PUBLIC_FILES, 'manifest.json'].sort());
  assert.deepEqual(manifest.files.map((file) => file.path), [...PUBLIC_FILES].sort());
  for (const file of manifest.files) {
    const bytes = await readFile(join(outputRoot, file.path));
    assert.equal(bytes.length, file.bytes);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
  }
  await buildStudio({ sourceRoot: directory, outputRoot });
  assert.equal(await readFile(join(outputRoot, 'manifest.json'), 'utf8'), firstManifest);
  assert.doesNotMatch(firstManifest, /work\/workspace\.json|PRIVATE DATA|README|\.git|msc-server-/u);
  const port = await serve(t, outputRoot, { production: true });
  assert.equal((await get(port, '/')).status, 200);
  assert.equal((await get(port, '/work/workspace.json')).status, 404);
});

test('build rejects escaping symlinks and missing assets without replacing a previous output', async (t) => {
  const directory = await fixture(t); const outputRoot = join(directory, 'dist');
  await buildStudio({ sourceRoot: directory, outputRoot });
  const oldManifest = await readFile(join(outputRoot, 'manifest.json'), 'utf8');
  await rm(join(directory, 'src/app.js'));
  await assert.rejects(buildStudio({ sourceRoot: directory, outputRoot }));
  assert.equal(await readFile(join(outputRoot, 'manifest.json'), 'utf8'), oldManifest);
  await symlink(join(tmpdir(), 'not-a-build-input'), join(directory, 'src/app.js'));
  await assert.rejects(buildStudio({ sourceRoot: directory, outputRoot }));
  assert.equal(await readFile(join(outputRoot, 'manifest.json'), 'utf8'), oldManifest);
  await assert.rejects(buildStudio({ sourceRoot: directory, outputRoot: directory }), /replace/u);
});
