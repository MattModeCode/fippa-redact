'use strict';

// The files that travel with the code: beside it when installed as a package, inside it when built as one program.
const fs = require('node:fs');
const path = require('node:path');
const { findPackageJSON } = require('node:module');

let sea = null;
try { sea = require('node:sea'); } catch { /* not in this Node.js */ }
const isPacked = Boolean(sea?.isSea());

const bytes = (name, find) => (isPacked ? new Uint8Array(sea.getAsset(name)) : fs.readFileSync(find()));
module.exports = {
  nameTable: () => bytes('names.bin', () => path.join(__dirname, '..', 'data', 'names.bin')),
  pdfProgram: () => bytes('pdfium.wasm', () => path.join(path.dirname(findPackageJSON('clawpdf', __filename)), 'dist', 'vendor', 'pdfium.esm.wasm')),
  // The first two arguments of new Worker.
  worker: (options) => (isPacked ? [sea.getAsset('worker.js', 'utf8'), { ...options, eval: true }] : [path.join(__dirname, 'worker.js'), options]),
};
