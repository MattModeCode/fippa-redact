'use strict';

// Office packages use a single-disk ZIP with stored or deflated entries. Check the whole
// directory before allocating space for any member, then verify each stream in isolation.
const fs = require('node:fs');
const zlib = require('node:zlib');

const MiB = 1024 * 1024;
const MAX_ENTRY = 256 * MiB;
const MAX_TOTAL = 512 * MiB;
const MAX_MARKUP = 128 * MiB;
const END_BYTES = 22 + 65535;
const broken = () => { throw new Error('Invalid ZIP archive.'); };
const large = () => { throw Object.assign(new Error('The file is too large.'), { reason: 'large' }); };

function openZip(file) {
  const fd = fs.openSync(file, 'r');
  const read = (position, length) => {
    const buffer = Buffer.alloc(length);
    if (fs.readSync(fd, buffer, 0, length, position) !== length) broken();
    return buffer;
  };
  try {
    const { size } = fs.fstatSync(fd);
    if (size > MAX_TOTAL) large();
    const tail = read(Math.max(0, size - END_BYTES), Math.min(size, END_BYTES));
    const end = tail.lastIndexOf('PK\x05\x06', undefined, 'latin1');
    if (end < 0 || end + 22 > tail.length || end + 22 + tail.readUInt16LE(end + 20) !== tail.length) broken();
    const count = tail.readUInt16LE(end + 10);
    const length = tail.readUInt32LE(end + 12);
    const listing = tail.readUInt32LE(end + 16);
    if (length > 16 * MiB || count > 32768) large();
    if (tail.readUInt32LE(end + 4) || tail.readUInt16LE(end + 8) !== count || listing + length !== size - tail.length + end) broken();
    const directory = read(listing, length);
    const entries = new Map();
    const utf8 = new TextDecoder('utf-8', { fatal: true });
    let at = 0, expanded = 0, markup = 0;
    for (let i = 0; i < count; i += 1) {
      if (at + 46 > length || directory.readUInt32LE(at) !== 0x02014b50 || directory.readUInt16LE(at + 34)) broken();
      const [nameLength, extraLength, noteLength] = [28, 30, 32].map((offset) => directory.readUInt16LE(at + offset));
      const [crc, packed, bytes, offset] = [16, 20, 24, 42].map((n) => directory.readUInt32LE(at + n));
      const flags = directory.readUInt16LE(at + 8);
      const method = directory.readUInt16LE(at + 10);
      const title = directory.subarray(at + 46, at + 46 + nameLength);
      const name = utf8.decode(title);
      const isMarkup = /\.(?:xml|rels|x?html?)$/i.test(name);
      expanded += bytes;
      if (isMarkup) markup += bytes;
      if (expanded > MAX_TOTAL || markup > MAX_MARKUP || packed > MAX_ENTRY || bytes > MAX_ENTRY) large();
      if (!name || name.includes('\0') || entries.has(name) || (flags & ~0x080e) || ![0, 8].includes(method) || (!method && packed !== bytes)) broken();
      entries.set(name, { title, flags, method, crc, packed, bytes, offset, isMarkup });
      at += 46 + nameLength + extraLength + noteLength;
    }
    if (at !== length) broken();

    // A streaming writer can put the sizes and CRC after the data (flag 3).
    // Local headers, compressed streams and descriptors must never overlap.
    let next = 0;
    for (const entry of [...entries.values()].sort((a, b) => a.offset - b.offset)) {
      const { offset, flags, method, crc, packed, bytes, title } = entry;
      if (offset < next || offset + 30 > listing) broken();
      const local = read(offset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50 || local.readUInt16LE(6) !== flags || local.readUInt16LE(8) !== method ||
          local.readUInt16LE(26) !== title.length || !read(offset + 30, title.length).equals(title)) broken();
      entry.start = offset + 30 + title.length + local.readUInt16LE(28);
      next = entry.start + packed;
      const fields = [crc, packed, bytes];
      if (fields.some((value, i) => { const own = local.readUInt32LE(14 + i * 4); return own !== value && !(flags & 8 && !own); })) broken();
      if (flags & 8) {
        if (read(next, 4).readUInt32LE() === 0x08074b50) next += 4;
        const descriptor = read(next, 12);
        if (fields.some((value, i) => descriptor.readUInt32LE(i * 4) !== value)) broken();
        next += 12;
      }
      if (next > listing) broken();
    }

    const unpack = ({ start, packed, bytes, method, crc }) => {
      let data = read(start, packed);
      if (method === 8) {
        const result = zlib.inflateRawSync(data, { info: true, maxOutputLength: Math.max(1, bytes) });
        if (result.engine.bytesWritten !== packed) broken();
        data = result.buffer;
      }
      if (data.length !== bytes || zlib.crc32(data) !== crc) broken();
      return data;
    };
    // Validate even discarded media. Keep only the bounded set of text parts
    // used repeatedly by the readers and the same-format writer.
    for (const entry of entries.values()) {
      const data = unpack(entry);
      if (entry.isMarkup) entry.text = utf8.decode(data);
    }
    return {
      names: [...entries.keys()],
      text(name) {
        const entry = entries.get(name);
        return entry ? entry.text ?? utf8.decode(unpack(entry)) : '';
      },
      close: () => fs.closeSync(fd),
    };
  } catch (error) { fs.closeSync(fd); throw error; }
}

// A zip file with these entries: { name: text }.
function writeZip(entries) {
  const parts = [];
  const listing = [];
  let at = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = Buffer.from(text);
    const packed = zlib.deflateRawSync(data);
    const title = Buffer.from(name);
    const about = Buffer.alloc(26); // what both headers say, from the version to the length of the name
    about.writeUInt16LE(20, 0); about.writeUInt16LE(0x0800, 2); about.writeUInt16LE(8, 4); about.writeUInt16LE(0x21, 8); about.writeUInt32LE(zlib.crc32(data), 10); about.writeUInt32LE(packed.length, 14); about.writeUInt32LE(data.length, 18); about.writeUInt16LE(title.length, 22);
    const entry = Buffer.alloc(46);
    entry.write('PK\x01\x02', 'latin1'); entry.writeUInt16LE(20, 4); about.copy(entry, 6); entry.writeUInt32LE(at, 42);
    parts.push(Buffer.from('PK\x03\x04', 'latin1'), about, title, packed);
    listing.push(entry, title);
    at += 30 + title.length + packed.length;
  }
  const directory = Buffer.concat(listing);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 'latin1'); end.writeUInt16LE(listing.length / 2, 8); end.writeUInt16LE(listing.length / 2, 10); end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, directory, end]);
}

module.exports = { openZip, writeZip };
