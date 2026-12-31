'use strict';

// Checks many documents at once and writes a redacted copy of each. The originals are only ever read.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createPool } = require('./pool.js');
const { canRead, isPlain } = require('./read.js');
const { keyOf, tidy, replace, categoriesFor } = require('./redact.js');
const { loadNames } = require('./names.js');

const NAME = 'fippa-redact';
const FILES_PER_THREAD = 6;
const SPLIT_PAGES = 48; // a longer PDF is read in parts of this many pages
const BATCH = 4000; // how many documents are held in memory at most
const SKIPPED_FOLDERS = new Set(['node_modules', '__pycache__']);

const dataFolder = () => process.env.FIPPA_REDACT_DATA || (process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), NAME)
  : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', NAME) : path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), NAME));
const recordOf = (output, data = dataFolder()) => path.join(data, `${crypto.createHash('sha256').update(path.resolve(output)).digest('hex').slice(0, 24)}.json`);
const loadRecord = (output, data) => { try { return JSON.parse(fs.readFileSync(recordOf(output, data), 'utf8')); } catch { return null; } };

// Every document in the files and folders given, with its path inside them. Links are not followed.
function listFiles(inputs, output) {
  const files = [];
  const walk = (folder, base) => {
    for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const file = path.join(folder, entry.name);
      if (entry.name.startsWith('.') || entry.name.startsWith('~$') || file === output || SKIPPED_FOLDERS.has(entry.name)) continue;
      if (entry.isDirectory()) walk(file, base); else if (entry.isFile()) files.push({ file, relative: path.relative(base, file) });
    }
  };
  for (const input of inputs) {
    const file = path.resolve(input);
    const base = inputs.length === 1 && fs.statSync(file).isDirectory() ? file : path.dirname(file);
    if (fs.statSync(file).isDirectory()) walk(file, base); else files.push({ file, relative: path.relative(base, file) });
  }
  return files;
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

// Labels count up per kind, in the order of the files, so the same folder gives the same labels each time.
function createLabels(renamed = { MacID: 'Username' }) {
  const labels = new Map();
  const counts = new Map();
  return (type, value) => {
    const name = renamed[type] || type;
    const key = `${name}:${keyOf(value).split(/[\s,_-]+/).sort().join(' ')}`;
    if (!labels.has(key)) { counts.set(name, (counts.get(name) || 0) + 1); labels.set(key, `[${name} ${counts.get(name)}]`); }
    return labels.get(key);
  };
}

