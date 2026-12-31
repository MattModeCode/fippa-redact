'use strict';

// The output is replaced as a unit. Only a tree whose identity and contents match the
// last successful run may be retired. A private journal covers the gap between renames.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

// Node disables fsync under its permission model, even with filesystem access.
const flush = !process.permission;
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex');
const fail = (message) => { throw Object.assign(new Error(message), { safeMessage: message }); };
const conflict = () => fail('The destination already has something in it or has changed. Choose a new folder with -o.');
const invalid = () => fail('Cannot verify the private run record. Use a fresh output folder.');
const MAX_RECORD = 128 * 1024 * 1024;
const stat = (file) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
const identity = (info) => [info.dev, info.ino, info.birthtimeNs, info.mode].join('-');
const version = (info) => [identity(info), info.size, info.mtimeNs, info.ctimeNs].join('-');
// Resolve aliases even for paths that do not exist yet on case-insensitive volumes.
const folded = (file) => file.normalize('NFC').toLowerCase();
function within(file, dir) {
  const rel = path.relative(folded(dir), folded(file));
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function real(file) {
  try { return fs.realpathSync.native(file); } catch (error) {
    if (error.code !== 'ENOENT' || stat(file)) throw error;
    return path.join(real(path.dirname(file)), path.basename(file));
  }
}

function digest(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
  try {
    const info = fs.fstatSync(fd, { bigint: true });
    if (!info.isFile()) conflict();
    const buffer = Buffer.allocUnsafe(Math.min(131072, Number(info.size) + 1));
    const sum = crypto.createHash('sha256');
    let size = 0;
    for (let n; (n = fs.readSync(fd, buffer));) {
      size += n;
      if (size > info.size) conflict();
      sum.update(buffer.subarray(0, n));
    }
    if (BigInt(size) !== info.size || version(info) !== version(fs.fstatSync(fd, { bigint: true }))) conflict();
    return sum.digest('hex');
  } finally { fs.closeSync(fd); }
}

function snapshot(folder) {
  const tree = [];
  function visit(dir) {
    const info = stat(dir);
    if (!info?.isDirectory()) conflict();
    tree.push([path.relative(folder, dir), identity(info)]);
    for (const entry of fs.readdirSync(dir).sort()) {
      const file = path.join(dir, entry);
      const item = stat(file);
      if (item?.isDirectory()) visit(file);
      else {
        if (!item?.isFile() || item.nlink !== 1n) conflict();
        tree.push([path.relative(folder, file), identity(item), digest(file)]);
      }
    }
  }
  visit(folder);
  return tree;
}
function verify(folder, expected) {
  if (!expected ? stat(folder) : JSON.stringify(snapshot(folder)) !== JSON.stringify(expected)) conflict();
}

function privateFile(file) {
  const info = stat(file);
  if (!info?.isFile() || info.size > MAX_RECORD || info.nlink !== 1n || (process.platform !== 'win32' && (info.mode & 0o077n))) invalid();
  return fs.readFileSync(file);
}

function keyFor(data, create) {
  const file = path.join(data, '.key');
  if (create && !stat(file)) {
    const temp = file + '.' + crypto.randomUUID();
    try {
      fs.writeFileSync(temp, crypto.randomBytes(32), { mode: 0o600, flag: 'wx', flush });
      try { fs.linkSync(temp, file); } catch (error) { if (error.code !== 'EEXIST') throw error; }
    } finally { fs.rmSync(temp, { force: true }); }
  }
  return privateFile(file);
}

// Authenticate the entire record, including the manifest, and bind it to its destination.
// The key lives outside the record. Anyone with access to both can recover source paths.
function records(target, data) {
  const id = hash(target).slice(0, 24);
  const file = path.join(data, id + '.json');
  const pending = file + '.pending';
  function read(name) {
    if (!stat(name)) return null;
    try {
      const { iv, body, tag } = JSON.parse(privateFile(name));
      const d = crypto.createDecipheriv('aes-256-gcm', keyFor(data, false), Buffer.from(iv, 'base64'), { authTagLength: 16 });
      d.setAAD(Buffer.from(path.basename(name)));
      d.setAuthTag(Buffer.from(tag, 'base64'));
      const record = JSON.parse(Buffer.concat([d.update(Buffer.from(body, 'base64')), d.final()]));
      if (record.schema !== 1 || record.output !== target || !Array.isArray(record.documents) || !Array.isArray(record.tree) || !Array.isArray(record.inputs)) invalid();
      return record;
    } catch { invalid(); }
  }
  function write(name, record) {
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', keyFor(data, true), iv);
    c.setAAD(Buffer.from(path.basename(name)));
    const body = Buffer.concat([c.update(JSON.stringify({ ...record, schema: 1, output: target })), c.final()]);
    const temp = name + '.' + crypto.randomUUID();
    try {
      const bytes = JSON.stringify({ iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64'), body: body.toString('base64') });
      if (bytes.length > MAX_RECORD) fail('The run record is too large. Use smaller batches.');
      fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600, flush });
      fs.renameSync(temp, name);
    } finally { fs.rmSync(temp, { force: true }); }
  }
  return { current: () => read(file), pending: () => read(pending), prepare: (r) => write(pending, r), commit: (r) => write(file, r), clear: () => fs.unlinkSync(pending) };
}

// Install a nonempty lock directory in a single rename. Only remove the unique
// owner's entry, so two processes reclaiming a dead writer cannot unlock a new one.
function lock(parent, id) {
  const dir = path.join(parent, '.fippa-' + id + '.lock');
  const owner = process.pid + '-' + crypto.randomUUID();
  const tmp = fs.mkdtempSync(path.join(parent, '.fippa-lock-'));
  try {
    fs.closeSync(fs.openSync(path.join(tmp, owner), 'wx', 0o600));
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmp, dir);
        return () => { fs.unlinkSync(path.join(dir, owner)); fs.rmdirSync(dir); };
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code)) throw error;
        if (!stat(dir)?.isDirectory()) conflict();
        const owners = fs.readdirSync(dir);
        if (owners.length !== 1 || !/^\d+-[a-f0-9-]{36}$/.test(owners[0])) conflict();
        try { process.kill(Number(owners[0].split('-')[0]), 0); } catch (e) {
          if (e.code === 'ESRCH') {
            fs.unlinkSync(path.join(dir, owners[0]));
            fs.rmdirSync(dir);
            continue;
          }
        }
        fail('Another run is using this destination.');
      }
    }
    conflict();
  } finally { fs.rmSync(tmp, { force: true, recursive: true }); }
}

