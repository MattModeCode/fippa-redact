'use strict';

// Only invented values in disposable directories.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { redactFiles, whatIsUnsure, whatWasHidden, createPool, peopleIn, categoriesFor } = require('../lib/index.js');
const { pdf, zip } = require('./documents.js');

const mail = 'unit17@example.invalid';
const person = 'Priya Patel';
const id = '400123456';
const personal = /Priya|Patel|unit17|400123456|zzmarker/i;
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-check-'));
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
function setup() {
  const dir = fs.mkdtempSync(path.join(temporary, 'case-'));
  const data = path.join(dir, 'state');
  const input = path.join(dir, 'in');
  const output = path.join(dir, 'out');
  const write = (name, content) => {
    const file = path.join(input, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    return file;
  };
  const read = (name) => fs.readFileSync(path.join(output, name), 'utf8');
  const run = (opts) => redactFiles({ inputs: [input], output, data, ...opts });
  const cli = (...args) => spawnSync(process.execPath, [path.resolve(__dirname, '../bin/fippa-redact.js'), ...args], {
    cwd: dir, timeout: 10000, encoding: 'utf8', env: { ...process.env, FIPPA_REDACT_DATA: data },
  });
  return { dir, input, output, data, write, read, run, cli };
}

test('JSON and JSONL redact decoded fields without breaking escapes, numbers or ordinary content', async () => {
  const { write, run, read, output, data } = setup();
  const record = JSON.stringify({ body: 'head\n' + person + '\n' + mail, student_id: Number(id), password: 'test zzmarker', title: 'a"b\u2028c' });
  write('one.json', record);
  write('many.jsonl', record.replaceAll('\\n', '\\u000a') + '\n{"value":9007199254740993}\n');
  write('invalid.json', '{"x":');
  write('bad.jsonl', record + '\n{');
  const result = await run();
  assert.equal(result.copied, 2);
  assert.equal(result.refused.length, 2);
  for (const file of ['one.json', 'many.jsonl']) {
    const contents = read(file);
    assert.doesNotMatch(contents, personal);
    const [value] = contents.trim().split('\n').map((line) => JSON.parse(line));
    assert.match(value.body, /^head\n\[Person \d+\]\n\[Email \d+\]$/);
    assert.match(value.student_id, /^\[Student number/);
    assert.equal(value.title, 'a"b\u2028c');
  }
  assert.match(read('many.jsonl'), /9007199254740993/);
  assert.ok((await whatWasHidden(output, { data })).every(({ labels }) => labels.some(({ value }) => value === mail)));
});

test('notebooks join fragments, keep harmless code, and discard unchecked attachments and outputs', async () => {
  const { write, run, read } = setup();
  const book = { nbformat: 4, nbformat_minor: 5, metadata: { author: person }, cells: [
    { cell_type: 'markdown', metadata: {}, source: ['head\nPri', 'ya Patel\nunit17@', 'example.invalid'], attachments: { secret: mail } },
    { cell_type: 'code', source: ['print(1)'], metadata: {}, execution_count: Number(id), outputs: [{ data: { 'image/svg+xml': mail } }] },
  ] };
  write('test.ipynb', JSON.stringify(book).replaceAll('\\n', '\\u000a'));
  write('bad.ipynb', '{}');
  const result = await run();
  assert.equal(result.partial.length, 1);
  assert.equal(result.refused.length, 1);
  assert.doesNotMatch(read('test.ipynb'), personal);
  const { cells } = JSON.parse(read('test.ipynb'));
  assert.match(cells[0].source.join(''), /head\n\[Person 1\]\n\[Email 1\]/);
  assert.equal(cells[1].execution_count, null);
  assert.deepEqual(cells[1].outputs, []);
  assert.equal(cells[1].source.join(''), 'print(1)');
});

test('contact cards, markup and remote images are checked as rendered text', async () => {
  const { write, read, run } = setup();
  const bytes = Buffer.from(mail).toString('base64');
  write('one.vcf', 'BEGIN:VCARD\nPHOTO;ENCODING=b:' + bytes + '\nNOTE:ordinary\nEND:VCARD');
  write('two.xml', '<p>unit17&#64;example&#46;invalid</p>');
  write('three.html', '<p>unit17&commat;example.invalid</p>');
  write('four.md', 'Pr**iy**a Pa**te**l\n![image](https://example.invalid/zzmarker)\n![other][ref]\n[ref]: https://example.invalid/zzmarker\nordinary');
  await run({ format: 'markdown' });
  assert.ok(!read('one.vcf').includes(bytes));
  assert.match(read('one.vcf'), /NOTE:ordinary/);
  assert.doesNotMatch(read('four.md'), /https:|!\[|Pri|Patel|zzmarker/);
  assert.match(read('four.md'), /ordinary/);
  for (const n of ['two.xml', 'three.html.md']) assert.match(read(n), /\[Email 1\]/);
});

test('student evidence wins over titles, and distinct identities and literal labels stay distinct', async () => {
  const { write, run, read } = setup();
  write('a.txt', 'Prof. ' + person);
  write('b.txt', person);
  const gradeFile = write('c.csv', 'Name,Grade\n' + person + ',80');
  write('d.txt', 'a-b@example.invalid\na_b@example.invalid\nPassword: word-123\nPassword: word_123\n[Student number 1] ' + id);
  await run();
  for (const file of ['a.txt', 'b.txt', 'c.csv']) assert.doesNotMatch(read(file), personal);
  assert.match(read('d.txt'), /\[Email 1\]\n\[Email 2\]\nPassword: \[Password 1\]\nPassword: \[Password 2\]\n\[Student number 1\] \[Student number 2\]/);
  fs.unlinkSync(gradeFile);
  for (const roles of [['Student', 'Instructor'], ['Instructor', 'Student']]) {
    await run({ rows: peopleIn('First Name,Last Name,Role\n' + roles.map((role) => 'Priya,Patel,' + role).join('\n')) });
    assert.doesNotMatch(read('b.txt'), personal);
  }
});

test('paths and review do not disclose values, and changed sources invalidate lookups', async () => {
  const { write, output, data, run } = setup();
  const source = write(person + '.txt', 'I asked Grace about it. ' + id + ' ' + mail + ' ' + id);
  for (const n of ['P. Patel', 'Priya.Patel', 'Priya/Patel', mail]) write(n + '.txt', 'ordinary');
  const result = await run();
  assert.ok(result.hidden.Person >= 3);
  const files = fs.readdirSync(output, { recursive: true });
  assert.doesNotMatch(files.join(), personal);
  assert.equal(files.filter((n) => n.endsWith('.txt')).length, 5);
  const review = await whatIsUnsure(output, { data });
  assert.match(review[0].around, /Grace/);
  assert.doesNotMatch(JSON.stringify(review), personal);
  assert.equal((await whatWasHidden(output, { data })).length, 5);
  for (const n of fs.readdirSync(data)) if (n.endsWith('.json')) {
    const record = fs.readFileSync(path.join(data, n), 'utf8');
    assert.doesNotMatch(record, personal);
    assert.ok(!record.includes(source));
  }
  fs.writeFileSync(source, 'zzmarker'.repeat(15));
  await assert.rejects(whatIsUnsure(output, { data }), /unavailable/);
  const shown = (await whatWasHidden(output, { data })).find((item) => item.source === fs.realpathSync.native(source));
  assert.ok(shown.labels.every(({ value }) => value.includes('unavailable')));
});

test('bad inputs, reserved commands and option repetition fail without echoing private details', () => {
  const { dir, write, cli, read } = setup();
  write('a.txt', 'Grade: 86\nGroup: A12');
  write('unknown.' + id, 'unknown');
  for (const cmd of ['show', 'review']) fs.mkdirSync(path.join(dir, cmd));
  for (const args of [['show', 'in'], ['review', 'in'], [person], ['in', '--' + id], ['in', '--tier', 'constructor'], ['in', '--format', id], ['in', '--names='], ['in', '--tier', '3', '-t', '1']]) {
    const r = cli(...args);
    assert.equal(r.status, 1);
    assert.doesNotMatch(r.stdout + r.stderr, personal);
  }
  const r = cli('in', '-o', 'out', '--hide', 'grades', '--hide', 'groups', '--strict');
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout + r.stderr, personal);
  assert.doesNotMatch(read('a.txt'), /86|A12/);
  assert.match(read('a.txt'), /Grade/);
});

test('a pipe cannot block a names or keep file', { skip: process.platform === 'win32' }, () => {
  const { dir, cli, write } = setup();
  write('a.txt', 'ordinary');
  assert.equal(spawnSync('mkfifo', [path.join(dir, 'pipe.txt')]).status, 0);
  for (const flag of ['--names', '--keep']) assert.equal(cli('in', flag, 'pipe.txt').status, 1);
});

test('bad pool settings fail promptly and close settles waiting work', async () => {
  for (const size of [NaN, -1, 0, 0.5]) await assert.rejects(createPool({ size }), RangeError);
  const pool = await createPool({ size: 1 });
  const jobs = Promise.allSettled([pool.call('read', {}), pool.call('read', {})]);
  await pool.close();
  assert.ok((await jobs).every(({ status }) => status === 'rejected'));
  await assert.rejects(pool.call('read', {}), /closed/);
});

test('same-format fallback reserves a distinct name for an existing Markdown sibling', async () => {
  const { write, output, run } = setup();
  write('a.docx', zip({ 'word/document.xml': '<w:p><w:r><w:t>These ordinary words make up a full document about bridges.</w:t></w:r></w:p>' }));
  write('a.docx.md', 'separate text');
  const result = await run({ format: 'same' });
  assert.equal(result.copied, 2);
  assert.equal(result.converted.length, 1);
  assert.equal(fs.readdirSync(output).length, 2);
});

test('PDFs have one minimum text threshold, and omitted files are reported', async () => {
  const { write, run } = setup();
  for (const n of [96, 97]) write(n + '.pdf', pdf(['tiny', ...Array(n - 1).fill('')]));
  write('attached.pdf', pdf(['This document contains a readable page of ordinary text about bridges.'], {}, '', { 'other.bin': 'abcd' }));
  const r = await run();
  assert.equal(r.refused.filter((item) => item.reason === 'scan').length, 2);
  assert.equal(r.partial.length, 1);
});

test('HTML cell boundaries survive literal pipes in every mode', async () => {
  const { write, read, run } = setup();
  write('a.html', '<table><tr><th>Name</th><th>Medical notes</th><th>Grade</th></tr><tr><td>' + person + '</td><td>one | zzmarker<br>two</td><td>83</td></tr></table>');
  for (const format of ['text', 'markdown', 'same']) {
    const result = await run({ format, categories: categoriesFor({ tier: 3 }) });
    assert.equal(result.copied, 1);
    const copy = read(format === 'text' ? 'a.html.txt' : 'a.html.md');
    assert.doesNotMatch(copy, /83|zzmarker|Priya|Patel/);
    assert.match(copy, /Grade/);
  }
});

test('check array values and widely spaced JSON fields, refuse key collisions and malformed XML', async () => {
  const { write, read, run } = setup();
  write('fields.json', '{"password"' + ' '.repeat(2000) + ':["zzmarker","zzmarker2"],"x":42}');
  write('collision.json', '{"Priya Patel":1,"Patel, Priya":2}');
  write('broken.xml', '<root><unclosed></root>');
  write('safe.md', '**Bold** words and a *list*');
  write('data.json', JSON.stringify({ payload: 'ABCD'.repeat(150), ordinary: 'notes' }));
  const result = await run();
  assert.equal(result.refused.length, 2);
  assert.doesNotMatch(read('fields.json'), personal);
  assert.equal(JSON.parse(read('fields.json')).x, 42);
  assert.equal(read('safe.md'), 'Bold words and a list');
  assert.deepEqual(JSON.parse(read('data.json')), { payload: '[encoded data left out]', ordinary: 'notes' });
});
