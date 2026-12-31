#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { fail } = require('../lib/publication.js');
const { version } = require('../package.json');
const { redactFiles, whatWasHidden, whatIsUnsure, defaultOutput } = require('../lib/run.js');
const { createPool } = require('../lib/pool.js');
const { peopleIn } = require('../lib/people.js');
const { categoriesFor, TIERS } = require('../lib/redact.js');

const HELP = `Hides names, student numbers and other personal details in documents, on this computer only.

  fippa-redact <files or folders>     write redacted copies, for local review
  fippa-redact show <folder>          list what was hidden in the copies in that folder
  fippa-redact review <folder>        list words that stayed although they may be a name

Options
  -o, --output <folder>   where the copies go (default: beside the original, in Redacted or Redacted N)
  -f, --format <type>     markdown (default), which keeps headings, lists and tables,
                          text, or same: PDF, Word, PowerPoint and Excel files keep their type
  -n, --names <file>      people to look for: a class list as CSV or Excel, or a text file with one name per line
  -k, --keep <file>       words that are never a name here, one per line
  -t, --tier <1, 2 or 3>  how much to hide (default: 2, which includes tier 1)
      --hide <list>       also hide these, separated by commas
      --leave <list>      do not hide these
      --strict              exit nonzero for refused or partial documents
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

function summary(destination, { copied, partial, unsure, converted, withoutPictures, refused, hidden, ms }) {
  const total = {};
  for (const [type, number] of Object.entries(hidden)) total[KINDS[type]] = (total[KINDS[type]] || 0) + number;
  const lines = [`Checked ${count(copied, 'document')} in ${ms < 950 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`}.`];
  lines.push(Object.keys(total).length ? `Hidden: ${Object.entries(total).sort((a, b) => b[1] - a[1]).map(([kind, number]) => count(number, kind, plural(kind))).join(', ')}.` : 'Nothing personal was found.');
  if (copied) lines.push('Review the copies in ' + destination + '.');
  if (converted.length) lines.push('Converted to Markdown for safety — ' + count(converted.length, 'document') + '.');
  if (partial.length) lines.push(`Copied without the parts that could not be read, such as scanned pages and attached files: ${count(partial.length, 'document')}`);
  if (withoutPictures.length) lines.push(`Copied without pictures and drawings, because nobody can check what they show: ${count(withoutPictures.length, 'PDF')}`);
  if (refused.length) {
    const reasons = new Map();
    for (const { reason } of refused) { const key = WHY[reason] || WHY.broken; reasons.set(key, (reasons.get(key) || 0) + 1); }
    lines.push(`Not copied, because they could not be checked: ${count(refused.length, 'file')}`, ...[...reasons].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([key, number]) => `  ${number} ${key}`));
  }
  if (unsure) lines.push(`Not sure about ${count(unsure, 'word')}, which stayed: fippa-redact review <folder>`);
  if (copied) lines.push(`To see what was hidden: fippa-redact show <folder>`);
  return lines.join('\n');
}

async function textOf(file) {
  const pool = await createPool({ size: 1 });
  try { return (await pool.call('read', { file })).text; } finally { await pool.close(); }
}

async function main() {
  const { values, positionals, tokens } = parseArgs({
    tokens: true,
    allowPositionals: true,
    options: { output: { type: 'string', short: 'o' }, format: { type: 'string', short: 'f' }, names: { type: 'string', short: 'n' }, keep: { type: 'string', short: 'k' }, tier: { type: 'string', short: 't' }, hide: { type: 'string', multiple: true }, leave: { type: 'string', multiple: true }, strict: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' } },
  });
  const seen = new Set();
  for (const token of tokens) if (token.kind === 'option') {
    if (token.value?.trim() === '') fail('Option values must not be empty.');
    if (seen.has(token.name) && !['hide', 'leave'].includes(token.name)) fail('Supply each single-value option only once.');
    seen.add(token.name);
  }
  if (values.version) return version;
  if (values.help || !positionals.length) return HELP;
  const [command, folder = '.'] = positionals;
  if (['show', 'review'].includes(command)) {
    if (positionals.length > 2 || seen.size) fail('Use show or review with a single output folder.');
    // An assistant that runs commands reads their output, so the hidden details go to a person's screen only.
    if (!process.stdout.isTTY || !process.stdin.isTTY) fail(`${command} prints personal details, so it only runs in a terminal window that you opened yourself.`);
    if (command === 'review') return (await whatIsUnsure(folder)).map(({ word, around, sources, firstDocument }) => `${word}  (${count(sources.length, 'file')}, first in document ${firstDocument})\n  ... ${around} ...`).join('\n\n') || 'Nothing to look at.';
    const documents = await whatWasHidden(folder);
    return documents.map(({ source, labels }) => `${source}\n${labels.map(({ label, value }) => `  ${label.padEnd(22)} ${value}`).join('\n')}`).join('\n\n') || 'Nothing was hidden.';
  }
  const listed = (items = []) => items.flatMap((item) => item.split(',').map((one) => one.trim().toLowerCase()));
  let categories;
  try { categories = categoriesFor({ tier: values.tier ?? 2, hide: listed(values.hide), leave: listed(values.leave) }); }
  catch { fail('Use tier 1, 2 or 3 and valid, nonconflicting categories. See --help.'); }
  if (positionals.some((input) => !input || !fs.existsSync(input))) fail('There is no file or folder for one of the inputs.');
  for (const option of ['names', 'keep']) if (values[option]) {
    const info = fs.statSync(values[option], { throwIfNoEntry: false });
    if (!info?.isFile() || info.size > 16 * 1024 * 1024) fail('Use regular files up to 16 MiB for --names and --keep.');
  }
  const rows = values.names ? peopleIn(await textOf(values.names)) : [];
  if (values.names && !rows.length) fail('No names were found. Use one full name per line or a class list with headings.');
  const keepWords = values.keep ? (new TextDecoder('utf8', { fatal: true }).decode(fs.readFileSync(values.keep)).match(/[\p{L}\p{M}'’]+/gu) || []) : [];
  let shown = 0;
  const onProgress = process.stderr.isTTY ? (done, total) => { if (total > 500 && Date.now() - shown > 100) { shown = Date.now(); process.stderr.write(`\r${done} of ${total}`); } } : undefined;
  const result = await redactFiles({ inputs: positionals, output: values.output || defaultOutput(positionals), rows, keepWords, categories, format: values.format ?? 'markdown', onProgress });
  if (shown) process.stderr.write('\r\x1b[K');
  if (values.strict && (result.refused.length || result.partial.length)) process.exitCode = 1;
  const name = path.basename(result.output);
  return summary(!values.output && /^Redacted(?: \d+)?$/.test(name) ? name : 'the specified output folder', result);
}

main().then((text) => console.log(text), (error) => {
  const code = ['EACCES', 'EPERM', 'EEXIST', 'ENOTDIR', 'ENOSPC', 'EFBIG'].includes(error.code) ? ' (' + error.code + ')' : '';
  console.error(error.safeMessage || (error.code?.startsWith('ERR_PARSE_ARGS') ? 'Invalid command or option. See --help.' : 'Could not complete the run' + code + '.'));
  process.exitCode = 1;
});
