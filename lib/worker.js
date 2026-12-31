'use strict';

// One of several threads that read and check documents. It never prints or keeps what it finds: the text stays here,
// and only labels come back from the main thread.
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { readDocument, isCode } = require('./read.js');
const { find, replace, tidy, buildPeople, withBreaks, professorsIn } = require('./redact.js');
const { loadNames } = require('./names.js');
const { rebuild } = require('./office.js');
const { redrawPdf } = require('./pdf.js');
const { buildKnown, spread, loneNames } = require('./spread.js');

const { pdfModule, names, rows, keepWords, categories } = workerData;
const lexicon = names && loadNames(names);
const options = lexicon && { people: buildPeople(rows || []), lexicon, guess: 'all', allMail: true, isStudentWork: true, keepWords: new Set(keepWords), categories };
const MAX_WAITING = 32 * 1024 * 1024; // how many letters of checked text a thread holds on to until all files are checked
const waiting = new Map();
let held = 0;
function hold(id, document) {
  release(id);
  waiting.set(id, document);
  held += document.text.length;
  // One that is let go is read again when its turn comes.
  for (const old of waiting.keys()) { if (held <= MAX_WAITING || old === id) break; release(old); }
}
function release(id) { const document = waiting.get(id); if (document) { held -= document.text.length; waiting.delete(id); } return document; }
let known = null; // what was found in any document of this run
const keysOf = (spans) => spans.map(({ type, value }) => [type, value]);

// Whether a copy has no letter that the checked text does not have. Hyphens at the end of a line are read in two ways.
function isWithin(copy, checked) {
  const left = new Map();
  for (const letter of tidy(checked).replace(/[\s\p{Pd}\u0002\ufffe]+/gu, '')) left.set(letter, (left.get(letter) || 0) + 1);
  for (const letter of tidy(copy).replace(/[\s\p{Pd}\u0002\ufffe]+/gu, '')) { const count = left.get(letter); if (!count) return false; left.set(letter, count - 1); }
  return true;
}

const tasks = {
  read: ({ file, ...options }) => readDocument(file, { ...options, pdfModule }),
  // Reads and checks a document, and asks for a label for each thing it found. Every part of its path is checked too.
  // A long PDF answers { pages } first, and comes back with its text once the threads have read it together.
  async find({ id, file, relative, splitAt, read, isMarkdown }) {
    let document = read;
    let reason = '';
    try { document ||= await readDocument(file, { pdfModule, splitAt, isMarkdown }); } catch (error) { reason = error.reason || 'broken'; }
    if (document?.pages) return { pages: document.pages };
    const parts = relative.split(path.sep).map((part) => { const text = tidy(part); return { text, spans: find(text, options) }; });
    let text = '';
    let spans = [];
    const unsure = [];
    if (!reason) {
      text = tidy(document.text);
      spans = find(text, { ...options, isCode: isCode(file), onUnsure: (start, end) => unsure.push([start, end]) });
      hold(id, { text, spans, unsure, isCode: isCode(file), unread: document.unread || 0 });
    }
    return { reason, unread: document?.unread || 0, path: parts.map((part) => ({ text: part.text, spans: part.spans.map(({ start, end, type, value }) => ({ start, end, type, value })) })), keys: keysOf(spans), staff: categories.has('staff') ? [] : professorsIn(text, options.people) };
  },
  // isSameType: build a copy like the original, and read it again to see that it is clean.
  // labels: one for each thing `find` gave, or null for what stays. known: what was found in all documents.
  async write({ id, copy, labels, known: bytes, file, isSameType }) {
    const document = release(id);
    if (!document) throw Object.assign(new Error('its text was let go'), { reason: 'again' });
    const { text } = document;
    const own = document.spans.map(({ start, end }, index) => ({ start, end, label: labels[index] }));
    const source = document.isCode ? withBreaks(text) : text;
    const spans = [...own, ...spread(source, own, known ||= buildKnown(JSON.parse(Buffer.from(bytes).toString()), lexicon))].filter(({ label }) => label).sort((a, b) => a.start - b.start);
    fs.mkdirSync(path.dirname(copy), { recursive: true });
    let pictures = 0;
    if (isSameType) {
      const isPdf = /\.pdf$/i.test(file);
      const isKnown = (words) => spread(tidy(words), [], known).some(({ label }) => label);
      try {
        if (isPdf) { const drawn = await redrawPdf(file, text, spans, pdfModule); pictures = drawn.pictures; fs.writeFileSync(copy, drawn.bytes); } else fs.writeFileSync(copy, rebuild(file, text, spans, (words, isAttribute) => isKnown(words) || (!isAttribute && find(tidy(words), options).length > 0)));
        const again = await readDocument(copy, { isThorough: true, pdfModule }).catch((error) => { if (error.reason !== 'scan') throw error; return { text: '', about: '', unread: 0 }; });
        let next = 0;
        if (isPdf && (again.about || !isWithin(again.text, replace(text, spans, () => spans[next++].label).text))) throw new Error('not clean');
        if (again.unread > (isPdf ? document.unread : 0) || isKnown(again.text) || isKnown(again.about)) throw new Error('not clean');
      } catch (error) { fs.rmSync(copy, { force: true }); throw error.code && !error.reason ? error : Object.assign(new Error('unsafe'), { reason: 'unsafe' }); }
    } else {
      let next = 0;
      fs.writeFileSync(copy, replace(text, spans, () => spans[next++].label).text);
    }
    // Where each label stood first, so the person can look it up in the original later. The value itself is not kept.
    const first = {};
    for (const { start, end, label } of spans) first[label] ||= [start, end];
    // Words that stayed and may be a name, each once per document.
    const unsure = new Map();
    let at = 0;
    for (const [start, end] of [...document.unsure, ...loneNames(source, known)].sort((a, b) => a[0] - b[0])) {
      while (at < spans.length && spans[at].end <= start) at += 1;
      if (!(at < spans.length && spans[at].start < end) && !unsure.has(text.slice(start, end))) unsure.set(text.slice(start, end), [start, end]);
    }
    return { first, pictures, unsure: [...unsure.values()] };
  },
};

parentPort.on('message', async ({ call, task, ...input }) => {
  try { parentPort.postMessage({ call, value: await tasks[task](input) }); } catch (error) { parentPort.postMessage({ call, error: error.message, reason: error.reason || '' }); }
});
