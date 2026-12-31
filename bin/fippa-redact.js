#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { version } = require('../package.json');
const { redactFiles, whatWasHidden, whatIsUnsure, defaultOutput } = require('../lib/run.js');
const { createPool } = require('../lib/pool.js');
const { peopleIn } = require('../lib/people.js');
const { categoriesFor, TIERS } = require('../lib/redact.js');

const HELP = `Hides names, student numbers and other personal details in documents, on this computer only.

  fippa-redact <files or folders>     write redacted copies, ready to share with an AI assistant
  fippa-redact show <folder>          list what was hidden in the copies in that folder
  fippa-redact review <folder>        list words that stayed although they may be a name

Options
  -o, --output <folder>   where the copies go (default: beside the original, as "<folder> (redacted)")
  -f, --format <type>     markdown (default), which keeps headings, lists and tables,
                          text, or same: PDF, Word, PowerPoint and Excel files keep their type
  -n, --names <file>      people to look for: a class list as CSV or Excel, or a text file with one name per line
  -k, --keep <file>       words that are never a name here, one per line
  -t, --tier <1, 2 or 3>  how much to hide (default: 2, which includes tier 1)
      --hide <list>       also hide these, separated by commas
      --leave <list>      do not hide these
      --version, --help

What can be hidden
  tier 1   ${TIERS[1].join(', ')}
  tier 2   ${TIERS[2].join(', ')}
  tier 3   ${TIERS[3].join(', ')}
  staff    names and work email addresses of professors and other staff, in no tier

The originals are never changed. A file that cannot be checked, such as a picture, a scan or a video, is not copied.`;

const count = (number, one, many = `${one}s`) => `${number.toLocaleString('en-CA')} ${number === 1 ? one : many}`;
const KINDS = { Student: 'person', Person: 'person', 'Student number': 'student number', Username: 'username', Email: 'email address', Phone: 'phone number', 'ID number': 'ID number', 'Birth date': 'birth date', Address: 'address', Password: 'password', 'Private detail': 'other private detail', 'Profile link': 'profile link', Grade: 'grade', Group: 'group' };
const plural = (word) => (word === 'person' ? 'people' : /s$/.test(word) ? `${word}es` : `${word}s`);
const WHY = { type: 'type not read', scan: 'no text, probably a scan', locked: 'needs a password', large: 'too large', broken: 'damaged, or not what the name says', closed: 'no permission to open it', gone: 'moved or deleted during the run' };

