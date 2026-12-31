'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { redactFiles, whatWasHidden, whatIsUnsure, createPool, defaultOutput } = require('../lib/index.js');
const { zip, pdf } = require('./documents.js');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-run-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const data = path.join(home, 'data');
const course = path.join(home, 'course');
const write = (name, bytes) => { const file = path.join(course, name); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes); return file; };
const listOf = (folder) => fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join('/')).sort();
const hashes = (folder) => listOf(folder).map((name) => name + crypto.createHash('sha256').update(fs.readFileSync(path.join(folder, name))).digest('hex')).join();
const GONE = /Priya|Patel|Rohan|Gupta|400123456|p@x\.example/i;

write('grades.csv', 'Last Name,First Name,Email,Grade\nPatel,Priya,p@x.example,88\n');
write('Rohan Gupta/report.pdf', pdf([...Array(120)].map((_, i) => `Page ${i} of a long report by Rohan Gupta, number 400123456`)));
write('Rohan Gupta/lab.docx', zip({ 'word/document.xml': '<w:p><w:r><w:t>Priya Patel and Rohan Gupta measured the length of the bridge twice.</w:t></w:r></w:p>' }));
write('Patel_Priya_1.txt', 'one');
write('Gupta_Rohan_1.txt', 'two');
write('photo of Priya Patel.png', 'x');
write('scan.pdf', pdf(['']));
write('.hidden/secret.txt', 'Priya Patel');

test('every document gets a copy with nothing personal in its text or its name, and the originals stay as they were', async () => {
  const before = hashes(course);
  const result = await redactFiles({ inputs: [course], data });
  assert.equal(hashes(course), before);
  assert.equal(result.copied, 5);
  assert.deepEqual(result.refused.map(({ file, reason }) => `${path.basename(file)} ${reason}`).sort(), ['photo of Priya Patel.png type', 'scan.pdf scan']);
  const names = listOf(result.output);
  assert.equal(names.length, 5);
  assert.doesNotMatch(names.join(), GONE);
  for (const name of names) assert.doesNotMatch(fs.readFileSync(path.join(result.output, name), 'utf8'), GONE, name);
  const report = names.find((name) => name.endsWith('report.pdf.txt'));
  assert.match(fs.readFileSync(path.join(result.output, report), 'utf8'), /^Page 0 of [\s\S]*Page 119 of /);
  // One person has one label everywhere, also in the name of a folder.
  const label = /^\[Person \d+\]/.exec(report)[0];
  assert.ok(fs.readFileSync(path.join(result.output, report), 'utf8').includes(`by ${label}, number [Student number 1]`));
});

test('the record keeps where things were, not what they were, and the originals give them back', async () => {
  const [record] = fs.readdirSync(data).filter((name) => name.endsWith(".json")).map((name) => JSON.parse(fs.readFileSync(path.join(data, name), 'utf8')));
  assert.doesNotMatch(JSON.stringify(record), GONE);
  const shown = await whatWasHidden(defaultOutput([course], data), { data });
  const values = new Map(shown.flatMap(({ labels }) => labels.map(({ label, value }) => [label, value])));
  assert.equal(values.get('[Student number 1]'), '400123456');
  assert.equal(values.get('[Email 1]'), 'p@x.example');
});

test('a second run gives the same labels and removes copies of files that are gone, and nothing else', async () => {
  const output = defaultOutput([course], data);
  const before = hashes(output);
  await redactFiles({ inputs: [course], data });
  assert.equal(hashes(output), before);
  fs.writeFileSync(path.join(output, 'my notes.txt'), 'mine');
  fs.rmSync(path.join(course, 'Gupta_Rohan_1.txt'));
  await assert.rejects(redactFiles({ inputs: [course], data }), /changed/);
  assert.equal(fs.readFileSync(path.join(output, 'my notes.txt'), 'utf8'), 'mine');
  fs.unlinkSync(path.join(output, 'my notes.txt'));
  await redactFiles({ inputs: [course], data });
  assert.equal(listOf(output).length, 4);
});

