'use strict';

// Reads single entries of a zip file, which is what Word, PowerPoint, Excel and OpenDocument files are. Only the entries
// asked for are read from disk, so a 300 MB slide deck full of video costs no more than its text.
const fs = require('node:fs');
const zlib = require('node:zlib');

const MAX_ENTRY = 256 * 1024 * 1024;
const END_BYTES = 22 + 65535;

function openZip(file) {
  const fd = fs.openSync(file, 'r');
  const read = (position, length) => {
    const buffer = Buffer.alloc(length);
    if (fs.readSync(fd, buffer, 0, length, position) !== length) throw new Error('The file is cut short.');
    return buffer;
  };
  try {
    const { size } = fs.fstatSync(fd);
    const tail = read(Math.max(0, size - END_BYTES), Math.min(size, END_BYTES));
    const end = tail.lastIndexOf('PK\x05\x06', undefined, 'latin1');
    if (end < 0) throw new Error('Not a zip file.');
    const count = tail.readUInt16LE(end + 10);
    const listing = tail.readUInt32LE(end + 16);
    if (count === 0xffff || listing === 0xffffffff) throw new Error('The file is too large.');
    const directory = read(listing, tail.readUInt32LE(end + 12));
    const entries = new Map();
    for (let at = 0, i = 0; i < count; i += 1) {
      const [nameLength, extraLength, noteLength] = [28, 30, 32].map((offset) => directory.readUInt16LE(at + offset));
      entries.set(directory.toString('utf8', at + 46, at + 46 + nameLength), { method: directory.readUInt16LE(at + 10), packed: directory.readUInt32LE(at + 20), offset: directory.readUInt32LE(at + 42) });
      at += 46 + nameLength + extraLength + noteLength;
    }
    return {
      names: [...entries.keys()],
      // The text of an entry, or '' when there is none by that name.
      text(name) {
        const entry = entries.get(name);
        if (!entry) return '';
        if (entry.packed > MAX_ENTRY) throw new Error('The file is too large.');
        const header = read(entry.offset, 30);
        const data = read(entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28), entry.packed);
        return (entry.method === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: MAX_ENTRY })).toString('utf8');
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