function summary({ output, copied, partial, unsure, converted, withoutPictures, refused, hidden, ms }) {
  const total = {};
  for (const [type, number] of Object.entries(hidden)) total[KINDS[type]] = (total[KINDS[type]] || 0) + number;
  const lines = [`Checked ${count(copied, 'document')} in ${ms < 950 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`}.`];
  lines.push(Object.keys(total).length ? `Hidden: ${Object.entries(total).sort((a, b) => b[1] - a[1]).map(([kind, number]) => count(number, kind, plural(kind))).join(', ')}.` : 'Nothing personal was found.');
  if (copied) lines.push(`Copies to share: ${output}`);
  if (converted.length) {
    const types = new Map();
    for (const file of converted) { const type = path.extname(file).toLowerCase(); types.set(type, (types.get(type) || 0) + 1); }
    lines.push(`Copied as Markdown, because they cannot be given back safely in their own type: ${[...types].map(([type, number]) => `${number} ${type}`).join(', ')}`);
  }
  if (partial.length) lines.push(`Copied without the parts that could not be read, such as scanned pages and attached files: ${count(partial.length, 'document')}`);
  if (withoutPictures.length) lines.push(`Copied without pictures and drawings, because nobody can check what they show: ${count(withoutPictures.length, 'PDF')}`);
  if (refused.length) {
    const reasons = new Map();
    for (const { file, reason } of refused) { const key = `${path.extname(file).toLowerCase() || 'no extension'}, ${WHY[reason] || WHY.broken}`; reasons.set(key, (reasons.get(key) || 0) + 1); }
    lines.push(`Not copied, because they could not be checked: ${count(refused.length, 'file')}`, ...[...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, number]) => `  ${number} ${key}`));
  }
  if (unsure) lines.push(`Not sure about ${count(unsure, 'word')}, which stayed: fippa-redact review "${path.relative('.', output) || output}"`);
  if (copied) lines.push(`To see what was hidden: fippa-redact show "${path.relative('.', output) || output}"`);
  return lines.join('\n');
}

async function textOf(file) {
  const pool = await createPool({ size: 1 });
  try { return (await pool.call('read', { file })).text; } finally { await pool.close(); }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { output: { type: 'string', short: 'o' }, format: { type: 'string', short: 'f' }, names: { type: 'string', short: 'n' }, keep: { type: 'string', short: 'k' }, tier: { type: 'string', short: 't' }, hide: { type: 'string' }, leave: { type: 'string' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
  });
  if (values.version) return version;
  if (values.help || !positionals.length) return HELP;
  const [command, folder = '.'] = positionals;
  if (['show', 'review'].includes(command) && positionals.length <= 2 && !fs.existsSync(command)) {
    // An assistant that runs commands reads their output, so the hidden details go to a person's screen only.
    if (!process.stdout.isTTY || !process.stdin.isTTY) throw new Error(`${command} prints personal details, so it only runs in a terminal window that you opened yourself.`);
    if (command === 'review') return (await whatIsUnsure(folder)).map(({ word, around, sources }) => `${word}  (${count(sources.length, 'file')}, first in ${sources[0]})\n  ... ${around} ...`).join('\n\n') || 'Nothing to look at.';
    const documents = await whatWasHidden(folder);
    return documents.map(({ source, labels }) => `${source}\n${labels.map(({ label, value }) => `  ${label.padEnd(22)} ${value}`).join('\n')}`).join('\n\n') || 'Nothing was hidden.';
  }
  const listed = (text = '') => text.split(',').map((one) => one.trim().toLowerCase()).filter(Boolean);
  const categories = categoriesFor({ tier: values.tier ?? 2, hide: listed(values.hide), leave: listed(values.leave) });
  const missing = positionals.find((input) => !fs.existsSync(input));
  if (missing) throw new Error(`There is no file or folder called ${missing}.`);
  for (const option of ['names', 'keep']) if (values[option] && !fs.existsSync(values[option])) throw new Error(`The file given with --${option} does not exist.`);
  const rows = values.names ? peopleIn(await textOf(values.names)) : [];
  if (values.names && !rows.length) throw new Error(`No names were found in ${values.names}. Use one name per line, or a CSV file with a heading such as "Last Name,First Name,Email".`);
  const keepWords = values.keep ? (fs.readFileSync(values.keep, 'utf8').match(/[\p{L}\p{M}'’]+/gu) || []) : [];
  let shown = 0;
  const onProgress = process.stderr.isTTY ? (done, total) => { if (total > 500 && Date.now() - shown > 100) { shown = Date.now(); process.stderr.write(`\r${done} of ${total}`); } } : undefined;
  const result = await redactFiles({ inputs: positionals, output: values.output || defaultOutput(positionals), rows, keepWords, categories, format: values.format ?? 'markdown', onProgress });
  if (shown) process.stderr.write('\r\x1b[K');
  return summary(result);
}

main().then((text) => console.log(text), (error) => {
  // The system's own messages end with a path, which can hold a name.
  const message = /^E[A-Z]+: /.test(error.message) ? `A file or folder could not be used (${error.message.replace(/, \w+(?: '[\s\S]*)?$/, '')}).` : error.message;
  console.error(error.code?.startsWith('ERR_PARSE_ARGS') ? `${message}\n\n${HELP}` : message);
  process.exitCode = 1; });