test('what one file gives away is hidden in all of them, and staff stay in all of them', async () => {
  const folder = path.join(home, 'spread');
  fs.mkdirSync(folder);
  const put = (name, text) => fs.writeFileSync(path.join(folder, name), text);
  put('a.txt', 'Met on 2004-03-03, 3 March 2004 and 2004-03-05. Use hunter22x; 1.905.555.0199; id=001234567; near 14 Elm Hill Road.\nThe mass is 3.001234567 kg.');
  put('b.txt', 'Date of birth: March 3, 2004\nPassword: hunter22x\nStudent ID: 001234567\nHome address: 14 Elm Hill Road, Hamilton\nCall (905) 555-0199');
  put('c.txt', 'Professor Jane Smith'); put('d.txt', 'Jane Smith wrote this.');
  put('e.csv', 'Student,Age,Gender\nStone Bridge,19,F'); put('Stone Bridge.txt', 'We crossed the stone bridge 19 times. Stone Bridge was there.');
  const { output } = await redactFiles({ inputs: [folder], data });
  const read = (name) => fs.readFileSync(path.join(output, name), 'utf8');
  assert.equal(read('a.txt'), 'Met on [Birth date 1], [Birth date 1] and 2004-03-05. Use [Password 1]; [Phone 1]; id=[Student number 1]; near [Address 1].\nThe mass is 3.001234567 kg.');
  assert.equal(read('d.txt'), 'Jane Smith wrote this.');
  assert.equal(read('[Person 1].txt'), 'We crossed the stone bridge 19 times. [Person 1] was there.');
  // A file that comes first in the folder later on does not shift the labels.
  put('0.txt', 'Priya Patel, 400123456');
  const before = read('a.txt');
  await redactFiles({ inputs: [folder], data });
  assert.equal(read('a.txt'), before);
  assert.equal(read('0.txt'), '[Person 2], [Student number 2]');
  for (const name of fs.readdirSync(data)) assert.doesNotMatch(fs.readFileSync(path.join(data, name), 'utf8'), /hunter22x|001234567|Priya/);
  fs.rmSync(output, { recursive: true });
  await redactFiles({ inputs: [folder], data });
  assert.equal(read('0.txt'), '[Person 1], [Student number 1]');
});

test('words that stay although they may be a name are kept for review', async () => {
  const folder = path.join(home, 'unsure');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder, 'a.txt'), 'I asked Grace about it. Mark the page in May. Will power is needed.');
  fs.writeFileSync(path.join(folder, 'b.txt'), 'Oluwaseun Adeyemi left.');
  fs.writeFileSync(path.join(folder, 'c.txt'), 'the Adeyemi group met');
  const { output, unsure } = await redactFiles({ inputs: [folder], data });
  assert.equal(unsure, 2);
  assert.deepEqual((await whatIsUnsure(output, { data })).map(({ word }) => word).sort(), ['Adeyemi', 'Grace']);
  assert.match((await whatIsUnsure(output, { data })).find(({ word }) => word === 'Grace').around, /^I asked Grace about/);
});

test('Markdown copies hide the same things, and text files keep their type', async () => {
  const folder = path.join(home, 'formats');
  fs.mkdirSync(folder);
  const p = (words, style = '') => `<w:p><w:pPr>${style && `<w:pStyle w:val="${style}"/>`}</w:pPr><w:r><w:t>${words}</w:t></w:r></w:p>`;
  const row = (...cells) => `<w:tr>${cells.map((words) => `<w:tc>${p(words)}</w:tc>`).join('')}</w:tr>`;
  fs.writeFileSync(path.join(folder, 'a.docx'), zip({ 'word/document.xml': `<w:document>${p('Siobhan Stone', 'Heading1')}${p('Lab 2 in March')}<w:tbl>${row('Student', 'Gender', 'Section')}${row('Stone Bridge', 'F', 'T04')}</w:tbl>${p('Thanks,')}${p('Oluwaseun')}</w:document>` }));
  fs.writeFileSync(path.join(folder, 'b.csv'), 'a,b\n1,2\n');
  const { output } = await redactFiles({ inputs: [folder], data, format: 'markdown' });
  assert.deepEqual(listOf(output), ['a.docx.md', 'b.csv']);
  assert.equal(fs.readFileSync(path.join(output, 'a.docx.md'), 'utf8'), '# [Person 1]\n\nLab 2 in March\n\n| Student | Gender | Section |\n| --- | --- | --- |\n| [Person 2] | [Private detail 1] | T04 |\n\nThanks,\n[Person 3]');
  assert.equal((await whatWasHidden(output, { data }))[0].labels.find(({ label }) => label === '[Person 2]').value, 'Stone Bridge');
  await assert.rejects(redactFiles({ inputs: [folder], data, format: 'pdf' }), /Use markdown/);
});

