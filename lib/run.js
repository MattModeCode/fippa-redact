'use strict';

// Checks many documents at once and writes a redacted copy of each. The originals are only ever read.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPool } = require('./pool.js');
const { canRead, isPlain } = require('./read.js');
const { typeKept } = require('./office.js');
const { keyOf, tidy, categoriesFor } = require('./redact.js');
const { loadNames } = require('./names.js');
const { buildKnown, spread, canonical } = require('./spread.js');

const NAME = 'fippa-redact';
const FILES_PER_THREAD = 6;
const SPLIT_PAGES = 48; // a longer PDF is read in parts of this many pages
const BATCH = 4000; // how many documents are under way at most
const EXTENSION = { markdown: '.md', text: '.txt', same: '.md' };
const REASONS = new Set(['type', 'scan', 'locked', 'large', 'broken', 'closed', 'gone']);
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__']);

const dataFolder = () => process.env.FIPPA_REDACT_DATA || (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), NAME)
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', NAME) : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), NAME));
const recordOf = (output, data = dataFolder()) => path.join(data, `${crypto.createHash('sha256').update(path.resolve(output)).digest('hex').slice(0, 24)}.json`);
const loadRecord = (output, data) => { try { return JSON.parse(fs.readFileSync(recordOf(output, data), 'utf8')); } catch { return null; } };

// Every document in the files and folders given, with its path inside them. Links are not followed.
function listFiles(inputs, output, onClosed = (_folder, error) => { throw error; }) {
  const files = [];
  const walk = (folder, base) => {
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch (error) { onClosed(folder, error); return; }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(folder, entry.name);
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || file === output || SKIPPED_FOLDERS.has(entry.name)) continue;
      if (entry.isDirectory()) walk(file, base); else if (entry.isFile()) files.push({ file, relative: path.relative(base, file) });
    }
  };
  for (const input of inputs) {
    const file = realPath(path.resolve(input));
    const base = inputs.length === 1 && fs.statSync(file).isDirectory() ? file : path.dirname(file);
    if (fs.statSync(file).isDirectory()) walk(file, base); else files.push({ file, relative: path.relative(base, file) });
  }
  // One given twice, or inside a folder that is given too, is copied once.
  const seen = new Set();
  return files.filter(({ file }) => !seen.has(file) && seen.add(file));
}

// A label or a new ending can make a name longer than a disk allows, which is 255 bytes. Room is left for "(2)" and ".md".
function shorten(name) {
  const { name: stem, ext } = path.parse(name);
  if (Buffer.byteLength(name) <= 240) return name;
  const room = 240 - Buffer.byteLength(ext);
  let short = '';
  // Whole words and labels, so that no label is cut in two.
  for (const piece of stem.match(LABEL_OR_LETTER)) { if (Buffer.byteLength(short + piece) > room) break; short += piece; }
  return short.trimEnd() + ext;
}
const LABEL_OR_LETTER = /\[[^\]]{1,40} \d+\]|[\s\S]/gu;

// Where a path really is: a link, or "Course" for "course" on a disk that takes them as one. The end of it may not exist yet.
function realPath(file) {
  try { return fs.realpathSync.native(file); } catch { const parent = path.dirname(file); return parent === file ? file : path.join(realPath(parent), path.basename(file)); }
}

const setOf = (inputs) => inputs.map((input) => path.resolve(input)).sort();
const isSameSet = (record, inputs) => JSON.stringify(record?.inputs) === JSON.stringify(setOf(inputs));

// The same files go to the same folder again. Copies of other files stay where they are.
function defaultOutput(inputs, data = dataFolder()) {
  const first = path.resolve(inputs[0]);
  if (inputs.length === 1 && fs.statSync(first).isDirectory()) return `${first} (redacted)`;
  for (let i = 1; ; i += 1) {
    const folder = path.join(path.dirname(first), i === 1 ? 'Redacted' : `Redacted ${i}`);
    if (!fs.existsSync(folder) || isSameSet(loadRecord(folder, data), inputs)) return folder;
  }
}

