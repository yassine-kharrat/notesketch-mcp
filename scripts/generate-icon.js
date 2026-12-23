const fs = require('node:fs');
const path = require('node:path');
const { createCanvas } = require('@napi-rs/canvas');

function renderIconPng(size) {
  const canvas = createCanvas(size, size);
  const ctx = canvas.getContext('2d');

  const pad = Math.round(size * 0.06);
  const boxSize = size - pad * 2;
  const radius = Math.round(boxSize * 0.24);

  // Dark rounded square background
  ctx.fillStyle = '#181a1f';
  ctx.beginPath();
  ctx.roundRect(pad, pad, boxSize, boxSize, radius);
  ctx.fill();

  // Subtle top highlight accent bar (yellow/blue study vibe)
  const barW = Math.round(boxSize * 0.34);
  const barH = Math.max(2, Math.round(size * 0.07));
  ctx.fillStyle = '#2563eb';
  ctx.beginPath();
  ctx.roundRect(Math.round((size - barW) / 2), Math.round(pad + boxSize * 0.14), barW, barH, Math.round(barH / 2));
  ctx.fill();

  // Bold "N"
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${Math.round(boxSize * 0.56)}px "Segoe UI", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('N', size / 2, size * 0.56);

  return canvas.toBuffer('image/png');
}

function buildIco(sizes = [16, 32, 48, 256]) {
  const images = sizes.map((sz) => ({ size: sz, buf: renderIconPng(sz) }));
  const headerSize = 6 + images.length * 16;
  const header = Buffer.alloc(headerSize);

  // ICONDIR: reserved(2)=0, type(2)=1 (icon), count(2)
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  let offset = headerSize;
  images.forEach((img, idx) => {
    const entryOffset = 6 + idx * 16;
    const dimByte = img.size >= 256 ? 0 : img.size;
    header.writeUInt8(dimByte, entryOffset + 0); // width
    header.writeUInt8(dimByte, entryOffset + 1); // height
    header.writeUInt8(0, entryOffset + 2);       // color count
    header.writeUInt8(0, entryOffset + 3);       // reserved
    header.writeUInt16LE(1, entryOffset + 4);    // planes
    header.writeUInt16LE(32, entryOffset + 6);   // bpp
    header.writeUInt32LE(img.buf.length, entryOffset + 8);
    header.writeUInt32LE(offset, entryOffset + 12);
    offset += img.buf.length;
  });

  return Buffer.concat([header, ...images.map((i) => i.buf)]);
}

const ico = buildIco([16, 32, 48, 256]);
const rootIco = path.join(__dirname, '..', 'notesketch.ico');
const favIco = path.join(__dirname, '..', 'public', 'favicon.ico');
fs.writeFileSync(rootIco, ico);
fs.writeFileSync(favIco, ico);
console.log(`Generated ${rootIco} and ${favIco} (${ico.length} bytes)`);
