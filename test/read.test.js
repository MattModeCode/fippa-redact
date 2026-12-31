'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readDocument, canRead } = require('../lib/index.js');
const { zip, pdf } = require('./documents.js');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-read-'));
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const read = (name, bytes, options) => { const file = path.join(folder, name); fs.writeFileSync(file, bytes); return readDocument(file, options); };
const refusal = (name, bytes) => read(name, bytes).then(() => 'read', (error) => error.reason);
const FILLER = '<w:p><w:r><w:t>This sentence is only here so that the document has enough text.</w:t></w:r></w:p>';

test('Word: words cut into pieces join up, a table row is one line, and comments are excluded', async () => {
  const { text, about } = await read('a.docx', zip({
    'word/document.xml': `<w:document><w:body>${FILLER}<w:p w:rsid="1"><w:r><w:t>Quil</w:t></w:r><w:r><w:t xml:space="preserve">lon </w:t></w:r><w:r><w:t>Zarn&#101;cki</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Bird</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Sky</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:del><w:r><w:delText>Old Name</w:delText></w:r></w:del></w:p></w:body></w:document>`,
    'word/comments.xml': '<w:comments><w:comment><w:p><w:r><w:t>A comment</w:t></w:r></w:p></w:comment></w:comments>', 'word/footer1.xml': '<w:ftr><w:p><w:r><w:t>A footer</w:t></w:r></w:p></w:ftr>',
    'docProps/core.xml': '<cp:coreProperties><dc:creator>Marigold Fenwick</dc:creator></cp:coreProperties>',
  }));
  assert.match(text, /\nQuillon Zarnecki\n/);
  assert.match(text, /\nBird\tSky\n/);
  assert.match(text, /A footer/);
  assert.doesNotMatch(text, /A comment/);
  assert.doesNotMatch(text, /Old Name|Marigold/);
  assert.match(about, /Marigold Fenwick\nOld Name/);
});

test('PowerPoint: slides in order, with their notes', async () => {
  const slide = (words) => `<p:sld><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:sld>`;
  const { text } = await read('a.pptx', zip({ 'ppt/slides/slide10.xml': slide('The tenth slide of this deck'), 'ppt/slides/slide2.xml': slide('The second slide of this deck'), 'ppt/notesSlides/notesSlide1.xml': slide('A note for the speaker') }));
  assert.match(text, /second[\s\S]*tenth[\s\S]*speaker/);
});

test('Excel: one line per row, empty cells kept, and long numbers written out', async () => {
  const { text } = await read('a.xlsx', zip({
    'xl/sharedStrings.xml': '<sst><si><t>Student ID</t></si><si><r><t>Last </t></r><r><t>Name</t></r></si><si><t>Zarnecki</t></si></sst>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Grade out of one hundred</t></is></c></row><row r="2"><c r="A2"><v>4.00123456E8</v></c><c r="B2" t="s"><v>2</v></c><c r="D2"><v>88</v></c></row></sheetData></worksheet>',
  }));
  assert.equal(text, 'Student ID\tLast Name\t\tGrade out of one hundred\n400123456\tZarnecki\t\t88');
});

test('OpenDocument and rich text', async () => {
  assert.match((await read('a.odt', zip({ 'content.xml': '<office:document-content><office:body><office:text><text:p>Quillon<text:s text:c="2"/>Zarnecki wrote this short report</text:p><table:table><table:table-row><table:table-cell><text:p>Bird</text:p></table:table-cell><table:table-cell><text:p>Sky</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>' }))).text, /Quillon {2}Zarnecki wrote this short report\nBird\tSky/);
  assert.equal((await read('a.rtf', '{\\rtf1{\\fonttbl{\\f0 Arial;}}{\\*\\generator x;}\\f0 Caf\\\'e9 with \\u201?lodie\\par and {\\b Quillon}}')).text, 'Café with Élodie\nand Quillon');
});

