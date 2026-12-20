import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_FILES } from './serve.mjs';

const projectRoot = fileURLToPath(new URL('..', import.meta.url));

export async function buildStudio({ sourceRoot = projectRoot, outputRoot = resolve(sourceRoot, 'dist') } = {}) {
  const source = await realpath(sourceRoot);
  const requestedOutput = resolve(outputRoot);
  const output = resolve(await realpath(dirname(requestedOutput)), basename(requestedOutput));
  if (output === source || source.startsWith(output + sep)) throw new Error('Build output must not replace the source directory or its parent.');
  const staging = output + '.building';
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  const files = [];
  try {
    for (const path of [...PUBLIC_FILES].sort()) {
      const input = resolve(source, path);
      const canonical = await realpath(input);
      if (!canonical.startsWith(source + sep) || !(await lstat(input)).isFile()) throw new Error('Build asset must be an ordinary source file: ' + path);
      const content = await readFile(canonical);
      const target = resolve(staging, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
      files.push({ path, bytes: content.length, sha256: createHash('sha256').update(content).digest('hex') });
    }
    const manifest = { format: 'msc-static-build-v1', files };
    await writeFile(resolve(staging, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    await rm(output, { recursive: true, force: true });
    await rename(staging, output);
    return manifest;
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2) {
    console.error('Usage: node scripts/build.mjs');
    process.exitCode = 1;
  } else {
    try {
      const manifest = await buildStudio();
      console.log('Built dist with ' + manifest.files.length + ' static files and a reproducible SHA-256 manifest.');
    } catch (error) {
      console.error('Build failed: ' + error.message);
      process.exitCode = 1;
    }
  }
}