test('a file or folder that cannot be opened, or has a very long name, does not stop the others', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async () => {
  const input = path.join(home, 'odd');
  fs.mkdirSync(path.join(input, 'Priya Patel'), { recursive: true });
  fs.writeFileSync(path.join(input, 'fine.txt'), 'Priya Patel');
  fs.writeFileSync(path.join(input, 'shut.txt'), 'Priya Patel');
  fs.writeFileSync(path.join(input, `${'y'.repeat(250)}.rtf`), '{\\rtf1 Priya Patel}');
  fs.chmodSync(path.join(input, 'shut.txt'), 0);
  fs.chmodSync(path.join(input, 'Priya Patel'), 0);
  const command = path.join(__dirname, '..', 'bin', 'fippa-redact.js');
  const run = (...args) => { const { stdout, stderr } = spawnSync(process.execPath, [command, ...args], { encoding: 'utf8', env: { ...process.env, FIPPA_REDACT_DATA: data } }); return stdout + stderr; };
  try {
    const said = run(input);
    assert.match(said, /Checked 2 documents[\s\S]*2 files[\s\S]*no permission to open it/);
    assert.doesNotMatch(said, GONE);
    assert.deepEqual(listOf(defaultOutput([input], data)).map((name) => name.length), [8, 240]);
    // An error of the system names the path it is about.
    const file = path.join(home, 'Priya Patel.txt');
    fs.writeFileSync(file, 'x');
    const failed = run(input, '-o', file);
    assert.match(failed, /ENOTDIR|EEXIST/);
    assert.doesNotMatch(failed, GONE);
  } finally { fs.chmodSync(path.join(input, 'Priya Patel'), 0o755); }
});

test('copies inside a folder reached through a link are not checked as originals', { skip: process.platform === 'win32' }, async () => {
  const input = path.join(home, 'linked');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'a.txt'), 'Priya Patel');
  fs.symlinkSync(input, path.join(home, 'link'));
  for (let i = 0; i < 2; i += 1) assert.equal((await redactFiles({ inputs: [input], data, output: path.join(home, 'link', 'out') })).copied, 1);
  await assert.rejects(redactFiles({ inputs: [path.join(input, 'a.txt')], data, output: path.join(home, 'link') }), /already has something/);
  assert.equal((await redactFiles({ inputs: [input, path.join(input, 'a.txt')], data, output: path.join(home, 'once') })).copied, 1 + 1); // the copy in out/ is a file like any other here
});

test('a run that cannot save its record leaves the earlier one whole', async () => {
  const own = path.join(home, 'own-data');
  const input = path.join(home, 'recorded');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'a.txt'), 'Priya Patel');
  await redactFiles({ inputs: [input], data: own });
  const [name] = fs.readdirSync(own).filter((n) => n.endsWith('.json'));
  assert.ok(name);
  const before = fs.readFileSync(path.join(own, name), 'utf8');
  const { writeFileSync } = fs;
  fs.writeFileSync = (file, text, ...rest) => { writeFileSync(file, String(text).slice(0, 20), ...rest); throw new Error('the disk is full'); };
  try { await assert.rejects(redactFiles({ inputs: [input], data: own }), /disk is full/); } finally { fs.writeFileSync = writeFileSync; }
  assert.equal(fs.readFileSync(path.join(own, name), 'utf8'), before);
});

test('a document of which some pages could not be read is reported', async () => {
  const input = path.join(home, 'partly');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'mixed.pdf'), pdf(['A page with enough words on it to be read by the rules', '', '']));
  fs.writeFileSync(path.join(input, 'whole.pdf'), pdf(['A page with enough words on it to be read by the rules']));
  const { partial, copied } = await redactFiles({ inputs: [input], data });
  assert.equal(copied, 2);
  assert.deepEqual(partial.map((file) => path.basename(file)), ['mixed.pdf']);
});