test('a PDF gives its text, its author, and how many pages had none', async () => {
  const { text, about, unread } = await read('a.pdf', pdf(['Quillon Zarnecki wrote this report about the bridge', '', 'The last page of it'], { Author: 'Marigold Fenwick' }));
  assert.match(text, /Quillon Zarnecki wrote this report[\s\S]*The last page/);
  assert.equal(about, 'Marigold Fenwick');
  assert.equal(unread, 1);
});

test('a thorough look finds what the text of a file leaves out', async () => {
  const noted = pdf(['A handout about the bridge with enough words on it'], {}, 'Ask Quillon');
  assert.equal((await read('noted.pdf', noted)).about, '');
  assert.equal((await read('noted.pdf', noted, { isThorough: true })).about, 'Ask Quillon');
  const carrying = await read('carrying.pdf', pdf(['A handout about the bridge with enough words on it'], {}, '', { 'eq-1.xml': '<math title="Sky Bird"><!-- Quillon Zarnecki --><mi>x</mi></math>', 'photo.png': '\x89PNG', 'blank.xml': '' }), { isThorough: true });
  assert.match(carrying.about, /Sky Bird/);
  assert.match(carrying.about, /Quillon Zarnecki/);
  assert.equal(carrying.unread, 2, 'a picture and an empty file cannot be read');
  const word = zip({
    'word/document.xml': `<w:document><w:body>${FILLER}<w:p><w:ins w:author="Quillon Zarnecki"><w:r><w:t>More.</w:t></w:r></w:ins><wp:docPr id="1" name="Picture 1" descr="Photo of Sky Bird"/></w:p></w:body></w:document>`,
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="rId1" Target="file:///C:/Users/fenwim22/list.xlsx"/></Relationships>',
  });
  assert.doesNotMatch((await read('n.docx', word)).about, /Quillon|Sky|fenwim22/);
  assert.match((await read('n.docx', word, { isThorough: true })).about, /Quillon Zarnecki[\s\S]*Sky Bird[\s\S]*fenwim22/);
});

test('web pages, also when a learning system packs one with its pictures', async () => {
  const html = '<html><head><title>x</title></head><body><!-- Sky Bird --><p title="Sky Bird">Quillon&nbsp;<b>Zar</b>necki</p><script>"Sky Bird"</script></body></html>';
  assert.equal((await read('a.html', html)).text, 'Quillon Zarnecki');
  const packed = await read('b.html', zip({ 'index.html': html, 'photo.png': 'x', 'list.docx': 'x' }));
  assert.equal(packed.text, 'Quillon Zarnecki');
  assert.equal(packed.unread, 1);
});

