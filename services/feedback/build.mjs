import { mkdir, writeFile, readFile, copyFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const source = fileURLToPath(new URL('./feedback.cjs', import.meta.url));

export async function buildFeedbackFunction(destination) {
  const output = resolve(destination);
  await mkdir(output, { recursive: false });
  await copyFile(source, resolve(output, 'index.js'));
  await writeFile(resolve(output, '.vc-config.json'), JSON.stringify({
    runtime: 'nodejs24.x',
    handler: 'index.js',
    launcherType: 'Nodejs',
    maxDuration: 10,
  }) + '\n', { flag: 'wx' });
  return Promise.all(['index.js', '.vc-config.json'].map(async (name) => {
    const bytes = await readFile(resolve(output, name));
    return {
      target: `api/feedback.func/${name}`,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
  }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw new Error('Pass a new .func output directory.');
  await buildFeedbackFunction(process.argv[2]);
}
