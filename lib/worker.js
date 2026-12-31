'use strict';

// One of several threads that read and check documents. It never prints or keeps what it finds: the text stays here,
// and only labels come back from the main thread.
const fs = require('node:fs');
const path = require('node:path');
const { parentPort, workerData } = require('node:worker_threads');
const { readDocument, isCode } = require('./read.js');
const { find, replace, tidy, buildPeople, withBreaks, professorsIn, keyOf } = require('./redact.js');
const { isStructured, checkStructured } = require('./structured.js');
const { hash } = require('./publication.js');
const { inertMarkdown } = require('./markdown.js');
const { loadNames, FIRST, LAST, ORDINARY } = require('./names.js');
const { rebuild } = require('./office.js');
const { redrawPdf } = require('./pdf.js');
const { buildKnown, spread, loneNames } = require('./spread.js');

const { pdfModule, names, rows, keepWords, categories } = workerData;
const lexicon = names && loadNames(names);
const options = lexicon && { people: buildPeople(rows || []), lexicon, guess: 'all', allMail: true, isStudentWork: true, keepWords: new Set(keepWords), categories };
const MAX_WAITING = 32 * 1024 * 1024; // estimated bytes retained per worker between passes
const waiting = new Map();
let held = 0;
function hold(id, document) {
  release(id);
  waiting.set(id, document);
  document.cost = 2 * document.text.length + 128 * (document.spans.length + document.unsure.length) + (document.structured?.cost || 0);
  held += document.cost;
  // One that is let go is read again when its turn comes.
  for (const old of waiting.keys()) { if (held <= MAX_WAITING || old === id) break; release(old); }
}
function release(id) { const document = waiting.get(id); if (document) { held -= document.cost; waiting.delete(id); } return document; }
let known = null; // what was found in any document of this run
const keysOf = (spans) => spans.map(({ type, value, explicitName }) => [type, value, explicitName]);

// Whether a copy has no letter that the checked text does not have. Hyphens at the end of a line are read in two ways.
function isWithin(copy, checked) {
  const left = new Map();
  for (const letter of tidy(checked).replace(/[\s\p{Pd}\u0002\ufffe]+/gu, '')) left.set(letter, (left.get(letter) || 0) + 1);
  for (const letter of tidy(copy).replace(/[\s\p{Pd}\u0002\ufffe]+/gu, '')) { const count = left.get(letter); if (!count) return false; left.set(letter, count - 1); }
  return true;
}

// Keep the real extension separate from the stem. Initials and standalone
// name fragments are unsafe in a path, where there is no surrounding prose.
function pathParts(relative) {
  const names = relative.split(path.sep);
  names[names.length - 1] = path.parse(names.at(-1)).name;
  return names.map((name) => {
    const text = tidy(name);
    const spans = find(text, options).map(({ start, end, type, value }) => ({ start, end, type, value }));
    if (categories.has('names')) {
      const words = [...text.matchAll(/[\p{L}\p{M}'’]+/gu)];
      const possible = words.some(([word]) => {
        const key = keyOf(word);
        const flags = lexicon.flagsOf(key);
        return !options.keepWords.has(key) && word.length > 2 && (flags & (FIRST | LAST)) && !(flags & ORDINARY);
      });
      if (possible && words.length <= 3 && !spans.some(({ start, end }) => start === 0 && end === text.length)) {
        return { text, spans: [{ start: 0, end: text.length, type: 'Person', value: text }] };
      }
    }
    return { text, spans };
  });
}

const tasks = {
  read: ({ file, ...options }) => readDocument(file, { ...options, pdfModule }),
  async find({ id, file, relative, isMarkdown }) {
    const document = await readDocument(file, { pdfModule, isMarkdown });
    const parts = pathParts(relative);
    const unsure = [];
    const settings = { ...options, isCode: isCode(file), onUnsure: (start, end) => unsure.push([start, end]) };
    const structured = isStructured(file) ? checkStructured(file, document.text, settings) : null;
    const text = structured?.text ?? tidy(document.text);
    const spans = structured?.spans ?? find(text, settings);
    const unread = document.unread + (structured?.unread || 0);
    const existing = [...new Set([text, ...parts.map((p) => p.text)].flatMap((s) => s.match(/\[[A-Za-z ]+ \d+\]/g) || []))];
    hold(id, { text, spans, unsure, isCode: settings.isCode, unread, structured });
    return { unread, existing, fingerprint: hash(text), path: parts, keys: keysOf(spans), staff: categories.has('staff') ? [] : professorsIn(text, options.people) };
  },
  // isSameType: build a copy like the original, and read it again to see that it is clean.
  // labels: one for each thing `find` gave, or null for what stays. known: what was found in all documents.
  async write({ id, copy, labels, known: bytes, file, isSameType }) {
    const document = release(id);
    if (!document) throw Object.assign(new Error('its text was let go'), { reason: 'again' });
    const { text } = document;
    const own = document.spans.map(({ start, end }, index) => ({ start, end, label: labels[index] }));
    const source = document.isCode && !document.structured ? withBreaks(text) : text;
    known ||= buildKnown(JSON.parse(Buffer.from(bytes).toString()), lexicon);
    const extra = [];
    const rendered = document.structured?.render(labels, known, extra);
    const spans = own.concat(document.structured ? extra : spread(source, own, known)).filter(({ label }) => label).sort((a, b) => a.start - b.start);
    fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
    let saved = false;
    const save = (body) => {
      fs.writeFileSync(copy, body, { mode: 0o600, flag: 'wx' });
      saved = true;
    };
    let pictures = 0;
    if (isSameType) {
      const isPdf = /\.pdf$/i.test(file);
      const isKnown = (words) => spread(tidy(words), [], known).some(({ label }) => label);
      try {
        if (isPdf) { const drawn = await redrawPdf(file, text, spans, pdfModule); pictures = drawn.pictures; save(drawn.bytes); }
        else save(rebuild(file, text, spans, (words) => isKnown(words) || find(tidy(words), options).length > 0));
        const again = await readDocument(copy, { isThorough: true, pdfModule }).catch((error) => { if (error.reason !== 'scan') throw error; return { text: '', about: '', unread: 0 }; });
        let next = 0;
        if (isPdf && (again.about || !isWithin(again.text, replace(text, spans, () => spans[next++].label).text))) throw new Error('not clean');
        if (again.unread > (isPdf ? document.unread : 0) || isKnown(again.text) || isKnown(again.about)) throw new Error('not clean');
      } catch (error) {
        if (saved) fs.unlinkSync(copy);
        if (error.reason === 'broken' || (error.code && !error.reason)) throw error;
        throw Object.assign(new Error('unsafe'), { reason: 'unsafe' });
      }
    } else {
      let next = 0;
      const body = rendered ?? replace(text, spans, () => spans[next++].label).text;
      save(/\.(?:md|markdown)$/i.test(copy) ? inertMarkdown(body) : body);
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
    return { first, pictures, positions: unsure.size ? spans.map(({ start, end }) => [start, end]) : [], unsure: [...unsure.values()] };
  },
};

parentPort.on('message', async ({ call, task, ...input }) => {
  try { parentPort.postMessage({ call, value: await tasks[task](input) }); } catch (error) {
    const reason = error.reason || (task === 'write' ? 'write' : error.code === 'EACCES' ? 'closed' : error.code === 'ENOENT' ? 'gone' : 'broken');
    parentPort.postMessage({ call, error: 'Document processing failed.', reason });
  }
});