// rows: people to look for by name, as in buildPeople. keepWords: words that are never a name here. categories: what to
// hide, from categoriesFor.
async function redactFiles({ inputs, rows = [], keepWords = [], categories = categoriesFor(), threads = os.availableParallelism(), data = dataFolder(), output = defaultOutput(inputs, data), onProgress = () => {} }) {
  const started = performance.now();
  const target = path.resolve(output);
  const before = loadRecord(target, data);
  if (!isSameSet(before, inputs) && fs.existsSync(target) && fs.readdirSync(target).length) throw new Error(`${target} already has something in it. Choose an empty or new folder with -o.`);
  const files = listFiles(inputs, target);
  if (files.some(({ file }) => path.dirname(file) === target || file.startsWith(target + path.sep))) throw new Error('The folder for the copies is one of the folders to check. Choose another with -o.');
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  fs.mkdirSync(target, { recursive: true });

  const labelFor = createLabels();
  const counts = {};
  const documents = [];
  const refused = [];
  const written = new Set();
  const pool = await createPool({ size: Math.max(1, Math.min(threads, Math.ceil(files.length / FILES_PER_THREAD))), workerData: { names: loadNames().buffer, rows, keepWords: keepWords.map(keyOf), categories } });
  // Saved first, so a run that is cut short still knows which files are its own.
  const save = () => fs.writeFileSync(recordOf(target, data), JSON.stringify({ output: target, inputs: setOf(inputs), at: new Date().toISOString(), documents, copies: [...new Set([...(before?.copies || []), ...written])] }), { mode: 0o600 });

  function copyFor(file, parts) {
    const names = parts.map(({ text, spans }) => replace(text, spans, labelFor).text);
    const name = isPlain(file) ? names.join(path.sep) : `${names.join(path.sep)}.txt`;
    const { dir, name: stem, ext } = path.parse(name);
    let free = name;
    // Two files can end up with one name once the names in them are hidden.
    for (let i = 2; written.has(free.toLowerCase()); i += 1) free = path.join(dir, `${stem} (${i})${ext}`);
    written.add(free.toLowerCase());
    return free;
  }
  async function findIn({ id, file, relative }) {
    const whole = await pool.call('find', { id, file, relative, splitAt: SPLIT_PAGES * 2 });
    if (!whole.pages) return whole;
    const parts = await Promise.all(Array.from({ length: Math.ceil(whole.pages / SPLIT_PAGES) }, (_, part) => pool.call('read', { file, pages: [part * SPLIT_PAGES, (part + 1) * SPLIT_PAGES] }, { isUrgent: true })));
    const text = parts.map((part) => part.text).join('\n\n');
    if (!text.trim()) return { reason: 'scan' };
    return pool.call('find', { id, file, relative, read: { text } }, { isUrgent: true });
  }
  // The labels of a file are given out only after those of every file before it.
  let turn = Promise.resolve();
  async function check({ file, relative, found }, index) {
    const mine = turn.then(async () => {
      const { reason, path: parts, keys, thread } = await found;
      if (reason) { refused.push({ file, reason }); return null; }
      const labels = keys.map(([type, value]) => labelFor(type, value));
      for (const label of new Set(labels)) { const type = /^\[(.+) \d+\]$/.exec(label)[1]; (counts[type] ||= new Set()).add(label); }
      return { copy: copyFor(file, parts), labels, thread };
    });
    turn = mine.catch(() => {});
    const ready = await mine;
    if (!ready) return;
    const write = (thread) => pool.call('write', { id: index, copy: path.join(target, ready.copy), labels: ready.labels }, { thread });
    const { first } = await write(ready.thread).catch(async (error) => {
      if (error.reason !== 'again') throw error;
      const { thread } = await findIn({ id: index, file, relative });
      return write(thread);
    });
    documents[index] = { source: file, copy: ready.copy, found: first };
    onProgress(index + 1, files.length);
  }
  try {
    save();
    for (let from = 0; from < files.length; from += BATCH) {
      const batch = files.slice(from, from + BATCH).map((one, index) => ({ ...one, id: from + index }));
      // The largest first, so no long document is left running alone at the end.
      const bySize = batch.filter(({ file }) => canRead(file)).map((one) => ({ one, size: fs.statSync(one.file).size })).sort((a, b) => b.size - a.size);
      for (const { one } of bySize) one.found = findIn(one).catch((error) => ({ reason: error.reason || 'broken' }));
      await Promise.all(batch.map((one) => check({ found: { reason: 'type' }, ...one }, one.id)));
    }
  } finally { await pool.close(); }

  // Copies from an earlier run whose original is gone, or can no longer be checked, must not stay behind.
  const current = new Set(documents.filter(Boolean).map((document) => document.copy));
  for (const copy of before?.copies || []) if (![...current].some((name) => name.toLowerCase() === copy.toLowerCase())) fs.rmSync(path.join(target, copy), { force: true });
  const kept = documents.filter(Boolean);
  fs.writeFileSync(recordOf(target, data), JSON.stringify({ output: target, inputs: setOf(inputs), at: new Date().toISOString(), documents: kept, copies: [...current] }), { mode: 0o600 });
  return { output: target, copied: kept.length, refused, hidden: Object.fromEntries(Object.entries(counts).map(([type, labels]) => [type, labels.size])), ms: performance.now() - started };
}

// What each label of an earlier run stands for, read back from the originals. Nothing of it was stored.
async function whatWasHidden(output, { data } = {}) {
  const record = loadRecord(output, data);
  if (!record) throw new Error(`There is no record of a run for ${path.resolve(output)}.`);
  const known = new Map();
  const documents = [];
  const pool = await createPool();
  try {
    for (const { source, copy, found } of record.documents) {
      const labels = Object.keys(found);
      if (!labels.length) continue;
      if (labels.some((label) => !known.has(label))) {
        let text = null;
        try { text = tidy((await pool.call('read', { file: source })).text); } catch { /* moved or changed since */ }
        for (const label of labels) if (text !== null && !known.has(label)) known.set(label, text.slice(...found[label]).replace(/\s+/g, ' '));
      }
      documents.push({ source, copy, labels: labels.map((label) => ({ label, value: known.get(label) ?? '(the original has moved)' })) });
    }
  } finally { await pool.close(); }
  return documents;
}

module.exports = { redactFiles, whatWasHidden, listFiles, defaultOutput, dataFolder };