// Labels count up per kind, in the order of the files, so the same folder gives the same labels each time. before: the
// labels of an earlier run. They are kept under a keyed hash of what they stand for, never the thing itself, so that a
// file added later does not shift them.
function createLabels({ salt = crypto.randomBytes(32).toString('hex'), labels: earlier = {} } = {}, renamed = { MacID: 'Username' }) {
  const labels = new Map();
  const hashes = { ...earlier };
  const counts = new Map();
  for (const label of Object.values(earlier)) { const [, name, number] = /^\[(.+) (\d+)\]$/.exec(label); counts.set(name, Math.max(counts.get(name) || 0, Number(number))); }
  function labelFor(type, value) {
    const name = renamed[type] || type;
    const key = `${name}:${canonical(type, value)}`;
    if (!labels.has(key)) {
      const hash = crypto.createHmac('sha256', salt).update(key).digest('base64url');
      if (!hashes[hash]) { counts.set(name, (counts.get(name) || 0) + 1); hashes[hash] = `[${name} ${counts.get(name)}]`; }
      labels.set(key, { type, value, label: hashes[hash] });
    }
    return labels.get(key).label;
  }
  return { labelFor, entries: () => [...labels.values()].map(({ type, value, label }) => [type, value, label]), saved: () => ({ salt, labels: hashes }) };
}

