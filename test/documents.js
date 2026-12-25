'use strict';

// Small documents for the tests, built here so that no real one is needed.
const zlib = require('node:zlib');

function zip(entries) {
  const parts = [];
  const directory = [];
  let at = 0;
  for (const [name, content] of Object.entries(entries)) {
    const data = zlib.deflateRawSync(Buffer.from(content));
    const local = Buffer.alloc(30);
    local.write('PK\x03\x04', 'latin1');
    local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(Buffer.byteLength(name), 26);
    const entry = Buffer.alloc(46);
    entry.write('PK\x01\x02', 'latin1');
    entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(Buffer.byteLength(name), 28); entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), data);
    directory.push(entry, Buffer.from(name));
    at += 30 + Buffer.byteLength(name) + data.length;
  }
  const listing = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1');
  end.writeUInt16LE(Object.keys(entries).length, 10); end.writeUInt32LE(listing.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, listing, end]);
}

// note: text for a comment on the first page. attached: { name: content }.
function pdf(pages, info = {}, note = '', attached = {}) {
  const first = 5 + pages.length * 2;
  const files = Object.entries(attached);
  const names = files.length ? ` /Names << /EmbeddedFiles << /Names [${files.map(([name], i) => `(${name}) ${first + i * 2} 0 R`).join(' ')}] >> >>` : '';
  const objects = [`<< /Type /Catalog /Pages 2 0 R${names} >>`, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< ${Object.entries(info).map(([key, value]) => `/${key} (${value})`).join(' ')} >>`];
  for (const [i, text] of pages.entries()) {
    const content = text ? `BT /F1 12 Tf 40 700 Td (${text}) Tj ET` : '';
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${6 + i * 2} 0 R${note && !i ? ` /Annots [<< /Type /Annot /Subtype /Text /Rect [10 10 30 30] /Contents (${note}) >>]` : ''} >>`, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  }
  for (const [i, [name, content]] of files.entries()) objects.push(`<< /Type /Filespec /F (${name}) /UF (${name}) /EF << /F ${first + i * 2 + 1} 0 R >> >>`, `<< /Type /EmbeddedFile /Length ${content.length} /Params << /Size ${content.length} >> >>\nstream\n${content}\nendstream`);
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

module.exports = { zip, pdf };
