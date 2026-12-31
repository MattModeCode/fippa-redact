'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { redactFiles, categoriesFor, whatWasHidden } = require('../lib/index.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-publish-'));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
function fixture() {
  const dir = fs.mkdtempSync(path.join(root, 'case-'));
  const input = path.join(dir, 'in');
  const data = path.join(dir, 'state');
  const output = path.join(dir, 'out');
  fs.mkdirSync(input);
  const file = path.join(input, 'a.txt');
  fs.writeFileSync(file, 'Grade: 86\n400123456', { mode: 0o600 });
  const copy = path.join(output, 'a.txt');
  const run = (options = {}) => redactFiles({ inputs: [input], data, output, ...options });
  const record = () => path.join(data, fs.readdirSync(data).find((n) => n.endsWith('.json')));
  return { dir, input, output, file, data, copy, run, record };
}
const strict = { categories: categoriesFor({ tier: 3 }) };

test('links to originals and replaced directories cannot be used as output', async () => {
  for (const link of process.platform === 'win32' ? [fs.linkSync] : [fs.linkSync, fs.symlinkSync]) {
    const { file, copy, run } = fixture();
    const original = fs.readFileSync(file);
    await run();
    fs.unlinkSync(copy);
    link(file, copy);
    await assert.rejects(run(), /changed/);
    assert.deepEqual(fs.readFileSync(file), original);
  }
  const { output, copy, run } = fixture();
  await run();
  fs.renameSync(output, output + '-old');
  fs.mkdirSync(output);
  fs.writeFileSync(copy, 'independent');
  await assert.rejects(run(), /changed/);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'independent');
});

test('edits, permissions, and damaged or stale manifests prevent cleanup', async () => {
  for (const change of ['contents', 'state', 'old record', 'permission']) {
    if (change === 'permission' && process.platform === 'win32') continue;
    const { record, copy, file, run } = fixture();
    await run();
    if (change === 'state') fs.writeFileSync(record(), '{"documents":[],"tree":[]}');
    if (change === 'old record') {
      const saved = fs.readFileSync(record());
      await run(strict);
      fs.writeFileSync(record(), saved);
    }
    if (change === 'contents') fs.writeFileSync(copy, 'new work');
    if (change === 'permission') fs.chmodSync(copy, 0o400);
    const before = fs.readFileSync(copy);
    fs.unlinkSync(file);
    await assert.rejects(run());
    assert.deepEqual(fs.readFileSync(copy), before);
  }
});

test('private state and staging never enter copies, even when state is inside an input', async () => {
  const { input, output, copy, run } = fixture();
  await assert.rejects(run({ data: output }), /private state/);
  await assert.rejects(run({ data: path.join(output, 'details') }), /private state/);
  const data = path.join(input, 'records');
  for (let i = 0; i < 2; i++) {
    await run({ data });
    assert.deepEqual(fs.readdirSync(output), ['a.txt']);
  }
  if (process.platform !== 'win32') {
    for (const f of [output, copy, data, ...fs.readdirSync(data).map((n) => path.join(data, n))]) assert.equal(fs.statSync(f).mode & 0o077, 0);
  }
});