// rows: people to look for by name, as in buildPeople. keepWords: words that are never a name here. categories: what to
// hide, from categoriesFor. format: 'text', 'markdown', which keeps headings, lists and tables, or 'same' for the
// type of the original, where that can be done safely, and Markdown where it cannot. Files that are text already, such as
// .csv or .py, keep their type.
async function redactFiles({ inputs, rows = [], keepWords = [], categories = categoriesFor(), format = 'text', threads = os.availableParallelism(), data = dataFolder(), output = defaultOutput(inputs, data), onProgress = () => {} }) {
  const started = performance.now();
  if (!Object.hasOwn(EXTENSION, format)) throw new Error(`There is no format called "${format}". Use ${Object.keys(EXTENSION).join(', ')}.`);
  const target = path.resolve(output);
  const before = loadRecord(target, data);
  if (!isSameSet(before, inputs) && fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`${target} already has something in it. Choose an empty or new folder with -o.`);
  const closed = [];
  const files = listFiles(inputs, realPath(target), (file) => closed.push({ file, reason: 'closed' }));
  if (files.some(({ file }) => file.startsWith(realPath(target) + path.sep))) throw new Error('The folder for the copies is one of the folders to check. Choose another with -o.');
  const hadCopies = isSameSet(before, inputs) && fs.existsSync(target);
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  fs.mkdirSync(target, { recursive: true });

  // Deleting the folder with the copies starts the labels over.
  const labels = createLabels(hadCopies ? before.labels : undefined);
  const { labelFor } = labels;
  const counts = {};
  const documents = [];
  const refused = [...closed];
  const converted = []; // files that were to keep their type and could not
  const withoutPictures = []; // PDFs whose copy leaves out a picture or drawing
  const written = new Set();
  const lexicon = loadNames();
  const pool = await createPool({ size: Math.max(1, Math.min(threads, Math.ceil(files.length / FILES_PER_THREAD))), workerData: { names: lexicon.buffer, rows, keepWords: keepWords.map(keyOf), categories } });
  // Written whole beside the old one first, so that a run cut short never leaves half a record.
  const save = (copies) => { const file = recordOf(target, data); const next = `${file}.${process.pid}`; fs.writeFileSync(next, JSON.stringify({ output: target, inputs: setOf(inputs), at: new Date().toISOString(), labels: labels.saved(), documents: documents.filter(Boolean), copies }), { mode: 0o600 }); fs.renameSync(next, file); };

  const staff = new Set();
  const labelOf = (type, value) => (type === 'Person' && staff.has(canonical(type, value)) ? null : labelFor(type, value));
  function copyFor(file, parts, known) {
    const names = parts.map(({ text, spans }) => {
      const own = spans.map(({ start, end, type, value }) => ({ start, end, label: labelOf(type, value) }));
      let name = text;
      for (const { start, end, label } of [...own, ...spread(text, own, known)].sort((a, b) => b.start - a.start)) if (label) name = name.slice(0, start) + label + name.slice(end);
      return name;
    });
    const name = isPlain(file) ? names.join(path.sep) : format === 'same' && typeKept(file) ? names.join(path.sep).replace(/\.\w+$/, typeKept(file)) : names.join(path.sep) + EXTENSION[format];
    const { dir, name: stem, ext } = path.parse(name.split(path.sep).map(shorten).join(path.sep));
    let free = path.join(dir, stem + ext);
    // Two files can end up with one name once the names in them are hidden.
    for (let i = 2; written.has(free.toLowerCase()); i += 1) free = path.join(dir, `${stem} (${i})${ext}`);
    written.add(free.toLowerCase());
    return free;
  }
  async function findIn({ id, file, relative, isMarkdown = format !== 'text' && !(format === 'same' && typeKept(file)) }) {
    const whole = await pool.call('find', { id, file, relative, isMarkdown, splitAt: SPLIT_PAGES * 2 });
    if (!whole.pages) return whole;
    const parts = await Promise.all(Array.from({ length: Math.ceil(whole.pages / SPLIT_PAGES) }, (_, part) => pool.call('read', { file, pages: [part * SPLIT_PAGES, (part + 1) * SPLIT_PAGES] }, { isUrgent: true })));
    const text = parts.map((part) => part.text).join('\n\n');
    if (!text.trim()) return { reason: 'scan' };
    return pool.call('find', { id, file, relative, read: { text, unread: parts.reduce((sum, part) => sum + part.unread, 0) } }, { isUrgent: true });
  }
  const batches = Array.from({ length: Math.ceil(files.length / BATCH) }, (_, index) => files.slice(index * BATCH, (index + 1) * BATCH).map((one, at) => ({ ...one, id: index * BATCH + at })));
  const checked = [];
  try {
    save(before?.copies || []);
    for (const batch of batches) {
      // The largest first, so no long document is left running alone at the end.
      const bySize = batch.filter(({ file }) => canRead(file)).map((one) => ({ one, size: fs.statSync(one.file, { throwIfNoEntry: false })?.size ?? 0 })).sort((a, b) => b.size - a.size);
      for (const { one } of bySize) one.found = findIn(one).catch((error) => ({ reason: error.reason || 'broken' }));
      for (const { id, file, found } of batch) {
        const { reason, unread, path: parts, keys, staff: professors, thread } = found ? await found : { reason: 'type' };
        if (reason) refused.push({ file, reason }); else { checked[id] = { parts, keys, thread, unread }; for (const name of professors) staff.add(name); }
      }
    }
    // Only now is everything known that has to go, and which names belong to staff.
    for (const one of checked) if (one) one.labels = one.keys.map(([type, value]) => labelOf(type, value));
    for (const one of checked) for (const { spans } of one?.parts || []) for (const { type, value } of spans) labelOf(type, value);
    const entries = labels.entries();
    const known = buildKnown(entries, lexicon);
    const json = Buffer.from(JSON.stringify(entries));
    const bytes = new Uint8Array(new SharedArrayBuffer(json.length));
    bytes.set(json);
    const copies = files.map(({ file }, id) => checked[id] && copyFor(file, checked[id].parts, known));
    // Saved before the first copy is, so a run that is cut short still knows which files are its own.
    save([...new Set([...(before?.copies || []), ...copies.filter(Boolean)])]);
    let done = 0;
    for (const batch of batches) await Promise.all(batch.map(async ({ id, file, relative }) => {
      if (!checked[id]) return;
      const { labels: given, thread } = checked[id];
      let isMarkdown = format !== 'text' && !(format === 'same' && typeKept(file));
      const write = (on, own = given) => pool.call('write', { id, file, copy: path.join(target, copies[id]), labels: own, known: bytes, isSameType: format === 'same' && !isMarkdown }, { thread: on });
      const { first, unsure, pictures } = await write(thread).catch(async (error) => {
        if (!['again', 'unsafe'].includes(error.reason)) throw error;
        if (error.reason === 'unsafe') { isMarkdown = true; copies[id] += '.md'; converted.push(file); }
        // Read again, and labelled again, because it may have changed since.
        const { reason, keys, thread: other } = await findIn({ id, file, relative, isMarkdown });
        if (reason) throw Object.assign(new Error(reason), { reason });
        return write(other, keys.map(([type, value]) => labelOf(type, value)));
      }).catch((error) => { if (!REASONS.has(error.reason)) throw error; refused.push({ file, reason: error.reason }); return {}; });
      if (!first) return;
      if (pictures) withoutPictures.push(file);
      for (const label of Object.keys(first)) (counts[/^\[(.+) \d+\]$/.exec(label)[1]] ||= new Set()).add(label);
      documents[id] = { source: file, copy: copies[id], found: first, unsure, isMarkdown };
      done += 1;
      onProgress(done, files.length);
    }));
  } finally { await pool.close(); }

  // Copies from an earlier run whose original is gone, or can no longer be checked, must not stay behind.
  const current = new Set(documents.filter(Boolean).map((document) => document.copy));
  for (const copy of before?.copies || []) if (![...current].some((name) => name.toLowerCase() === copy.toLowerCase())) fs.rmSync(path.join(target, copy), { force: true });
  save([...current]);
  if (format === 'same') for (const [id, { file }] of files.entries()) if (documents[id] && !isPlain(file) && !typeKept(file)) converted.push(file);
  const partial = files.filter((_one, id) => documents[id] && checked[id].unread).map(({ file }) => file);
  return { output: target, copied: current.size, partial, converted, withoutPictures, unsure: documents.reduce((sum, one) => sum + (one?.unsure.length || 0), 0), refused, hidden: Object.fromEntries(Object.entries(counts).map(([type, given]) => [type, given.size])), ms: performance.now() - started };
}

