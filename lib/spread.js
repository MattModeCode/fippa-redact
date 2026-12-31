'use strict';

// What one document gave away is hidden in all of them. A rule finds "Date of birth: March 3, 2004" by the words before
// it; this finds the same date in the other files, where nothing says what it is.
const { keyOf, TERM } = require('./redact.js');
const { ORDINARY } = require('./names.js');

const TOKEN = /[\p{L}\p{M}'’]+|\d+/gu;
const GAP = /^(?:[^\p{L}\d\n]{0,4}|[^\p{L}\d\n]{0,2}\n[ \t]{0,4})$/u;
const DIGIT_GAP = /^[ .()+-]{1,3}$/;
const MAX_DIGITS = 19;
const MAX_NAME = 6; // words in one name
const STREET = /^\d{1,6}\s+[^,\n]*?\b(?:Street|Avenue|Road|Drive|Crescent|Boulevard|Lane|Court|Way|Place|Terrace|Trail|Circle|St|Ave|Rd|Dr|Cres|Blvd|Ln|Crt|Ct|Pl)\b/i;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const tokensOf = (text) => [...text.matchAll(TOKEN)].map((match) => ({ key: keyOf(match[0]), start: match.index, end: match.index + match[0].length, isUpper: /^\p{Lu}/u.test(match[0]), isDigits: /^\d/.test(match[0]) }));
const digitsOf = (text) => text.replace(/\D/g, '');

// The day a birth date means, or null. When 03/04/2004 can be read two ways, both are given.
function daysOf(value) {
  const keys = tokensOf(value).map(({ key }) => key.replace(/^(\d+)(?:st|nd|rd|th)$/, '$1')).filter((key) => !/^(?:st|nd|rd|th|of)$/.test(key)).slice(0, 3);
  if (keys.length < 3) return [];
  const month = keys.findIndex((key) => key.length > 2 && MONTHS.some((name) => name.startsWith(key)));
  const numbers = keys.map(Number);
  const make = (y, m, d) => (y > 1900 && y < 2100 && m > 0 && m < 13 && d > 0 && d < 32 ? [[y, m, d]] : []);
  if (month >= 0) {
    const [a, b] = numbers.filter((_, index) => index !== month);
    const m = MONTHS.findIndex((name) => name.startsWith(keys[month])) + 1;
    return a > 31 ? make(a, m, b) : make(b, m, a);
  }
  const [a, b, c] = numbers;
  if (a > 31) return make(a, b, c);
  return a === b ? make(c, a, b) : [...make(c, a, b), ...make(c, b, a)];
}
// Every usual way to write that day, as lists of tokens.
function writtenAs([y, m, d]) {
  const both = (number) => [...new Set([String(number), String(number).padStart(2, '0')])];
  const names = [MONTHS[m - 1], MONTHS[m - 1].slice(0, 3), ...(m === 9 ? ['sept'] : [])];
  const out = [];
  for (const day of both(d)) {
    for (const name of names) out.push([name, day, String(y)], [day, name, String(y)], [String(y), name, day], ...['st', 'nd', 'rd', 'th'].map((end) => [name, day, end, String(y)]));
    for (const month of both(m)) out.push([String(y), month, day], [month, day, String(y)], [day, month, String(y)]);
  }
  return out;
}

// One form for all the ways to write the same value, so that it gets one label.
function canonical(type, value) {
  if (type === 'Phone') return digitsOf(value).replace(/^1(?=\d{10}$)/, '');
  if (type === 'Birth date') { const [day] = daysOf(value); if (day) return day.join('-'); }
  if (type === 'Student number') return digitsOf(value) || value;
  if (!['Person', 'Student'].includes(type)) return value;
  return keyOf(value).split(/[\s,_-]+/).sort().join(' ');
}

// entries: [type, value, label] of everything found in any document. Only what can be told apart from ordinary text by
// itself is looked for elsewhere: not a grade, a gender, or a number of a few digits.
function buildKnown(entries, lexicon) {
  const byFirst = new Map();
  const byDigits = new Map();
  const parts = new Set(); // single first and last names, which may be somebody else elsewhere
  // By the first two words, because thousands of people can share a first name.
  const add = (keys, label, needsCapitals = false) => { const at = keys.slice(0, 2).join(' '); if (!byFirst.has(at)) byFirst.set(at, []); byFirst.get(at).push({ keys, label, needsCapitals }); };
  const isWord = (key) => (lexicon.flagsOf(key) & ORDINARY) > 0;
  for (const [type, value, label] of entries) {
    const keys = tokensOf(value).map(({ key }) => key);
    if (!keys.length) continue;
    if (type === 'Person' || type === 'Student') {
      const own = keys.filter((key) => key.length > 1 && /\D/.test(key));
      if (own.length > 1) { if (own.length <= MAX_NAME) add(own, label, true); if (own.length <= MAX_NAME) add([own.at(-1), ...own.slice(0, -1)], label, true); } else if (own.length && own[0].length > 3 && !isWord(own[0])) add(own, label, true);
    } else if (type === 'Birth date') for (const day of daysOf(value)) for (const form of writtenAs(day)) add(form, label);
    else if (type === 'Address') { const street = STREET.exec(value)?.[0]; if (street) add(tokensOf(street).map(({ key }) => key), label); if (keys.length > 3) add(keys, label); }
    else if (type === 'MacID' || type === 'Password') { if (value.length > 4 && (/\p{L}/u.test(value) && /\d/.test(value) ? value.length > 5 || type === 'MacID' : keys.length === 1 && !lexicon.flagsOf(keys[0]))) add(keys, label); }
    else if (['Student number', 'ID number', 'Phone'].includes(type)) {
      if (/\p{L}/u.test(value)) { if (value.length > 5) add(keys, label); } else { const digits = type === 'Phone' ? canonical(type, value) : digitsOf(value); if (digits.length > 5) byDigits.set(digits, label); }
    }
  }
  for (const [type, value] of entries) if (type === 'Person' || type === 'Student') { const own = tokensOf(value).map(({ key }) => key); if (own.length > 1 && own.length <= MAX_NAME) for (const key of own) if (key.length > 2 && !isWord(key)) parts.add(key); }
  for (const list of byFirst.values()) list.sort((a, b) => b.keys.length - a.keys.length);
  return { byFirst, byDigits, parts };
}

// Single names of people found in any document, where they stand alone and were not hidden.
const loneNames = (source, { parts }) => (parts.size ? tokensOf(source).filter(({ key, isUpper, end }) => isUpper && parts.has(key) && !TERM.test(source.slice(end, end + 60))).map(({ start, end }) => [start, end]) : []);

// Where those values stand in a text, leaving out the spans it already has.
function spread(source, spans, { byFirst, byDigits }) {
  const found = [];
  if (!byFirst.size && !byDigits.size) return found;
  const tokens = tokensOf(source);
  let span = 0;
  const isTaken = (start, end) => { while (span < spans.length && spans[span].end <= start) span += 1; return span < spans.length && spans[span].start < end; };
  const gap = (j) => source.slice(tokens[j - 1].end, tokens[j].start);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    let last = -1;
    let label = '';
    if (token.isDigits && byDigits.size && !/\d[.,]$/.test(source.slice(Math.max(0, token.start - 2), token.start))) {
      let digits = '';
      for (let j = i; j < tokens.length && tokens[j].isDigits && (j === i || DIGIT_GAP.test(gap(j))); j += 1) {
        digits += tokens[j].key;
        if (digits.length > MAX_DIGITS) break;
        if (byDigits.has(digits)) { last = j; label = byDigits.get(digits); }
      }
    }
    if (last < 0) for (const one of [...(byFirst.get(`${token.key} ${tokens[i + 1]?.key}`) || []), ...(byFirst.get(token.key) || [])]) {
      let j = 0;
      while (j < one.keys.length && tokens[i + j]?.key === one.keys[j] && (!one.needsCapitals || tokens[i + j].isUpper) && (!j || GAP.test(gap(i + j)))) j += 1;
      if (j < one.keys.length || (j === 1 && one.needsCapitals && TERM.test(source.slice(token.end, token.end + 60)))) continue;
      last = i + j - 1;
      label = one.label;
      break;
    }
    if (last < 0) continue;
    if (!isTaken(token.start, tokens[last].end)) found.push({ start: token.start, end: tokens[last].end, label });
    i = last;
  }
  return found;
}

module.exports = { buildKnown, spread, loneNames, canonical };