test('a folder with other things in it is not written into, nor one that is being checked', async () => {
  const other = path.join(home, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'mine.txt'), 'mine');
  await assert.rejects(redactFiles({ inputs: [course], output: other, data }), /already has something in it/);
  assert.deepEqual(listOf(other), ['mine.txt']);
});

test('other files get a folder of their own, and the same ones go to the same folder', async () => {
  const loose = path.join(home, 'loose');
  fs.mkdirSync(loose);
  for (const name of ['a.txt', 'b.txt']) fs.writeFileSync(path.join(loose, name), `${name} by Priya Patel`);
  const run = (name) => redactFiles({ inputs: [path.join(loose, name)], data });
  const [first, second, again] = [await run('a.txt'), await run('b.txt'), await run('a.txt')];
  assert.deepEqual([first, second, again].map(({ output }) => path.basename(output)), ['Redacted', 'Redacted 2', 'Redacted']);
  assert.deepEqual([listOf(first.output), listOf(second.output)], [['a.txt'], ['b.txt']]);
  await assert.rejects(redactFiles({ inputs: [path.join(loose, 'b.txt')], output: first.output, data }), /already has something in it/);
});

test('two files whose names become the same both get a copy', async () => {
  const twins = path.join(home, 'twins');
  fs.mkdirSync(twins);
  for (const name of ['Priya Patel.txt', 'Patel, Priya.txt']) fs.writeFileSync(path.join(twins, name), 'text');
  const { output } = await redactFiles({ inputs: [twins], data });
  assert.equal(listOf(output).length, 2);
  assert.doesNotMatch(listOf(output).join(), GONE);
});

test('a document that takes too long is given up on, and the others go on', async () => {
  const pool = await createPool({ size: 1, timeoutMs: 1 });
  const slow = write('long.pdf', pdf([...Array(400)].map((_, i) => `Page ${i} has some words on it`)));
  await assert.rejects(pool.call('read', { file: slow }), /took too long/);
  await pool.close();
  const next = await createPool({ size: 1 });
  assert.match((await next.call('read', { file: slow })).text, /Page 399/);
  await next.close();
});

test('the command never prints anything personal unless a person asks in a terminal', () => {
  const run = (...input) => spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'fippa-redact.js'), ...input], { encoding: 'utf8', env: { ...process.env, FIPPA_REDACT_DATA: data } });
  const list = path.join(home, 'class.csv');
  fs.writeFileSync(list, 'Last Name,First Name\nBridge,Stone\n');
  fs.writeFileSync(path.join(course, 'notes.md'), 'Stone Bridge was late.');
  const done = run(course, '-n', list);
  assert.equal(done.status, 0, done.stderr);
  assert.match(done.stdout, /Checked 6 documents[\s\S]*Not copied[\s\S]*2 files/);
  assert.doesNotMatch(done.stdout + done.stderr, GONE);
  assert.match(fs.readFileSync(path.join(defaultOutput([course], data), 'notes.md'), 'utf8'), /^\[Student 1\] was late/);
  const shown = run('show', defaultOutput([course], data));
  assert.equal(run('review', defaultOutput([course], data)).status, 1);
  assert.equal(shown.status, 1);
  assert.doesNotMatch(shown.stdout + shown.stderr, GONE);
  assert.equal(run('--version').stdout.trim(), require('../package.json').version);
  assert.match(run(path.join(home, 'nothing')).stderr, /There is no file or folder/);
  if (process.platform === 'darwin' || process.platform === 'linux') {
    const seen = execFileSync('python3', ['-c', 'import pty,sys; pty.spawn(sys.argv[1:])', process.execPath, path.join(__dirname, '..', 'bin', 'fippa-redact.js'), 'show', defaultOutput([course], data)], { encoding: 'utf8', env: { ...process.env, FIPPA_REDACT_DATA: data } });
    assert.match(seen, /\[Student 1\]\s+Stone Bridge/);
  }
});
