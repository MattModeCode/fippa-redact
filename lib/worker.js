'use strict';

// One of several threads that read and check documents. It never prints or keeps what it finds: the text stays here,
// and only labels come back from the main thread.
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { readDocument, isCode } = require('./read.js');
const { find, replace, tidy, buildPeople } = require('./redact.js');
const { loadNames } = require('./names.js');

const { pdfModule, names, rows, keepWords, categories } = workerData;
const lexicon = names && loadNames(names);
const options = lexicon && { people: buildPeople(rows || []), lexicon, guess: 'all', allMail: true, isStudentWork: true, keepWords: new Set(keepWords), categories };
const waiting = new Map();
const keysOf = (spans) => spans.map(({ type, value }) => [type, value]);
const relabel = (spans, labels) => { let next = 0; return () => labels[next++]; };

const tasks = {
  read: ({ file, ...options }) => readDocument(file, { ...options, pdfModule }),
  // Reads and checks a document, and asks for a label for each thing it found. Every part of its path is checked too.
  // A long PDF answers { pages } first, and comes back with its text once the threads have read it together.
  async find({ id, file, relative, splitAt, read }) {
    let document = read;
    let reason = '';
    try { document ||= await readDocument(file, { pdfModule, splitAt }); } catch (error) { reason = error.reason || 'broken'; }
    if (document?.pages) return { pages: document.pages };
    const parts = relative.split(path.sep).map((part) => { const text = tidy(part); return { text, spans: find(text, options) }; });
    let text = '';
    let spans = [];
    if (!reason) {
      text = tidy(document.text);
      spans = find(text, { ...options, isCode: isCode(file) });
      waiting.set(id, { text, spans });
    }
    return { reason, path: parts.map((part) => ({ text: part.text, spans: part.spans.map(({ start, end, type, value }) => ({ start, end, type, value })) })), keys: keysOf(spans) };
  },
  write({ id, copy, labels }) {
    const { text, spans } = waiting.get(id);
    waiting.delete(id);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    fs.writeFileSync(copy, replace(text, spans, relabel(spans, labels)).text);
    // Where each label stood first, so the person can look it up in the original later. The value itself is not kept.
    const first = {};
    spans.forEach(({ start, end }, index) => { first[labels[index]] ||= [start, end]; });
    return { first };
  },
};

parentPort.on('message', async ({ call, task, ...input }) => {
  try { parentPort.postMessage({ call, value: await tasks[task](input) }); } catch (error) { parentPort.postMessage({ call, error: error.message, reason: error.reason || '' }); }
});