function recover(store, target) {
  const pending = store.pending();
  if (!pending) return;
  const { work, workId, old, ...record } = pending;
  if (!/^\.fippa-stage-[\w-]+$/.test(work)) invalid();
  const folder = path.join(path.dirname(target), work);
  const info = stat(folder);
  if (info && (!info.isDirectory() || identity(info) !== workId)) conflict();
  if (!record.tree.length) {
    // Interrupted during the build. No destination entry has been moved.
    if (info) fs.rmSync(folder, { recursive: true });
    store.clear();
    return;
  }
  const previous = path.join(folder, 'previous');
  if (stat(previous) && !stat(target)) fs.renameSync(previous, target);
  if (stat(target) && identity(stat(target)) === record.tree[0][1]) {
    verify(target, record.tree);
    store.commit(record);
    if (stat(previous)) verify(previous, old);
  } else {
    verify(target, old);
    if (stat(previous)) conflict();
  }
  fs.rmSync(folder, { recursive: true, force: true });
  store.clear();
}

async function publish(output, state, inputs, build) {
  const requested = path.resolve(output);
  if (stat(requested)?.isSymbolicLink()) conflict();
  const target = real(requested);
  let data = real(path.resolve(state));
  if (within(data, target) || within(target, data) || inputs.some((file) => within(real(file), data))) fail('Keep private state separate from the input files and output folder.');
  const parent = path.dirname(target);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  data = real(data);
  const unlock = lock(parent, hash(folded(target)).slice(0, 24));
  let work;
  let prepared = false;
  let building = false;
  const store = records(target, data);
  try {
    recover(store, target);
    const before = stat(target) && store.current();
    if (before && JSON.stringify(before.inputs) !== JSON.stringify(inputs)) conflict();
    if (stat(target) && !before && fs.readdirSync(target).length) conflict();
    if (inputs.some((file) => within(real(file), target))) conflict();
    const old = before?.tree || (stat(target) ? snapshot(target) : null);
    verify(target, old);
    work = fs.mkdtempSync(path.join(parent, '.fippa-stage-'));
    const stage = path.join(work, 'next');
    const previous = path.join(work, 'previous');
    fs.mkdirSync(stage, { mode: 0o700 });
    const journal = { work: path.basename(work), workId: identity(stat(work)), inputs };
    store.prepare({ ...journal, tree: [], documents: [] });
    building = true;
    const { result, record, check } = await build({ stage, before, target, data });
    const tree = snapshot(stage);
    const files = new Set(tree.filter((item) => item.length === 3).map(([name]) => name.normalize('NFC')));
    if (files.size !== record.documents.length || record.documents.some(({ copy }) => !files.delete(copy.normalize('NFC')))) conflict();
    const next = { ...record, inputs, tree, at: new Date().toISOString() };
    store.prepare({ ...next, ...journal, old });
    building = false;
    prepared = true;
    try {
      verify(target, old);
      check();
      if (old) fs.renameSync(target, previous);
      fs.renameSync(stage, target);
      store.commit(next);
    } catch (error) {
      if (!stat(stage)) fs.renameSync(target, stage);
      if (stat(previous)) fs.renameSync(previous, target);
      store.clear();
      prepared = false;
      throw error;
    }
    if (old) verify(previous, old);
    fs.rmSync(work, { recursive: true });
    store.clear();
    return result;
  } finally {
    try {
      if (work && !prepared) fs.rmSync(work, { recursive: true, force: true });
      if (building) store.clear();
    } finally { unlock(); }
  }
}
module.exports = { publish, records, real, version, fail, hash };