test('text saved by Excel or an old program is read in its own encoding', async () => {
  assert.equal((await read('a.txt', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Élodie Brânză', 'utf16le')]))).text, 'Élodie Brânză');
  assert.equal((await read('b.csv', Buffer.from('Andr\xe9 Lef\xe8vre', 'latin1'))).text, 'André Lefèvre');
});

test('letters written as codes are read as letters', async () => {
  const read = async (name, bytes) => { fs.writeFileSync(path.join(folder, name), bytes); return (await readDocument(path.join(folder, name))).text; };
  assert.equal(await read('codes.html', '<p>Andr&eacute; O&rsquo;Brien, &Lstrok;ukasz, &#352;imon</p>'), 'André O’Brien, Łukasz, Šimon');
  assert.equal(await read('codes.xml', '<a b="&lt;">Andr&#233; &amp; Zo&#xEB;</a>'), '<a b="&lt;">André &amp; Zoë</a>');
  assert.equal(await read('codes.md', 'Ren&eacute;e &nbsp; &copy;'), 'Renée &nbsp; &copy;');
  assert.equal(await read('cyrillic.html', Buffer.concat([Buffer.from('<meta charset="windows-1251"><p>'), Buffer.from([0xcf, 0xe5, 0xf2, 0xf0])])), 'Петр');
  assert.equal(await read('card.vcf', 'FN;ENCODING=QUOTED-PRINTABLE:Ren=C3=A9e Lef=\n=C3=A8vre\nNOTE:Pri\n ya'), 'FN:Renée Lefèvre\nNOTE:Priya');
  await assert.rejects(read('wide.txt', Buffer.from([0xff, 0xfe, 0, 0, 0x50, 0, 0, 0])), { reason: 'broken' });
});

test('RTF text is read with its accents, quotes and braces', async () => {
  const read = async (words) => { fs.writeFileSync(path.join(folder, 'odd.rtf'), `{\\rtf1${words}}`); return (await readDocument(path.join(folder, 'odd.rtf'))).text; };
  assert.equal(await read("\\ansi\\uc1 Andr\\u233\\'e9 Lef\\u232?vre"), 'André Lefèvre');
  assert.equal(await read('\\ansi {\\uc0 \\u201lodie} O\\rquote Brien'), 'Élodie O’Brien');
  assert.equal(await read("\\ansicpg1251 \\'cf\\'e5\\'f2\\'f0"), 'Петр');
  assert.equal(await read('\\ansi a \\} Priya \\{ b\\~c\\_d\\-e'), 'a } Priya { b c-de');
});

test('deleted text and the writer of a note stay out of OpenDocument text, and Word keeps its fixed hyphens', async () => {
  const words = 'This sentence is only here so that the document has enough text.';
  const { text, about } = await read('notes.odt', zip({ 'content.xml': `<office:body><office:text><text:tracked-changes><text:deletion><text:p>Old Name</text:p></text:deletion></text:tracked-changes><text:p>${words}<office:annotation><dc:creator>Priya Patel</dc:creator><dc:date>2026</dc:date><text:p>A note</text:p></office:annotation> More.</text:p></office:text></office:body>` }));
  assert.doesNotMatch(text, /Old Name/);
  assert.match(about, /Old Name/);
  assert.doesNotMatch(text, /Priya Patel|2026|A note/);
  assert.match(text, /More\./);
  const word = await read('hyphen.docx', zip({ 'word/document.xml': `<w:document><w:body>${FILLER}<w:p><w:r><w:t>Ada Fen</w:t><w:noBreakHyphen/><w:t>Wick</w:t></w:r></w:p></w:body></w:document>` }));
  assert.match(word.text, /Ada Fen-Wick/);
});

test('what cannot be read with certainty is refused', async () => {
  assert.equal(await refusal('a.png', 'x'), 'type');
  assert.equal(await refusal('a.zip', zip({ 'names.txt': 'Quillon' })), 'type');
  assert.equal(await refusal('a.doc', 'x'), 'type');
  assert.equal(await refusal('a.txt', Buffer.from('Q\0u\0i\0l\0')), 'broken');
  assert.equal(await refusal('scan.pdf', pdf([''])), 'scan');
  assert.equal(await refusal('bad.pdf', 'not a pdf'), 'broken');
  assert.equal(await refusal('bad.docx', 'not a zip'), 'broken');
  assert.equal(await refusal('locked.docx', Buffer.from('d0cf11e0a1b11ae1', 'hex')), 'locked');
  assert.equal(canRead('x.PDF'), true);
});

test('as Markdown, headings, lists and tables are kept', async () => {
  const markdown = { isMarkdown: true };
  const p = (words, about = '') => `<w:p>${about && `<w:pPr>${about}</w:pPr>`}<w:r><w:t>${words}</w:t></w:r></w:p>`;
  const cell = (words) => `<w:tc>${p(words, '<w:pStyle w:val="Titel"/>')}</w:tc>`;
  const word = await read('m.docx', zip({
    'word/document.xml': `<w:document><w:body>${p('Lab report', '<w:pStyle w:val="Titel"/>')}${p('Method', '<w:pStyle w:val="Kop2"/>')}${p('First', '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>')}${p('Second', '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>')}<w:tbl><w:tr>${cell('Name')}${cell('A|B')}</w:tr><w:tr w:rsidR="1">${cell('Bird')}<w:tc><w:p/></w:tc></w:tr></w:tbl>${p('The end of it all.')}</w:body></w:document>`,
    'word/styles.xml': '<w:styles><w:style w:styleId="Titel"><w:name w:val="Title"/></w:style><w:style w:styleId="Kop2"><w:name w:val="heading 2"/></w:style></w:styles>',
    'word/numbering.xml': '<w:numbering><w:abstractNum w:abstractNumId="7"><w:lvl w:ilvl="0"><w:numFmt w:val="decimal"/></w:lvl><w:lvl w:ilvl="1"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="7"/></w:num></w:numbering>',
  }), markdown);
  assert.equal(word.text, '# Lab report\n\n## Method\n\n1. First\n  - Second\n\n| Name | A\\|B |\n| --- | --- |\n| Bird |  |\n\nThe end of it all.');
  const slides = await read('m.pptx', zip({ 'ppt/slides/slide1.xml': '<p:sld><p:sp><p:nvPr><p:ph type="title"/></p:nvPr><a:p><a:r><a:t>Bridges of the world</a:t></a:r></a:p></p:sp><p:sp><p:nvPr><p:ph idx="1"/></p:nvPr><a:p><a:r><a:t>They carry a load</a:t></a:r></a:p><a:p><a:pPr lvl="1"/><a:r><a:t>of cars</a:t></a:r></a:p></p:sp></p:sld>' }), markdown);
  assert.equal(slides.text, '## Bridges of the world\n\n- They carry a load\n  - of cars');
  assert.equal((await read('m.html', '<h1>Lab <b>2</b></h1><ul><li>one</li><li>two</li></ul><table><tr><th>Name</th><th>Mark</th></tr><tr><td><p>Sky<br>Bird</p></td><td>8</td></tr></table>', markdown)).text, '# Lab 2\n\n- one\n- two\n\n| Name | Mark |\n| --- | --- |\n| Sky Bird | 8 |');
  assert.match((await read('m.odt', zip({ 'content.xml': '<office:body><text:h text:style-name="x" text:outline-level="2">Method</text:h><text:list><text:list-item><text:p>one short item</text:p></text:list-item></text:list><table:table><table:table-row><table:table-cell><text:p>Name</text:p></table:table-cell><table:table-cell><text:p>Mark of it</text:p></table:table-cell></table:table-row></table:table></office:body>' }), markdown)).text, /^## Method\n\n- one short item\n\n\| Name \| Mark of it \|\n\| --- \| --- \|$/);
});

test('damaged XML, CRC, missing calculation results, RTF and UTF-16 fail closed', async () => {
  const word = zip({ 'word/document.xml': FILLER });
  word[word.indexOf('PK\x01\x02') + 16] ^= 1;
  for (const [name, bytes] of [
    ['crc.docx', word], ['bad.docx', zip({ 'word/document.xml': '<w:body>' + FILLER })],
    ['bad.xlsx', zip({ 'xl/worksheets/sheet1.xml': '<worksheet><row><c><f>1+1</f></c></row></worksheet>' })],
    ['broken.rtf', '{\\rtf1 not closed'], ['wrong.rtf', 'ordinary prose'], ['bad.txt', Buffer.from([255, 254, 65])],
  ]) assert.equal(await refusal(name, bytes), 'broken');
});

test('excessive aggregate ZIP expansion is refused before inflation', async () => {
  const archive = zip({ 'word/document.xml': FILLER, 'word/header1.xml': FILLER });
  for (let at = 0; (at = archive.indexOf('PK\x01\x02', at)) >= 0; at += 4) archive.writeUInt32LE(70 * 1024 * 1024, at + 24);
  assert.equal(await refusal('expanded.docx', archive), 'large');
});
