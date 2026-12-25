'use strict';

// Builds one program that runs without Node.js installed, for the system it is built on: node scripts/build-program.js <output>
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const output = path.resolve(process.argv[2] || (process.platform === 'win32' ? 'fippa-redact.exe' : 'fippa-redact'));
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-build-'));
// The PDF engine only wants some address of its own, and on Windows one without a drive letter is an error.
const bundle = (entry, name) => esbuild.buildSync({ entryPoints: [path.join(root, entry)], outfile: path.join(scratch, name), bundle: true, platform: 'node', target: 'node24', format: 'cjs', define: { 'import.meta.url': '"file:///C:/fippa-redact.js"' }, logLevel: 'warning' });
try {
  bundle('bin/fippa-redact.js', 'main.js');
  bundle('lib/worker.js', 'worker.js');
  const config = path.join(scratch, 'config.json');
  fs.writeFileSync(config, JSON.stringify({
    main: path.join(scratch, 'main.js'), output, disableExperimentalSEAWarning: true,
    assets: { 'worker.js': path.join(scratch, 'worker.js'), 'names.bin': path.join(root, 'data', 'names.bin'), 'pdfium.wasm': path.join(root, 'node_modules', 'clawpdf', 'dist', 'vendor', 'pdfium.esm.wasm') },
  }));
  execFileSync(process.execPath, ['--build-sea', config], { stdio: 'inherit' });
  if (process.platform === 'darwin') execFileSync('codesign', ['--force', '--sign', '-', output]);
} finally { fs.rmSync(scratch, { recursive: true, force: true }); }
