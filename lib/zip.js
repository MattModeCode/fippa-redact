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

module.exports = { openZip };