test('a competing process cannot publish, and the old folder stays available during validation', async () => {
  const { input, output, copy, data, run } = fixture();
  await run();
  let attempted = false;
  await run({ ...strict, onProgress() {
    assert.match(fs.readFileSync(copy, 'utf8'), /86/);
    const r = spawnSync(process.execPath, [path.resolve(__dirname, '../bin/fippa-redact.js'), input, '-o', output], {
      env: { ...process.env, FIPPA_REDACT_DATA: data }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Another run/);
    attempted = true;
  } });
  assert.ok(attempted);
  assert.doesNotMatch(fs.readFileSync(copy, 'utf8'), /86/);
});

test('input changes or failed publication preserve the last good output and record', async () => {
  const { copy, file, output, record, run } = fixture();
  await run();
  const saved = fs.readFileSync(record());
  const before = fs.readFileSync(copy);
  await assert.rejects(run({ ...strict, onProgress() { fs.writeFileSync(file, 'changed during processing'); } }), /changed/);
  assert.deepEqual(fs.readFileSync(record()), saved);
  const rename = fs.renameSync;
  fs.renameSync = (from, to) => {
    if (to === fs.realpathSync.native(record())) throw new Error('simulated failed state commit');
    rename(from, to);
  };
  try { await assert.rejects(run(strict), /failed state commit/); } finally { fs.renameSync = rename; }
  assert.deepEqual(fs.readFileSync(record()), saved);
  assert.deepEqual(fs.readFileSync(copy), before);
  assert.deepEqual(fs.readdirSync(output), ['a.txt']);
});

test('process death during staging or either directory rename recovers without mixing tiers', { skip: process.platform === 'win32' }, async () => {
  for (const phase of ['building', 'old', 'new']) {
    const { dir, copy, file, run, data, output } = fixture();
    fs.copyFileSync(file, path.join(dir, 'in', 'b.txt'));
    await run();
    const script = [
      "const fs = require('node:fs'), api = require(process.argv[1]), phase = process.argv[2];",
      "const kill = () => process.kill(process.pid, 'SIGKILL');",
      "const rename = fs.renameSync;",
      "fs.renameSync = (a, b) => { rename(a, b); if ((phase === 'old' && b.endsWith('/previous')) || (phase === 'new' && a.endsWith('/next'))) kill(); };",
      "api.redactFiles({inputs:['in'], output:'out', data:'state', categories:api.categoriesFor({tier:3}), onProgress(){ if(phase==='building') kill(); }});",
    ].join('\n');
    const child = spawnSync(process.execPath, ['-e', script, path.resolve(__dirname, '../lib/index.js'), phase], { cwd: dir, timeout: 10000 });
    assert.equal(child.signal, 'SIGKILL');
    if (phase === 'building') assert.match(fs.readFileSync(copy, 'utf8'), /86/);
    await run(strict);
    for (const name of ['a.txt', 'b.txt']) assert.doesNotMatch(fs.readFileSync(path.join(output, name), 'utf8'), /86/);
    assert.equal((await whatWasHidden(output, { data })).length, 2);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['in', 'out', 'state']);
  }
});

test('permission failures writing a staged copy abort the rerun without dropping a document', async () => {
  const { dir, input, output, copy, run, data, record } = fixture();
  await run();
  const before = fs.readFileSync(copy);
  const saved = fs.readFileSync(record());
  const hook = path.join(dir, 'hook.cjs');
  fs.writeFileSync(hook, [
    "const fs = require('node:fs');",
    "if (!require('node:worker_threads').isMainThread) fs.writeFileSync = () => { throw Object.assign(new Error('private details'), { code:'EACCES' }); };",
  ].join('\n'));
  const child = spawnSync(process.execPath, ['--require', hook, path.resolve(__dirname, '../bin/fippa-redact.js'), input, '-o', output], {
    env: { ...process.env, FIPPA_REDACT_DATA: data }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /Could not write/);
  assert.doesNotMatch(child.stderr, /private details/);
  assert.deepEqual(fs.readFileSync(record()), saved);
  assert.deepEqual(fs.readFileSync(copy), before);
});

test('an alias for a new output cannot become the private state directory', async () => {
  const { dir, run } = fixture();
  await assert.rejects(run({ data: path.join(dir, 'OUT', 'state') }), /private state/);
});

test('a same-format candidate exists only in private staging before its validation read', () => {
  const { dir, input, output, data } = fixture();
  const { pdf } = require('./documents.js');
  fs.writeFileSync(path.join(input, 'sample.pdf'), pdf(['An ordinary paragraph with enough words for a readable page.']));
  const hook = path.join(dir, 'observe.cjs');
  const marker = path.join(dir, 'observed');
  fs.writeFileSync(hook, [
    "const fs = require('node:fs'), path = require('node:path');",
    "const write = fs.writeFileSync;",
    "fs.writeFileSync = (file, ...args) => {",
    "  write(file, ...args);",
    "  if (!String(file).endsWith('.pdf')) return;",
    "  const inside = path.basename(path.dirname(file)) === 'next' && path.basename(path.dirname(path.dirname(file))).startsWith('.fippa-stage-');",
    "  write(process.env.MARKER, String(inside && !fs.existsSync(process.env.DESTINATION)));",
    "};",
  ].join('\n'));
  const child = spawnSync(process.execPath, ['--require', hook, path.resolve(__dirname, '../bin/fippa-redact.js'), input, '-o', output, '--format', 'same'], {
    env: { ...process.env, FIPPA_REDACT_DATA: data, MARKER: marker, DESTINATION: output }, encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 0);
  assert.equal(fs.readFileSync(marker, 'utf8'), 'true');
  assert.ok(fs.existsSync(path.join(output, 'sample.pdf')));
});
