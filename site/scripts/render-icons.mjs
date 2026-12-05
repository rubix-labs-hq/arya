// Renders the browser and home screen icons from assets/brand/icon.svg. Requires sharp in the
// local Node runtime. sync-brand.mjs runs it; it can also run alone. The outputs are committed,
// because the website build must not depend on an image library.
//
// apple-touch-icon.png: 180 x 180 and opaque. iOS draws its own rounded corners and fills any
// transparent pixels with black, so the tile's rounded rectangle and outline become a full square.
// favicon.ico: 16, 32 and 48 pixel PNG entries, for browsers and tools that only request /favicon.ico.
import { createRequire } from 'node:module';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function renderIcons(root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')) {
  const sharp = createRequire(import.meta.url)('sharp');
  const brand = resolve(root, 'site/assets/brand');
  const svg = await readFile(resolve(brand, 'icon.svg'), 'utf8');
  const tile = /<rect x="1" y="1" width="126" height="126" rx="28" fill="(#[0-9a-f]{6})"[^>]*\/>/.exec(svg);
  if (!tile) throw new Error('Expected the icon tile rectangle in icon.svg');
  const square = svg.replace(tile[0], `<rect width="128" height="128" fill="${tile[1]}"/>`);
  await sharp(Buffer.from(square), { density: 72 * 180 / 128 }).resize(180, 180).flatten({ background: tile[1] }).removeAlpha().png({ compressionLevel: 9 }).toFile(resolve(brand, 'apple-touch-icon.png'));

  const sizes = [16, 32, 48];
  const images = await Promise.all(sizes.map(size => sharp(Buffer.from(svg), { density: 72 * size / 128 * 4 }).resize(size, size).png({ compressionLevel: 9 }).toBuffer()));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  sizes.forEach((size, i) => {
    const entry = 6 + 16 * i;
    header.writeUInt8(size, entry); header.writeUInt8(size, entry + 1);
    header.writeUInt16LE(1, entry + 4); header.writeUInt16LE(32, entry + 6);
    header.writeUInt32LE(images[i].length, entry + 8); header.writeUInt32LE(offset, entry + 12);
    offset += images[i].length;
  });
  await writeFile(resolve(root, 'site/favicon.ico'), Buffer.concat([header, ...images]));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await renderIcons();
  console.log('Rendered apple-touch-icon.png and favicon.ico.');
}
