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

const { publish, records, fail, real, version, hash } = require('./publication.js');
const { isStructured, structuredText } = require('./structured.js');

const NAME = 'fippa-redact';
const FILES_PER_THREAD = 6;
const BATCH = 4000; // how many documents are under way at most
const EXTENSION = { markdown: '.md', text: '.txt', same: '.md' };
const resourceFailure = () => fail('Insufficient memory or time to finish. Try fewer or smaller documents.');
const REASONS = new Set(['type', 'scan', 'locked', 'large', 'broken', 'closed', 'gone']);
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__']);

const dataFolder = () => process.env.FIPPA_REDACT_DATA || (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), NAME)
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', NAME) : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), NAME));
// Every document in the files and folders given, with its path inside them. Links are not followed.
function listFiles(inputs, output, onClosed = (_folder, error) => { throw error; }, data) {
  const files = [];
  const walk = (folder, base) => {
    let entries;
    try { entries = fs.readdirSync(folder, { withFileTypes: true }); } catch (error) { onClosed(folder, error); return; }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(folder, entry.name);
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || file === output || file === data || SKIPPED_FOLDERS.has(entry.name)) continue;
      if (entry.isDirectory()) walk(file, base); else if (entry.isFile()) files.push({ file, relative: path.relative(base, file) });
    }
  };
  for (const input of inputs) {
    const file = real(path.resolve(input));
    const base = inputs.length === 1 && fs.statSync(file).isDirectory() ? file : path.dirname(file);
    if (fs.statSync(file).isDirectory()) walk(file, base); else if (fs.statSync(file).isFile()) files.push({ file, relative: path.relative(base, file) }); else fail('Inputs must be regular files or folders.');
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

const setOf = (inputs) => inputs.map((input) => real(path.resolve(input))).sort();
const isSameSet = (record, inputs) => JSON.stringify(record?.inputs) === JSON.stringify(setOf(inputs));

// The same files go to the same folder again. Copies of other files stay where they are.
function defaultOutput(inputs, data = dataFolder()) {
  const first = path.resolve(inputs[0]);
  for (let i = 1; ; i += 1) {
    const folder = path.join(path.dirname(first), i === 1 ? 'Redacted' : `Redacted ${i}`);
    if (!fs.existsSync(folder)) return folder;
    try { if (isSameSet(records(real(folder), data).current(), inputs)) return folder; } catch { /* Leave unverifiable folders alone. */ }
  }
}

// Labels count up per kind, in the order of the files, so the same folder gives the same labels each time. before: the
// labels of an earlier run. They are kept under a keyed hash of what they stand for, never the thing itself, so that a
// file added later does not shift them.
function createLabels({ salt = crypto.randomBytes(32).toString('hex'), labels: earlier = {} } = {}, reserved, renamed = { MacID: 'Username' }) {
  const labels = new Map();
  const hashes = { ...earlier };
  const counts = new Map();
  for (const label of Object.values(earlier)) { const [, name, number] = /^\[(.+) (\d+)\]$/.exec(label); counts.set(name, Math.max(counts.get(name) || 0, Number(number))); }
  function labelFor(type, value) {
    const name = renamed[type] || type;
    const key = `${name}:${canonical(type, value)}`;
    if (!labels.has(key)) {
      const hash = crypto.createHmac('sha256', salt).update(key).digest('base64url');
      while (!hashes[hash] || reserved.has(hashes[hash])) { counts.set(name, (counts.get(name) || 0) + 1); hashes[hash] = `[${name} ${counts.get(name)}]`; }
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
  if (!Object.hasOwn(EXTENSION, format)) fail('Use markdown, text or same for the copy format.');
  if (!Number.isSafeInteger(threads) || threads < 1) fail('Use a positive number of threads.');
  return publish(output, data, setOf(inputs), ({ stage, before, target, data: state }) =>
    build({ inputs, rows, keepWords, categories, format, threads, onProgress, stage, before, target, state, started }));
}

async function build({ inputs, rows, keepWords, categories, format, threads, onProgress, stage, before, target, state, started }) {
  const closed = [];
  const files = listFiles(inputs, target, (file) => closed.push({ file, reason: 'closed' }), state);
  const reserved = new Set();
  const labels = createLabels(before?.labels, reserved);
  const { labelFor } = labels;
  const counts = {};
  const documents = [];
  const refused = [...closed];
  const converted = []; // files that were to keep their type and could not
  const withoutPictures = []; // PDFs whose copy leaves out a picture or drawing
  const written = new Set();
  const lexicon = loadNames();
  const pool = await createPool({ size: Math.max(1, Math.min(threads, 4, Math.ceil(files.length / FILES_PER_THREAD))), workerData: { names: lexicon.buffer, rows, keepWords: keepWords.map(keyOf), categories } });
  const staff = new Set();
  const labelOf = (type, value) => (type === 'Person' && staff.has(canonical(type, value)) ? null : labelFor(type, value));
  function allocate(name) {
    const { dir, name: stem, ext } = path.parse(name.split(path.sep).map(shorten).join(path.sep));
    let free = path.join(dir, stem + ext);
    for (let i = 2; written.has(free.normalize('NFC').toLowerCase()); i += 1) free = path.join(dir, `${stem} (${i})${ext}`);
    written.add(free.normalize('NFC').toLowerCase());
    return free;
  }
  function copyFor(file, checked, known) {
    checked.pathFound = {};
    const names = checked.parts.map(({ text, spans }, index) => {
      const own = spans.map(({ start, end, type, value }) => ({ start, end, label: labelFor(type, value) }));
      let name = text;
      for (const { start, end, label } of [...own, ...spread(text, own, known)].sort((a, b) => b.start - a.start)) {
        if (!label) continue;
        checked.pathFound[label] ||= [index, start, end];
        name = name.slice(0, start) + label + name.slice(end);
      }
      if (!name || /[\\/\0]|^\.+$/.test(name)) fail('A copy name cannot be safely represented.');
      return name;
    });
    const ext = path.extname(file);
    const same = format === 'same' && typeKept(file);
    return allocate(names.join(path.sep) + (same || ext) + (same || isPlain(file) ? '' : EXTENSION[format]));
  }
  function findIn({ id, file, relative, isMarkdown = format !== 'text' && !(format === 'same' && typeKept(file)) }) {
    return pool.call('find', { id, file, relative, isMarkdown });
  }
  const batches = Array.from({ length: Math.ceil(files.length / BATCH) }, (_, index) => files.slice(index * BATCH, (index + 1) * BATCH).map((one, at) => ({ ...one, id: index * BATCH + at })));
  const checked = [];
  try {
    let keyCount = 0;
    for (const batch of batches) {
      // The largest first, so no long document is left running alone at the end.
      const bySize = batch.filter(({ file }) => canRead(file)).map((one) => ({ one, size: fs.statSync(one.file, { throwIfNoEntry: false })?.size ?? 0 })).sort((a, b) => b.size - a.size);
      for (const { one } of bySize) {
        const info = fs.lstatSync(one.file, { bigint: true, throwIfNoEntry: false });
        if (info?.isFile()) one.version = version(info);
        one.found = info?.isFile() ? findIn(one).catch((error) => ({ reason: error.reason || 'broken' })) : { reason: 'gone' };
      }
      for (const one of batch) {
        const { id, file, found } = one;
        const { reason, unread, path: parts, keys, staff: professors, existing, fingerprint, thread } = found ? await found : { reason: 'type' };
        delete one.found;
        if (reason === 'resource') resourceFailure();
        if (reason) { refused.push({ file, reason }); continue; }
        keyCount += keys.length;
        if (keyCount > 1000000) fail('Too many matches to process safely. Use smaller batches.');
        checked[id] = { parts, keys, thread, unread, fingerprint };
        for (const label of existing) reserved.add(label);
        for (const name of professors) staff.add(name);
      }
    }
    // Only now is everything known that has to go, and which names belong to staff.
    for (const one of checked) for (const [type, value, explicit] of one?.keys || []) {
      if (explicit || type === 'Student') staff.delete(canonical(type, value));
    }
    for (const one of checked) if (one) {
      one.labels = one.keys.map(([type, value]) => labelOf(type, value));
      delete one.keys;
    }
    for (const one of checked) for (const { spans } of one?.parts || []) for (const { type, value } of spans) labelFor(type, value);
    const entries = labels.entries();
    const known = buildKnown(entries, lexicon);
    const json = Buffer.from(JSON.stringify(entries));
    const bytes = new Uint8Array(new SharedArrayBuffer(json.length));
    bytes.set(json);
    const copies = files.map(({ file }, id) => checked[id] && copyFor(file, checked[id], known));
    let done = 0;
    for (const batch of batches) await Promise.all(batch.map(async ({ id, file, relative }) => {
      if (!checked[id]) return;
      const { labels: given, thread } = checked[id];
      let isMarkdown = format !== 'text' && !(format === 'same' && typeKept(file));
      const write = (on, own = given) => pool.call('write', { id, file, copy: path.join(stage, copies[id]), labels: own, known: bytes, isSameType: format === 'same' && !isMarkdown }, { thread: on });
      const { first, unsure, positions, pictures } = await write(thread).catch(async (error) => {
        if (!['again', 'unsafe'].includes(error.reason)) throw error;
        if (error.reason === 'unsafe') { isMarkdown = true; copies[id] = allocate(copies[id] + '.md'); converted.push(file); }
        // Read again, and labelled again, because it may have changed since.
        const { reason, keys, thread: other, fingerprint } = await findIn({ id, file, relative, isMarkdown });
        if (reason) throw Object.assign(new Error(reason), { reason });
        checked[id].fingerprint = fingerprint;
        return write(other, keys.map(([type, value]) => labelOf(type, value)));
      }).catch((error) => {
        if (error.reason === 'resource') resourceFailure();
        if (error.reason === 'write') fail('Could not write a copy. Check disk space and permissions.');
        if (!REASONS.has(error.reason)) throw error;
        refused.push({ file, reason: error.reason });
        return {};
      });
      if (!first) return;
      if (pictures) withoutPictures.push(file);
      const { pathFound, fingerprint } = checked[id];
      for (const label of Object.keys({ ...first, ...pathFound })) (counts[/^\[(.+) \d+\]$/.exec(label)[1]] ||= new Set()).add(label);
      documents[id] = { source: file, relative, copy: copies[id], found: first, pathFound, unsure, positions, fingerprint, isMarkdown };
      done += 1;
      onProgress(done, files.length);
    }));
  } finally { await pool.close(); }

  const kept = documents.filter(Boolean);
  const check = () => {
    for (const batch of batches) for (const { file, version: start } of batch) {
      if (!start) continue;
      const info = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
      if (!info?.isFile() || start !== version(info) || real(file) !== file) fail('An input changed during the run. Try again.');
    }
  };
  if (format === 'same') for (const [id, { file }] of files.entries()) if (documents[id] && !isPlain(file) && !typeKept(file)) converted.push(file);
  const partial = files.filter((_one, id) => documents[id] && checked[id].unread).map(({ file }) => file);
  const result = { output: target, copied: kept.length, partial, converted, withoutPictures, unsure: documents.reduce((sum, one) => sum + (one?.unsure.length || 0), 0), refused, hidden: Object.fromEntries(Object.entries(counts).map(([type, given]) => [type, given.size])), ms: performance.now() - started };
  return { result, record: { documents: kept, labels: labels.saved() }, check };
}

async function lookup(output, data, review) {
  const target = real(path.resolve(output));
  const store = records(target, data || dataFolder());
  if (store.pending()) fail('A run is incomplete. Run it again before viewing the record.');
  const record = store.current();
  if (!record) fail('There is no record for that folder.');
  const pool = await createPool({ size: 1 });
  const documents = [];
  const words = new Map();
  try {
    for (const [index, doc] of record.documents.entries()) {
      const { source, relative, copy, found, pathFound, unsure, positions, fingerprint, isMarkdown } = doc;
      if (review ? !unsure.length : !Object.keys(found).length && !Object.keys(pathFound).length) continue;
      let text;
      try {
        const raw = (await pool.call('read', { file: source, isMarkdown })).text;
        text = isStructured(source) ? structuredText(source, raw) : tidy(raw);
        if (hash(text) !== fingerprint) throw new Error();
      } catch {
        if (review) fail('An original changed or is unavailable. Run redaction again before reviewing it.');
        const labels = Object.keys({ ...found, ...pathFound }).map((label) => ({ label, value: '(unavailable — original changed or moved)' }));
        documents.push({ source, copy, labels });
        continue;
      }
      if (!review) {
        const labels = Object.entries(found).map(([label, range]) => ({ label, value: text.slice(...range).replace(/\s+/g, ' ') }));
        const parts = relative.split(path.sep);
        parts[parts.length - 1] = path.parse(parts.at(-1)).name;
        for (const [label, [part, start, end]] of Object.entries(pathFound)) {
          if (!found[label]) labels.push({ label, value: tidy(parts[part]).slice(start, end) });
        }
        documents.push({ source, copy, labels });
        continue;
      }
      // Mask every occurrence before taking an excerpt around a candidate.
      let at = 0;
      const masked = positions.map(([start, end]) => {
        const piece = text.slice(at, start);
        at = end;
        return piece + '•'.repeat(end - start);
      }).join('') + text.slice(at);
      for (const [start, end] of unsure) {
        const word = masked.slice(start, end);
        if (!words.has(word)) words.set(word, { word, around: masked.slice(Math.max(0, start - 40), end + 40).replace(/\s+/g, ' ').trim(), sources: [], firstDocument: index + 1 });
        words.get(word).sources.push(copy);
      }
    }
  } finally { await pool.close(); }
  return review ? [...words.values()].sort((a, b) => b.sources.length - a.sources.length) : documents;
}
const whatWasHidden = (output, { data } = {}) => lookup(output, data, false);
const whatIsUnsure = (output, { data } = {}) => lookup(output, data, true);

module.exports = { redactFiles, whatWasHidden, whatIsUnsure, listFiles, defaultOutput, dataFolder };
