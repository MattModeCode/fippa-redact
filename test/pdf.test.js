'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { test, after } = require('node:test');
const { redactFiles } = require('../lib/run.js');
const { readDocument } = require('../lib/read.js');
const { pdf } = require('./documents.js');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-pdf-'));
after(() => fs.rmSync(scratch, { recursive: true, force: true }));
let runs = 0;
async function copyOf(bytes) {
  const folder = path.join(scratch, String(runs += 1));
  fs.mkdirSync(path.join(folder, 'in'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'in', 'paper.pdf'), bytes);
  const result = await redactFiles({ inputs: [path.join(folder, 'in')], data: path.join(folder, 'data'), format: 'same', threads: 1 });
  const [name] = fs.readdirSync(result.output);
  const file = path.join(result.output, name);
  const copy = fs.readFileSync(file);
  // Everything in the file, also what is packed.
  const inside = copy.toString('latin1') + [...copy.toString('latin1').matchAll(/stream\n([\s\S]*?)\nendstream/g)].map(([, data]) => { try { return zlib.inflateSync(Buffer.from(data, 'latin1')).toString('latin1'); } catch { return ''; } }).join('\n');
  return { result, name, copy, inside, text: name.endsWith('.pdf') ? (await readDocument(file, { isThorough: true })) : null };
}
// Drawing steps between two pieces of text.
const draw = (steps) => `) Tj ET ${steps} BT /F1 12 Tf 40 600 Td (`;

test('a PDF comes back as a PDF, with labels and without anything else of the original', async () => {
  const { name, inside, text } = await copyOf(pdf(['Student name: Rohan Gupta', 'The second page is about a bridge over the river'], { Author: 'Rohan Gupta', Title: 'Lab of Rohan' }, 'Ask Rohan Gupta'));
  assert.equal(name, 'paper.pdf');
  assert.match(text.text, /^Student name: \[(?:Person|Student) 1\]\s+The second page is about a bridge over the river$/);
  assert.equal(text.about, '');
  assert.doesNotMatch(inside, /Rohan|Gupta|Annot|Author|Helvetica/);
});

test('the copy is the same whatever the length of the hidden name', async () => {
  // Text after the name, text further along the line, a line under the name and a line of its own in the middle.
  const page = (name, width) => pdf([`Student name: ${name}, who wrote this about a bridge${draw(`121.4 696 ${width} 1 re f BT /F1 12 Tf ${306 - width / 2} 650 Td (${name}) Tj ET`)}The end of the page is here`]);
  // The widths are those of Helvetica at 12 points.
  const copies = await Promise.all([['Rohan Gupta', 71.4], ['Wilhelmina Hammersmith', 136.7]].map(([name, width]) => copyOf(page(name, width))));
  for (const { name, text } of copies) { assert.equal(name, 'paper.pdf'); assert.doesNotMatch(text.text, /Gupta|Hammersmith/); }
  assert.deepEqual(copies[0].copy, copies[1].copy);
});

test('a font that draws other letters than it says does not bring them into the copy', async () => {
  // It draws "Rohan Gupta..." and says something else, so the rules never see a name.
  const drawn = 'Rohan Gupta made this and more of it on the same day in March';
  const letters = 'etaonsihrldcumw';
  const pairs = [...new Set(drawn.replace(/ /g, ''))].map((letter, i) => `<${letter.charCodeAt(0).toString(16)}> <00${letters.charCodeAt(i % letters.length).toString(16)}>`);
  const map = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\n${pairs.length} beginbfchar\n${pairs.join('\n')}\nendbfchar\nendcmap\nend\nend`;
  // The map goes in as one more object, and the damaged index is rebuilt by the reader.
  const honest = pdf([drawn]).toString('latin1');
  const lying = honest.replace('/BaseFont /Helvetica', '/BaseFont /Helvetica /ToUnicode 90 0 R').replace('xref\n', `90 0 obj\n<< /Length ${map.length} >>\nstream\n${map}\nendstream\nendobj\nxref\n`);
  const lie = await copyOf(Buffer.from(lying, 'latin1'));
  assert.equal(lie.name, 'paper.pdf');
  assert.doesNotMatch(lie.text.text, /Rohan|Gupta/);
  // The outline of the R must not be there: Helvetica's own R has it.
  const outlines = (inside) => new Set(inside.match(/ d1\n[\s\S]*?\nf/g));
  const { inside } = await copyOf(pdf([Array(50).fill('R').join(' ')]));
  const [letterR] = [...outlines(inside)].filter((one) => one.length > 40);
  assert.ok(letterR && !outlines(lie.inside).has(letterR));
});

test('a signature or a picture is left out of a PDF and counted, and plain lines and boxes stay', async () => {
  const signature = '40 640 m 50 660 60 620 70 640 c 80 660 90 620 100 645 c S';
  const { result, inside } = await copyOf(pdf([`Some words above the line${draw(`100 500 200 40 re S ${signature}`)}and some words below it`]));
  assert.equal(result.withoutPictures.length, 1);
  assert.match(inside, /100 500 m/);
  assert.doesNotMatch(inside, /50 660 60 620/);
});

test('text that a PDF holds but does not show is not drawn', async () => {
  const { text } = await copyOf(pdf(['The words that everyone sees on this page about the long bridge) Tj 3 Tr 0 -20 Td (and quietly unseen words']));
  assert.match(text.text, /everyone sees/);
  assert.doesNotMatch(text.text, /quietly/);
});

test('covered text is refused even when converting to plain text', async () => {
  const folder = fs.mkdtempSync(path.join(scratch, 'covered-'));
  const original = path.join(folder, 'covered.pdf');
  fs.writeFileSync(original, pdf(['These words are ordinary and there are enough of them to check' +
    draw('BT /F1 12 Tf 90 510 Td (zzmarker) Tj ET 85 505 80 20 re f') + '400123456']));
  for (const format of ['text', 'markdown', 'same']) {
    const result = await redactFiles({ inputs: [original], data: path.join(folder, 'data'), output: path.join(folder, format), format });
    assert.equal(result.refused[0].reason, 'broken');
    assert.equal(result.copied, 0);
  }
});

test('a row of outlined digits is not passed on as table geometry', async () => {
  const boxes = Array.from({ length: 9 }, (_, i) => (48 + i * 24) + ' 510 12 34 re S').join(' ');
  const { result, inside, name } = await copyOf(pdf(['These ordinary words describe a bridge across a stream' + draw(boxes) + '400123456']));
  assert.equal(name, 'paper.pdf');
  assert.equal(result.withoutPictures.length, 1);
  assert.doesNotMatch(inside, /48 510 m/);
});
