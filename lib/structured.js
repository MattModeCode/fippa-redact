'use strict';

const { find, tidy, fieldInfo } = require('./redact.js');
const { spread } = require('./spread.js');
const { inertMarkdown } = require('./markdown.js');

const isStructured = (file) => /\.(?:jsonl?|ipynb)$/i.test(file);
const broken = () => { throw Object.assign(new Error('Invalid structured document.'), { reason: 'broken' }); };
const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// A notebook source is one stream even when stored in several strings. Do not
// retain executable outputs, embedded data, user metadata or original cell IDs.
function notebook(book) {
  if (!object(book) || book.nbformat !== 4 || !Number.isSafeInteger(book.nbformat_minor) || book.nbformat_minor < 0 ||
      !Array.isArray(book.cells) || !object(book.metadata)) broken();
  let unread = Number(Object.keys(book.metadata).length > 0);
  const cells = book.cells.map((cell, i) => {
    if (!object(cell) || !['code', 'markdown', 'raw'].includes(cell.cell_type) || !object(cell.metadata)) broken();
    let source = cell.source;
    if (Array.isArray(source) && source.every((line) => typeof line === 'string')) source = source.join('');
    if (typeof source !== 'string') broken();
    const copy = { cell_type: cell.cell_type, source: [cell.cell_type === 'markdown' ? inertMarkdown(source) : source], metadata: {} };
    if (book.nbformat_minor >= 5) copy.id = 'cell-' + (i + 1);
    if (cell.cell_type === 'code') {
      if (!Array.isArray(cell.outputs) || !(cell.execution_count === null || Number.isSafeInteger(cell.execution_count))) broken();
      copy.outputs = [];
      copy.execution_count = null;
    }
    if (cell.attachments || cell.outputs?.length || Object.keys(cell.metadata).length) unread++;
    return copy;
  });
  return { source: JSON.stringify({ nbformat: 4, nbformat_minor: book.nbformat_minor, metadata: {}, cells }, null, 1), unread };
}

function parse(file, raw) {
  try {
    if (/\.ipynb$/i.test(file)) return notebook(JSON.parse(raw));
    if (/\.jsonl$/i.test(file)) {
      for (const line of raw.split('\n')) if (line.trim()) JSON.parse(line);
    } else JSON.parse(raw);
    return { source: raw, unread: 0 };
  } catch { broken(); }
}

// Parse first. Keep original syntax outside values so even numbers that exceed
// Number.MAX_SAFE_INTEGER survive unmodified. All offsets refer to decoded text.
function checkStructured(file, raw, options) {
  const { source, unread } = parse(file, raw);
  const parts = [];
  const spans = [];
  const strings = [];
  let offset = 0;
  let field;
  const containers = [];
  const colon = /\s*:/y;
  const book = /\.ipynb$/i.test(file);
  for (const match of source.matchAll(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?|true|false|null|[{}[\],:]/g)) {
    const token = match[0];
    if (token === ':') continue;
    if (token === '{' || token === '[') {
      containers.push(token === '{' ? { keys: new Set() } : { field });
      field = containers.at(-1).field;
      continue;
    }
    if (token === '}' || token === ']' || token === ',') {
      if (token !== ',') containers.pop();
      field = containers.at(-1)?.field;
      continue;
    }
    const quoted = token.startsWith('"');
    const end = match.index + token.length;
    colon.lastIndex = end;
    const key = quoted && colon.test(source);
    const value = quoted ? JSON.parse(token) : token;
    const text = tidy(value);
    const info = field;
    field = key ? (book ? value : fieldInfo(value)) : undefined;
    if (book && (key || info !== 'source' || !quoted)) continue;
    // Normalization also strips long encoded payloads, even if no label is needed.
    const stripped = quoted && text !== value && text.includes('[encoded data left out]');
    const part = { start: match.index, end, text, offset, stripped, keys: key && containers.at(-1).keys, index: spans.length };
    if (options) {
      const onUnsure = (a, b) => options.onUnsure?.(offset + a, offset + b);
      const own = !book && info && options.categories.has(info.category) && text && token !== 'null'
        ? [{ start: 0, end: text.length, type: info.type, value: text, explicitName: info.type === 'Person' }]
        : find(text, { ...options, isCode: false, onUnsure });
      for (const span of own) spans.push({ ...span, start: offset + span.start, end: offset + span.end });
      part.own = own;
    }
    strings.push(text);
    parts.push(part);
    offset += text.length + 1;
    if (parts.length > 250000) throw Object.assign(new Error('Too many JSON values.'), { reason: 'large' });
  }
  function render(labels, known, extras) {
    let out = '';
    let at = 0;
    for (const part of parts) {
      const own = part.own.map(({ start, end }, i) => ({ start, end, label: labels[part.index + i] }));
      const additional = spread(part.text, own, known);
      for (const span of additional) extras.push({ ...span, start: span.start + part.offset, end: span.end + part.offset });
      const matches = own.concat(additional).filter((m) => m.label).sort((a, b) => a.start - b.start);
      // Two distinct keys can acquire the same label. Never silently lose a field.
      const changed = matches.length || part.stripped;
      if (!changed && !part.keys) continue;
      let pos = 0;
      let fresh = '';
      for (const span of matches) {
        fresh += part.text.slice(pos, span.start) + span.label;
        pos = span.end;
      }
      const value = changed ? fresh + part.text.slice(pos) : JSON.parse(source.slice(part.start, part.end));
      if (part.keys) {
        if (part.keys.has(value)) broken();
        part.keys.add(value);
      }
      if (!changed) continue;
      out += source.slice(at, part.start) + JSON.stringify(value);
      at = part.end;
    }
    out += source.slice(at);
    parse(file, out);
    return out;
  }
  return { text: strings.join('\n'), spans, unread, render, cost: 2 * source.length + parts.length * 192 };
}

const structuredText = (file, raw) => checkStructured(file, raw).text;
module.exports = { isStructured, structuredText, checkStructured };
