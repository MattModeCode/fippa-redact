'use strict';

// Plain text out of a document. What cannot be read with certainty is refused, never passed on half-checked.
const fs = require('node:fs');
const path = require('node:path');
const { SaxesParser } = require('saxes');
const { openZip } = require('./zip.js');
const { inertMarkdown, ROW, finish, wordMarks, slideMarks, openDocumentMarks, htmlMarks } = require('./markdown.js');

const PLAIN = new Set(['.txt', '.md', '.markdown', '.rst', '.log', '.csv', '.tsv', '.tex', '.bib', '.json', '.jsonl', '.xml', '.yaml', '.yml', '.toml', '.ini', '.sql', '.srt', '.vtt', '.ics', '.vcf', '.ipynb',
  '.py', '.java', '.c', '.cpp', '.cc', '.h', '.hpp', '.cs', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.m', '.r', '.rb', '.go', '.rs', '.php', '.swift', '.kt', '.sh', '.css', '.ino', '.v', '.sv', '.vhd', '.asm']);
const CODE = new Set(['.ipynb', '.py', '.java', '.c', '.cpp', '.cc', '.h', '.hpp', '.cs', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.m', '.r', '.rb', '.go', '.rs', '.php', '.swift', '.kt', '.sh', '.css', '.ino', '.v', '.sv', '.vhd', '.asm', '.sql', '.json', '.jsonl', '.xml', '.yaml', '.yml', '.toml']);
const HTML = new Set(['.html', '.htm', '.xhtml']);
const MAX_BYTES = 512 * 1024 * 1024;
const MAX_TEXT = 64 * 1024 * 1024;
const MIN_TEXT = 40; // a document with less is almost surely a scan

// Why a document was refused: type, scan, locked, large, broken, closed or gone.
class Unreadable extends Error {
  constructor(reason) { super({ type: 'this type of file is not read', scan: 'it has no text, so it is probably a scan', locked: 'it needs a password', large: 'it is too large', broken: 'it is damaged or not what its name says', closed: 'it may not be opened', gone: 'it is no longer there', unsafe: 'it could not be given back in its own type with certainty' }[reason]); this.reason = reason; }
}

const extensionOf = (file) => path.extname(file).toLowerCase();
const ENTITIES = { commat: '@', period: '.', plus: '+', lowbar: '_', hyphen: '-', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', szlig: 'ß', aelig: 'æ', oelig: 'œ', oslash: 'ø', eth: 'ð', thorn: 'þ', inodot: 'ı', lstrok: 'ł', dstrok: 'đ', copy: '©', shy: '' };
// "eacute" is an e with an acute accent, and so on for every letter.
const ACCENTS = { acute: '\u0301', grave: '\u0300', circ: '\u0302', uml: '\u0308', tilde: '\u0303', cedil: '\u0327', ring: '\u030a', caron: '\u030c', breve: '\u0306', macr: '\u0304', ogon: '\u0328', dot: '\u0307', dblac: '\u030b' };
function named(code) {
  const [, letter, accent] = /^([a-z])(acute|grave|circ|uml|tilde|cedil|ring|caron|breve|macr|ogon|dot|dblac)$/i.exec(code) || [];
  if (letter) return (letter + ACCENTS[accent.toLowerCase()]).normalize('NFC');
  const plain = Object.hasOwn(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : undefined;
  return plain && /^\p{Lu}/u.test(code) && /^\p{L}$/u.test(plain) ? plain.toUpperCase() : plain;
}
const decode = (text) => text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code) => {
  if (code[0] !== '#') return named(code) ?? whole;
  const point = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
  return point > 0 && point < 0x110000 ? String.fromCodePoint(point) : ' ';
});

// Letters written as codes, such as "Andr&#233;", in text that keeps its tags. "&lt;" stays, or the file would change its meaning.
const LETTERS_CODED = new Set(['.xml', '.md', '.markdown']);
const decodeLetters = (text) => text.replace(/&(?:#x[0-9a-f]+|#\d+|[a-z]+);/gi, (code) => { const letter = decode(code); return /^[\p{L}\p{M}\d@.+_-]$/u.test(letter) ? letter : code; });
// Calendars and contact cards cut long lines in two, and old ones write é as =C3=A9.
const unfold = (text) => text
  .replace(/^([^:\n]*);ENCODING=QUOTED-PRINTABLE([^:\n]*):((?:[^\n]*=\r?\n)*[^\n]*)$/gim, (_all, before, after, value) => `${before}${after}:${Buffer.from(value.replace(/=\r?\n/g, '').replace(/[^\x00-\x7f]/g, encodeURIComponent).replace(/%/g, '=').replace(/=([0-9a-f]{2})/gi, (_hex, hex) => String.fromCharCode(parseInt(hex, 16))), 'latin1').toString('utf8')}`)
  .replace(/\r?\n[ \t]/g, '')
  .replace(/^(?:PHOTO|LOGO|SOUND|KEY|ATTACH|[^:\n]*;ENCODING=(?:b|base64)\b)[^\n]*(?:\r?\n[A-Za-z0-9+/]+=*(?=\r?$))*/gim, '');

function htmlToText(html, isMarkdown = false) {
  const text = decode(htmlMarks(html.replace(/<!--[\s\S]*?-->/g, ' '), isMarkdown)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<head\b[\s\S]*?<\/head>/i, ' ')
    .replace(/<\/(p|div|li|tr|h[1-6]|br)>|<br\s*\/?>/gi, '\n')
    // Inline tags sit inside a sentence, so removing them must not leave a gap ("<b>room 1</b>." is "room 1.").
    .replace(/<\/?(b|i|u|em|strong|span|a|font|sub|sup|small|mark|code)\b[^>]*>/gi, '')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ ?\n ?/g, '\n');
  const rows = text.replaceAll('\u0005', '\t');
  return isMarkdown ? finish(rows) : rows;
}

// The text of Office XML: what `pattern` captures, tabs and line ends for the marks it finds, and one line per table row.
function textOf(xml, pattern) {
  const out = [];
  let inCell = 0;
  for (const [mark, text, tag] of xml.matchAll(pattern)) {
    if (text !== undefined) out.push(decode(text));
    else if (/tab$/.test(tag)) out.push('\t');
    else if (/:tc$|table-cell$/.test(tag)) { if (mark[1] === '/') { inCell -= 1; if (out.at(-1) === ' \n') out.pop(); out.push('\t'); } else inCell += 1; }
    else if (/:tr$|table-row$/.test(tag)) out.push('\n');
    else out.push(inCell > 0 && mark[1] === '/' ? ' \n' : '\n');
  }
  // Paragraphs inside a cell share its line.
  return out.join('').replace(/ \n(?=[^\n]*\t)/g, ' ').replace(/ \n/g, '\n').replace(/[ \t]+\n/g, '\n');
}
const WORD_TEXT = /<(?:w|m):t(?:\s[^>]*)?>([^<]*)<\/(?:w|m):t>|<\/?(w:tab|w:br|w:cr|w:tc|w:tr|w:p)(?:\s[^>]*)?\/?>/g;
const DRAWING_TEXT = /<(?:a|m):t(?:\s[^>]*)?>([^<]*)<\/(?:a|m):t>|<\/?(a:tab|a:br|a:tc|a:tr|a:p)(?:\s[^>]*)?\/?>/g;
const ends = (pattern) => (xml) => textOf(xml.replace(/<(w:tr|w:p|a:tr|a:p)(\s[^>]*)?(\/?)>/g, (_all, tag, _rest, slash) => (slash ? `</${tag}>` : '')), pattern);
const wordText = ends(WORD_TEXT);
const drawingText = ends(DRAWING_TEXT);
const byNumber = (a, b) => (Number(/(\d+)\.xml$/.exec(a)?.[1]) || 0) - (Number(/(\d+)\.xml$/.exec(b)?.[1]) || 0);

// The files inside a Word document or a slide deck that hold its text, in the order they are read.
const partsNamed = (zip, start, part) => zip.names.filter((name) => new RegExp(`^${start}${part}`).test(name)).sort(byNumber);
const partsOf = (zip, kind) => (kind === '.docx'
  ? ['document', 'header', 'footer', 'footnotes', 'endnotes'].flatMap((part) => partsNamed(zip, 'word/', `${part}\\d*\\.xml$`)).map((name) => ({ name, xml: zip.text(name).replace(/<w:noBreakHyphen\s*\/>/g, '<w:t>-</w:t>') }))
  : ['slides/slide', 'notesSlides/notesSlide', 'diagrams/data', 'charts/chart'].flatMap((part) => partsNamed(zip, 'ppt/', `${part}[^/]*\\.xml$`)).map((name) => ({ name, xml: zip.text(name).replace(/<(?:p|p188):text>([^<]*)<\/(?:p|p188):text>/g, '<a:t>$1</a:t></a:p>') })));
const OFFICE = {
  '.docx': (zip, marks = (xml) => xml) => partsOf(zip, '.docx').map(({ xml }) => wordText(marks(xml))),
  '.pptx': (zip, marks = (xml) => xml) => partsOf(zip, '.pptx').map(({ xml }) => drawingText(marks(xml))),
  '.xlsx': readSheets,
};
OFFICE['.docm'] = OFFICE['.dotx'] = OFFICE['.docx'];
OFFICE['.pptm'] = OFFICE['.ppsx'] = OFFICE['.pptx'];
OFFICE['.xlsm'] = OFFICE['.xlsx'];
OFFICE['.odt'] = OFFICE['.ods'] = OFFICE['.odp'] = (zip, marks = (xml) => xml) => {
  // Deleted text is still in the file. A note says who wrote it and when, which must not run into its words.
  const whole = zip.text('content.xml').replace(/<text:tracked-changes\b[\s\S]*?<\/text:tracked-changes>/g, '').replace(/<office:annotation\b[^>]*>[\s\S]*?<\/office:annotation>/g, '');
  const xml = marks(whole).replace(/<text:s(?:\s+text:c="(\d+)")?\s*\/>/g, (_all, count) => ' '.repeat(Math.min(Number(count) || 1, 100)));
  const out = xml.replace(/^[\s\S]*?<office:body>/, '').replace(/<text:tab\/>/g, '\t').replace(/<text:line-break\/>/g, '\n')
    .replace(/<\/table:table-cell>/g, '\u0001').replace(/<\/text:p>(?=(?:<[^>]*>)*\u0001)/g, '').replace(/\u0001/g, '\t').replace(/<\/(?:text:p|text:h|table:table-row)>/g, '\n').replace(/<[^>]+>/g, '');
  return [decode(out).replace(/[ \t]+\n/g, '\n')];
};

// Every cell with its text, as { sheets: [{ name, rows: [{ attributes, cells }] }], notes }.
function readSheetCells(zip) {
  const stringOf = (xml) => decode([...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((match) => match[1]).join(''));
  const shared = [...zip.text('xl/sharedStrings.xml').matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>|<si\/>/g)].map((match) => stringOf(match[1] || ''));
  const columnOf = (letters) => [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;
  const sheets = zip.names.filter((name) => /^xl\/worksheets\/sheet\d*\.xml$/.test(name)).sort(byNumber).map((name) => ({ name, rows: [...zip.text(name).matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)].map(([, about, row]) => ({
    attributes: about,
    cells: [...row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map(([, attributes, inside = ''], index) => {
      const type = /\bt="(\w+)"/.exec(attributes)?.[1];
      const raw = /<v>([^<]*)<\/v>/.exec(inside)?.[1] ?? '';
      if (/<f\b/.test(inside) && !raw.trim()) throw new Unreadable('broken');
      const column = columnOf(/\br="([A-Z]+)/.exec(attributes)?.[1] || '');
      // Excel may store 400123456 as 4.00123456E8, which no rule would know.
      const text = type === 's' ? shared[Number(raw)] ?? '' : type === 'inlineStr' ? stringOf(inside) : /^-?[\d.]+E[+-]?\d+$/i.test(raw) ? String(Number(raw)) : decode(raw);
      return { attributes, inside, type, text, column: Math.min(column < 0 ? index : column, 16383) };
    }),
  })) }));
  return { sheets, notes: [] };
}
function readSheets(zip, marks) {
  const sign = marks ? ROW : '';
  const { sheets, notes } = readSheetCells(zip);
  return [...sheets.map(({ rows }) => rows.map((row) => {
    const cells = [];
    for (const { column, text } of row.cells) cells[column] = text.replace(/\s*\n\s*|\t/g, ' ');
    return sign + Array.from(cells, (cell) => cell ?? '').join('\t');
  }).join('\n')), ...notes];
}

// \u is followed by a stand-in for old programs, as many letters long as the last \uc says.
function rtfToText(rtf) {
  if (!/^\{\\rtf\d+\b/.test(rtf) || /\\bin\d+/i.test(rtf)) throw new Unreadable('broken');
  const out = [];
  const groups = [];
  const alphabet = /\\ansicpg(\d+)/.exec(rtf)?.[1];
  let decoder;
  try { decoder = new TextDecoder(RTF_ALPHABETS[alphabet] || `windows-${alphabet || 1252}`); } catch { throw new Unreadable('broken'); }
  let state = { skip: false, standIn: 1 };
  let left = 0; // letters of a stand-in still to pass over
  let bytes = [];
  const flush = () => { if (bytes.length) out.push(decoder.decode(Buffer.from(bytes))); bytes = []; };
  for (const [, word, number, hex, escaped, mark] of rtf.matchAll(/\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\([\s\S])|([\s\S])/gi)) {
    if (mark === '{') { groups.push(state); state = { ...state }; left = 0; continue; }
    if (mark === '}') { if (!groups.length) throw new Unreadable('broken'); state = groups.pop(); left = 0; continue; }
    if (escaped === '*' || /^(?:fonttbl|colortbl|stylesheet|info|pict|object|listtable|listoverridetable|generator|themedata|datastore)$/.test(word || '')) state.skip = true;
    if (word === 'uc') state.standIn = Number(number) || 0;
    if (state.skip) continue;
    if (left && (hex || escaped || (mark && !/[\r\n]/.test(mark)))) { left -= 1; continue; }
    if (hex) { bytes.push(parseInt(hex, 16)); continue; }
    if (mark && /[\r\n]/.test(mark)) continue;
    flush();
    if (word === 'u') { out.push(String.fromCharCode((Number(number) + 65536) % 65536)); left = state.standIn; }
    else if (/^(?:par|line|row|sect|page)$/.test(word || '') || /^[\r\n]$/.test(escaped || '')) out.push('\n');
    else if (/^(?:tab|cell)$/.test(word || '')) out.push('\t');
    else if (/^(?:[lr]quote|[lr]dblquote|[en]mdash|endash|emdash)$/.test(word || '')) out.push({ lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”' }[word] || '-');
    else if (escaped) out.push({ '~': ' ', _: '-', '-': '' }[escaped] ?? (/[{}\\]/.test(escaped) ? escaped : ''));
    else if (mark) out.push(mark);
  }
  if (groups.length) throw new Unreadable('broken');
  flush();
  return out.join('');
}
const RTF_ALPHABETS = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 10000: 'macintosh', 65001: 'utf-8' };

// A spreadsheet saved as "Unicode text" is UTF-16, and read as anything else its names would have a gap in every letter.
function decodeBytes(bytes, saysItself = false) {
  if (['fffe0000', '0000feff'].includes(bytes.subarray(0, 4).toString('hex'))) throw new Unreadable('broken'); // UTF-32
  const mark = bytes.subarray(0, 2).toString('hex');
  if (mark === 'fffe' || mark === 'feff') {
    try { return new TextDecoder(mark === 'fffe' ? 'utf-16le' : 'utf-16be', { fatal: true }).decode(bytes); }
    catch { throw new Unreadable('broken'); }
  }
  if (bytes.includes(0)) throw new Unreadable('broken');
  // A web page or XML file names the alphabet it was written in.
  const alphabet = saysItself && /<(?:meta\b[^>]*?charset|\?xml\b[^>]*?encoding)\s*=\s*["']?([\w-]+)/i.exec(bytes.subarray(0, 4096).toString('latin1'))?.[1];
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch {
    if (alphabet && !/^utf-?8$/i.test(alphabet)) try { return new TextDecoder(alphabet, { fatal: true }).decode(bytes); } catch { throw new Unreadable('broken'); }
    return new TextDecoder('windows-1252').decode(bytes); }
}

let engine = null;
function pdfEngine(module) {
  engine ||= import('clawpdf').then(({ createEngine }) => createEngine(module && {
    // Compiled once and shared by every worker.
    instantiateWasm: (imports, done) => { WebAssembly.instantiate(module, imports).then((instance) => done(instance, module)); return {}; },
  }));
  return engine;
}

// The name and bytes of each file attached to the document.
function* attachedTo({ engine, documentHandle }) {
  const { module } = engine;
  const copy = (read) => { // read(at, room, sizeAt) answers like PDFium: asked with no room, it only gives the size
    const sizeAt = engine.malloc(4);
    let at = 0;
    try {
      const size = read(0, 0, sizeAt) && Buffer.from(module.HEAPU8.subarray(sizeAt, sizeAt + 4)).readUInt32LE();
      if (!size || size > MAX_TEXT) return Buffer.alloc(0);
      at = engine.malloc(size);
      return read(at, size, sizeAt) ? Buffer.from(module.HEAPU8.subarray(at, at + size)) : Buffer.alloc(0);
    } finally { if (at) module.wasmExports.free(at); module.wasmExports.free(sizeAt); }
  };
  for (let i = module._FPDFDoc_GetAttachmentCount(documentHandle) - 1; i >= 0; i -= 1) {
    const file = module._FPDFDoc_GetAttachment(documentHandle, i);
    const length = file ? module._FPDFAttachment_GetName(file, 0, 0) : 0;
    let name = '';
    if (length > 2) { const at = engine.malloc(length); try { module._FPDFAttachment_GetName(file, at, length); name = Buffer.from(module.HEAPU8.subarray(at, at + length - 2)).toString('utf16le'); } finally { module.wasmExports.free(at); } }
    yield { name, bytes: file ? copy((at, room, sizeAt) => module._FPDFAttachment_GetFile(file, at, room, sizeAt)) : Buffer.alloc(0) };
  }
}

// The words in notes, form fields and attached text, and how many attached files could not be read. LaTeX attaches a
// small XML file for every equation. They are in the document but not in its text.
const NOTE_KEYS = ['Contents', 'T', 'V', 'Subj', 'TU']; // what it says, who wrote it or the field's name, its value, subject and hint
const ATTACHED_FILE = 17;
function notesIn(pdf) {
  const { engine } = pdf;
  const { module } = engine;
  const keys = NOTE_KEYS.map((key) => engine.stringToCString(key));
  const words = new Set();
  let files = 0;
  for (const { name, bytes } of attachedTo(pdf)) {
    // Only the names of the tags are dropped: a comment or an attribute can hold a name too.
    try { if (!bytes.length || !PLAIN.has(extensionOf(name))) throw new Unreadable('type'); words.add(`${name} ${decode(decodeBytes(bytes).replace(/<\/?[\w:!?.-]+|\/?>|[="]/g, ' '))}`.replace(/\s+/g, ' ').trim()); } catch { files += 1; }
  }
  try {
    for (let number = 1; number <= pdf.pageCount; number += 1) {
      pdf.withLoadedPage(number, (page) => {
        for (let i = module._FPDFPage_GetAnnotCount(page) - 1; i >= 0; i -= 1) {
          const note = module._FPDFPage_GetAnnot(page, i);
          if (!note) continue;
          if (module._FPDFAnnot_GetSubtype(note) === ATTACHED_FILE) files += 1;
          for (const key of keys) {
            const bytes = module._FPDFAnnot_GetStringValue(note, key, 0, 0);
            if (bytes <= 2) continue;
            const at = engine.malloc(bytes);
            try { module._FPDFAnnot_GetStringValue(note, key, at, bytes); words.add(Buffer.from(module.HEAPU8.subarray(at, at + bytes - 2)).toString('utf16le')); } finally { module.wasmExports.free(at); }
          }
          module._FPDFPage_CloseAnnot(note);
        }
      });
    }
  } finally { for (const key of keys) module.wasmExports.free(key); }
  return { words: [...words], files };
}

// pages: [first, end) to read only a part. splitAt: a document with more pages than this answers { pages } instead, so
// that several threads can share it.
const openPdf = async (file, module) => (await pdfEngine(module)).open(fs.readFileSync(file)).catch((error) => { throw new Unreadable(error.name === 'PdfPasswordError' ? 'locked' : 'broken'); });
async function readPdf(file, { pdfModule: module, pages: [first, end] = [0, Infinity], splitAt = Infinity, isThorough = false }) {
  const pdf = await openPdf(file, module);
  try {
    if (pdf.pageCount > splitAt) return { pages: pdf.pageCount };
    const pages = [];
    let length = 0;
    for (let i = first; i < Math.min(end, pdf.pageCount); i++) {
      pdf.withLoadedPage(i + 1, (page) => require('./pdf.js').validatePdfPage(pdf.engine, page));
      const page = pdf.page(i + 1);
      try {
        const text = page.text();
        length += text.length + 2;
        if (length > MAX_TEXT) throw new Unreadable('large');
        pages.push(text);
      } finally { page[Symbol.dispose]?.(); }
    }
    const { title, author, subject, keywords } = pdf.metadata;
    const notes = isThorough ? notesIn(pdf) : { words: [], files: first ? 0 : pdf.engine.module._FPDFDoc_GetAttachmentCount(pdf.documentHandle) };
    return { text: pages.join('\n\n'), about: [title, author, subject, keywords, ...notes.words].filter(Boolean).join('\n'), unread: pages.filter((text) => text.replace(/\s/g, '').length < 5).length + notes.files };
  } finally { pdf.destroy(); }
}

// Names that Office keeps in places nobody sees: who wrote a comment or a change, the description of a picture, the
// company, and the folder a linked file came from.
const UNSEEN_NAMES = /\b(?:author|displayName|userId|userName|lastEditedBy|initials|descr|title|name)="([^"]{2,})"|<(?:Manager|Company|vt:lpwstr|p:text)>([^<]+)<|Target="((?:file|mailto):[^"]+)"/g;
const unseenIn = (zip) => [...new Set(zip.names.filter((name) => /\.(?:xml|rels)$/.test(name) && !/theme|styles|fontTable|settings/i.test(name)).flatMap((name) => [...zip.text(name).matchAll(UNSEEN_NAMES)].map((match) => decode(match[1] || match[2] || match[3]))))].join('\n');

const MARKS_OF = { '.docx': wordMarks, '.docm': wordMarks, '.dotx': wordMarks, '.pptx': () => slideMarks, '.pptm': () => slideMarks, '.ppsx': () => slideMarks };
function readOffice(file, kind, { isThorough = false, isMarkdown = false }) {
  let zip;
  try { zip = openZip(file); } catch (error) {
    if (error.reason === 'large') throw new Unreadable('large');
    // A Word file with a password is stored in the container of older Office files.
    const start = Buffer.alloc(4);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, start, 0, 4, 0); } finally { fs.closeSync(fd); }
    throw new Unreadable(start.toString('hex') === 'd0cf11e0' ? 'locked' : 'broken');
  }
  try {
    for (const name of zip.names) if (/\.(?:xml|rels)$/i.test(name)) {
      checkXml(zip.text(name));
    }
    const marks = isMarkdown ? (MARKS_OF[kind] || (() => openDocumentMarks))(zip) : undefined;
    const text = OFFICE[kind](zip, marks).map((part) => (isMarkdown ? finish(part) : part)).filter((part) => part.trim()).join('\n\n');
    const people = zip.text('docProps/core.xml') + zip.text('meta.xml');
    const about = [...people.matchAll(/<(?:dc:creator|cp:lastModifiedBy|dc:title|dc:subject|cp:keywords|dc:description|meta:initial-creator)(?:\s[^>]*)?>([^<]+)</g)].map((match) => decode(match[1])).join('\n');
    // Text that was deleted but is still inside the file.
    const deleted = kind === '.docx' ? [...zip.text('word/document.xml').matchAll(/<w:delText(?:\s[^>]*)?>([^<]*)</g)].map((match) => decode(match[1])).join('')
      : [...zip.text('content.xml').matchAll(/<text:tracked-changes\b[\s\S]*?<\/text:tracked-changes>/g)].map(([xml]) => decode(xml.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim()).join('\n');
    const inside = zip.names.filter((name) => /\/embeddings\//.test(name)).length;
    return { text, about: [about, deleted, isThorough && unseenIn(zip)].filter(Boolean).join('\n'), unread: inside };
  } catch (error) { throw error instanceof Unreadable ? error : new Unreadable('broken'); } finally { zip.close(); }
}

// Learning systems such as Brightspace hand out a web page and its pictures as one zip file, still named .html.
function readPackedPage(file, isMarkdown) {
  const zip = openZip(file);
  try {
    const pages = zip.names.filter((name) => HTML.has(extensionOf(name)));
    return { text: pages.map((name) => htmlToText(zip.text(name), isMarkdown)).join('\n\n'), about: zip.names.join('\n'), unread: zip.names.filter((name) => canRead(name) && !pages.includes(name) && extensionOf(name) !== '.css' && extensionOf(name) !== '.js').length };
  } catch { throw new Unreadable('broken'); } finally { zip.close(); }
}

const canRead = (file) => { const kind = extensionOf(file); return kind === '.pdf' || kind === '.rtf' || HTML.has(kind) || PLAIN.has(kind) || Object.hasOwn(OFFICE, kind); };

// { text, about, unread }: the text, what the file says about itself (author, title, deleted text), and how many of its
// parts could not be checked: pages without text, and other documents inside it. isThorough also looks for what only
// matters when the file itself is passed on: notes and form fields, picture descriptions, who made a change. isMarkdown keeps
// headings, lists and tables. Throws Unreadable.
function checkXml(xml) {
  if (/<!DOCTYPE/i.test(xml)) throw new Unreadable('broken');
  try { new SaxesParser().write(xml).close(); } catch { throw new Unreadable('broken'); }
}

async function readDocument(file, options = {}) {
  const kind = extensionOf(file);
  if (!canRead(file)) throw new Unreadable('type');
  let size;
  try { const info = fs.statSync(file); if (!info.isFile()) throw new Unreadable('broken'); size = info.size; fs.accessSync(file, fs.constants.R_OK); } catch (error) { throw new Unreadable(error.code === 'ENOENT' ? 'gone' : 'closed'); }
  if (size > MAX_BYTES) throw new Unreadable('large');
  let result;
  if (kind === '.pdf') {
    result = await readPdf(file, options);
    if (result.pages || options.pages) return result;
  }
  else if (Object.hasOwn(OFFICE, kind)) result = readOffice(file, kind, options);
  else {
    const bytes = fs.readFileSync(file);
    if (HTML.has(kind) && bytes.subarray(0, 4).toString('latin1') === 'PK\x03\x04') result = readPackedPage(file, options.isMarkdown);
    else {
      const text = decodeBytes(bytes, HTML.has(kind) || kind === '.xml');
      if (kind === '.xml') checkXml(text);
      result = { text: HTML.has(kind) ? htmlToText(text, options.isMarkdown) : kind === '.rtf' ? rtfToText(text) : kind === '.ics' || kind === '.vcf' ? unfold(text) : LETTERS_CODED.has(kind) ? decodeLetters(text) : text, about: '', unread: 0 };
    }
  }
  if (['.md', '.markdown'].includes(kind) || (options.isMarkdown && !PLAIN.has(kind))) result.text = inertMarkdown(result.text);
  if (result.text.length > MAX_TEXT) throw new Unreadable('large');
  if ((kind === '.pdf' || Object.hasOwn(OFFICE, kind)) && result.text.replace(/\s/g, '').length < MIN_TEXT) throw new Unreadable('scan');
  return PLAIN.has(kind) ? result : { ...result, text: result.text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() };
}

module.exports = { openPdf, partsOf, readSheetCells, readDocument, canRead, htmlToText, decode, isPlain: (file) => PLAIN.has(extensionOf(file)), isCode: (file) => CODE.has(extensionOf(file)), Unreadable };