// What each label of an earlier run stands for, read back from the originals. Nothing of it was stored.
async function whatWasHidden(output, { data } = {}) {
  const record = loadRecord(output, data);
  if (!record) throw new Error(`There is no record of a run for ${path.resolve(output)}.`);
  const known = new Map();
  const documents = [];
  const pool = await createPool();
  try {
    for (const { source, copy, found, isMarkdown } of record.documents) {
      const labels = Object.keys(found);
      if (!labels.length) continue;
      if (labels.some((label) => !known.has(label))) {
        let text = null;
        try { text = tidy((await pool.call('read', { file: source, isMarkdown })).text); } catch { /* moved or changed since */ }
        for (const label of labels) if (text !== null && !known.has(label)) known.set(label, text.slice(...found[label]).replace(/\s+/g, ' '));
      }
      documents.push({ source, copy, labels: labels.map((label) => ({ label, value: known.get(label) ?? '(the original has moved)' })) });
    }
  } finally { await pool.close(); }
  return documents;
}

// Words that stayed although they may be a name, with what stands around the first of each.
async function whatIsUnsure(output, { data } = {}) {
  const record = loadRecord(output, data);
  if (!record) throw new Error(`There is no record of a run for ${path.resolve(output)}.`);
  const words = new Map();
  const pool = await createPool();
  try {
    for (const { source, unsure = [], isMarkdown } of record.documents) {
      if (!unsure.length) continue;
      let text = '';
      try { text = tidy((await pool.call('read', { file: source, isMarkdown })).text); } catch { continue; } // moved or changed since
      for (const [start, end] of unsure) {
        const word = text.slice(start, end);
        if (!words.has(word)) words.set(word, { word, around: text.slice(Math.max(0, start - 40), end + 40).replace(/\s+/g, ' ').trim(), sources: [] });
        words.get(word).sources.push(source);
      }
    }
  } finally { await pool.close(); }
  return [...words.values()].sort((a, b) => b.sources.length - a.sources.length);
}

module.exports = { redactFiles, whatWasHidden, whatIsUnsure, listFiles, defaultOutput, dataFolder };
