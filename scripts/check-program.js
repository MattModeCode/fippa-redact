'use strict';

// Tries a built program on invented documents: node scripts/check-program.js <program> [arguments before the folder]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { zip, pdf } = require('../test/documents.js');

const [program, ...before] = process.argv.slice(2);
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-check-'));
const run = (...input) => execFileSync(path.resolve(program), [...before, ...input], { encoding: 'utf8', env: { ...process.env, FIPPA_REDACT_DATA: path.join(home, 'data') } });
try {
  const folder = path.join(home, 'course');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'Priya Patel, 400 123 456, called Rohan Gupta.');
  fs.writeFileSync(path.join(folder, 'b.pdf'), pdf(['Rohan Gupta wrote this report about the bridge in March']));
  fs.writeFileSync(path.join(folder, 'c.docx'), zip({ 'word/document.xml': '<w:p><w:r><w:t>Priya Patel measured the bridge twice in the lab.</w:t></w:r></w:p>' }));
  const said = run(folder);
  assert.match(said, /Checked 3 documents/);
  const copies = ['a.txt', 'b.pdf.txt', 'c.docx.txt'].map((name) => fs.readFileSync(path.join(`${folder} (redacted)`, name), 'utf8'));
  assert.deepEqual(copies, ['[Person 1], [Student number 1], called [Person 2].', '[Person 2] wrote this report about the bridge in March', '[Person 1] measured the bridge twice in the lab.']);
  console.log(`${run('--version').trim()} works`);
} finally { fs.rmSync(home, { recursive: true, force: true }); }
