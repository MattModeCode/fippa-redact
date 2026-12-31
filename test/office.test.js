'use strict';

// Everyone here is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { redactFiles, readDocument } = require('../lib/index.js');
const { openZip, writeZip } = require('../lib/zip.js');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fippa-office-'));
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
const GONE = /Priya|Patel|Rohan|Gupta|400123456|priya@|secret|hunter/i;
const TYPES = 'application/vnd.openxmlformats-officedocument';
const RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:pic="x" xmlns:wp="y" xmlns:mc="z"';
const relations = (...list) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, outside]) => `<Relationship Id="${id}" Type="${RELATION}/${type}" Target="${target}"${outside ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
const types = (parts) => `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/>${Object.entries(parts).map(([part, type]) => `<Override PartName="/${part}" ContentType="${TYPES}.${type}+xml"/>`).join('')}</Types>`;

const run = async (name, entries) => {
  const folder = path.join(home, path.parse(name).name);
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, name), Buffer.isBuffer(entries) ? entries : writeZip(entries));
  const result = await redactFiles({ inputs: [folder], data: path.join(home, 'data'), format: 'same' });
  const [copy] = fs.readdirSync(result.output);
  return { ...result, copy, file: path.join(result.output, copy) };
};
const everythingIn = (file) => { const zip = openZip(file); try { return Object.fromEntries(zip.names.map((name) => [name, zip.text(name)])); } finally { zip.close(); } };
const p = (...runs) => `<w:p w:rsidR="00AA">${runs.map((words) => `<w:r w:rsidRPr="00BB"><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${words}</w:t></w:r>`).join('')}</w:p>`;
const WORD = {
  '[Content_Types].xml': types({ 'word/document.xml': 'wordprocessingml.document.main', 'word/header1.xml': 'wordprocessingml.header', 'word/comments.xml': 'wordprocessingml.comments', 'word/styles.xml': 'wordprocessingml.styles' }),
  '_rels/.rels': relations(['rId1', 'officeDocument', 'word/document.xml'], ['rId2', 'extended-properties', 'docProps/app.xml']),
  'docProps/core.xml': '<x><dc:creator>Priya Patel</dc:creator></x>',
  'word/_rels/document.xml.rels': relations(['rId1', 'header', 'header1.xml'], ['rId2', 'comments', 'comments.xml'], ['rId3', 'image', 'media/image1.png'], ['rId4', 'hyperlink', 'mailto:priya@x.example', true], ['rId5', 'styles', 'styles.xml']),
  'word/document.xml': `<w:document ${W}><w:body>${p('Report by Pri', 'ya Pa', 'tel and friends &amp; co, number 400 ', '123 456.')}${p('It keeps  its spaces.')}`
    + '<w:p><w:ins w:id="1" w:author="Rohan Gupta" w:date="2026-01-01"><w:r><w:t>Added text.</w:t></w:r></w:ins><w:del w:author="Rohan Gupta"><w:r><w:delText>secret deleted</w:delText></w:r></w:del></w:p>'
    + '<w:p><w:bookmarkStart w:id="0" w:name="Priya"/><w:hyperlink r:id="rId4" w:tooltip="Priya"><w:r><w:t>write to me</w:t></w:r></w:hyperlink><w:r><w:commentReference w:id="0"/></w:r></w:p>'
    + '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> AUTHOR Rohan Gupta </w:instrText></w:r><w:r><w:t>field result</w:t></w:r></w:p>'
    + '<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Priya" descr="Photo of Priya Patel"/><a:graphic><pic:pic><a:blip r:embed="rId3"/></pic:pic></a:graphic></wp:inline></w:drawing></w:r></w:p>'
    + '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:body></w:document>',
  'word/header1.xml': `<w:hdr ${W}>${p('Rohan Gupta')}</w:hdr>`,
  'word/styles.xml': `<w:styles ${W}><w:style w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`,
  'word/comments.xml': `<w:comments ${W}><w:comment w:id="0" w:author="Priya Patel">${p('A comment by Priya Patel')}</w:comment></w:comments>`,
  'word/media/image1.png': 'secret picture', 'customXml/item1.xml': '<x>secret</x>', 'word/vbaProject.bin': 'secret',
};

test('Word: a copy keeps its look and its type, and nothing hidden stays inside', async () => {
  const { copy, file, converted } = await run('word.docx', WORD);
  assert.equal(copy, 'word.docx');
  assert.deepEqual(converted, []);
  const parts = everythingIn(file);
  assert.deepEqual(Object.keys(parts).sort(), ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/header1.xml', 'word/settings.xml', 'word/styles.xml']);
  assert.doesNotMatch(JSON.stringify(parts), GONE);
  assert.doesNotMatch(JSON.stringify(parts), /w:rsid|w:author|commentReference|descr=/);
  const { text } = await readDocument(file);
  assert.match(text, /^Report by \[Person 1\] and friends & co, number \[Student number 1\]\.\nIt keeps {2}its spaces\.\nAdded text\.\nwrite to me\nfield result/);
  assert.match(text, /\[Person 2\]$/);
  assert.match(parts['word/document.xml'], /<w:rPr><w:b\/><\/w:rPr><w:t xml:space="preserve">Report by \[Person 1\]<\/w:t>/);
});

test('PowerPoint: slides, notes and tables stay, and charts and pictures do not', async () => {
  const say = (words, place = '') => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title of Priya"/><p:nvPr>${place}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${words}</a:t></a:r></a:p></p:txBody></p:sp>`;
  const { copy, file } = await run('deck.pptx', {
    '[Content_Types].xml': types({ 'ppt/presentation.xml': 'presentationml.presentation.main', 'ppt/slides/slide1.xml': 'presentationml.slide', 'ppt/notesSlides/notesSlide1.xml': 'presentationml.notesSlide', 'ppt/slideLayouts/slideLayout1.xml': 'presentationml.slideLayout' }),
    '_rels/.rels': relations(['rId1', 'officeDocument', 'ppt/presentation.xml']),
    'ppt/presentation.xml': `<p:presentation ${W}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': relations(['rId1', 'slide', 'slides/slide1.xml'], ['rId2', 'commentAuthors', 'commentAuthors.xml']),
    'ppt/slides/slide1.xml': `<p:sld ${W}><p:cSld><p:spTree>${say('Bridges by Priya Patel in 2026', '<p:ph type="title"/>')}<p:pic><p:nvPicPr><p:cNvPr id="3" name="x" descr="Priya"/></p:nvPicPr><p:blipFill><a:blip r:embed="rId3"/></p:blipFill></p:pic><p:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rId4"/></a:graphicData></a:graphic></p:graphicFrame><p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Rohan Gupta</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame></p:spTree></p:cSld></p:sld>`,
    'ppt/slides/_rels/slide1.xml.rels': relations(['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'notesSlide', '../notesSlides/notesSlide1.xml'], ['rId3', 'image', '../media/image1.png'], ['rId4', 'chart', '../charts/chart1.xml']),
    'ppt/slideLayouts/slideLayout1.xml': `<p:sldLayout ${W}>${say('Click to edit')}${say('Made by Priya Patel')}</p:sldLayout>`,
    'ppt/notesSlides/notesSlide1.xml': `<p:notes ${W}>${say('Ask Rohan Gupta')}</p:notes>`,
    'ppt/charts/chart1.xml': '<c:chart><a:t>Marks of Priya Patel</a:t></c:chart>', 'ppt/commentAuthors.xml': '<x name="Priya Patel"/>',
  });
  assert.equal(copy, 'deck.pptx');
  const parts = everythingIn(file);
  assert.doesNotMatch(JSON.stringify(parts), GONE);
  assert.match(parts['ppt/slides/slide1.xml'], /Bridges by \[Person 1\][\s\S]*<a:tbl>[\s\S]*\[Person 2\]/);
  assert.match(parts['ppt/slideLayouts/slideLayout1.xml'], /Click to edit/);
  assert.equal(Object.keys(parts).some((name) => /chart|comment/.test(name)), false);
});

const SHEET = (rows) => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols><col min="1" max="1" width="30"/></cols><sheetData>${rows}</sheetData><hyperlinks><hyperlink ref="A1" r:id="rId9" display="Priya"/></hyperlinks><headerFooter><oddHeader>Priya Patel</oddHeader></headerFooter></worksheet>`;
const EXCEL = {
  '[Content_Types].xml': types({ 'xl/workbook.xml': 'spreadsheetml.sheet.main', 'xl/worksheets/sheet1.xml': 'spreadsheetml.worksheet', 'xl/worksheets/sheet2.xml': 'spreadsheetml.worksheet' }),
  '_rels/.rels': relations(['rId1', 'officeDocument', 'xl/workbook.xml']),
  'xl/workbook.xml': `<workbook><sheets><sheet name="Priya Patel" sheetId="4" r:id="rId2"/><sheet name="Totals" sheetId="9" state="hidden" r:id="rId1"/></sheets><definedNames><definedName name="Priya">1</definedName></definedNames></workbook>`,
  'xl/_rels/workbook.xml.rels': relations(['rId1', 'worksheet', 'worksheets/sheet2.xml'], ['rId2', 'worksheet', 'worksheets/sheet1.xml'], ['rId3', 'sharedStrings', 'sharedStrings.xml']),
  'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>Student ID</t></si><si><r><t>Priya </t></r><r><t>Patel</t></r></si><si><t>Rohan Gupta, never used</t></si><si><t>Notes &amp; more</t></si></sst>',
  'xl/worksheets/sheet1.xml': SHEET('<row r="1" spans="1:3" x14ac:dyDescent="0.2"><c r="A1" t="s" s="1"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>4</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>4.00123456E8</v></c><c r="C2"><f>1+1</f><v>2</v></c></row>'),
  'xl/worksheets/sheet2.xml': SHEET('<row r="1"><c r="A1" t="str"><f>"Priya"&amp;" Patel"</f><v>Priya Patel</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Total</t></is></c><c r="B2"><v>88</v></c></row>'),
  'xl/comments1.xml': '<comments><comment><text><t>Ask Rohan Gupta</t></text></comment></comments>',
};

test('Excel: cells keep their place and look, and numbers stay numbers', async () => {
  const { copy, file } = await run('marks.xlsx', EXCEL);
  assert.equal(copy, 'marks.xlsx');
  const parts = everythingIn(file);
  assert.doesNotMatch(JSON.stringify(parts), GONE);
  assert.match(parts['xl/workbook.xml'], /name="Sheet 1" sheetId="1" r:id="rId2".*name="Totals" sheetId="2" state="hidden"/);
  const first = parts['xl/worksheets/sheet1.xml'];
  assert.match(first, /<cols><col min="1"[\s\S]*<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Name</);
  assert.match(first, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">\[Person 1\]<[\s\S]*<c r="B2" t="inlineStr">.*\[Student number 1\][\s\S]*<c r="C2"><v>2<\/v><\/c>/);
  assert.match(first, /Notes &amp; more/);
  assert.match(parts['xl/worksheets/sheet2.xml'], /\[Person 1\][\s\S]*<c r="B2"><v>88<\/v><\/c>/);
});

test('what cannot be given back safely in its own type becomes Markdown, and is reported', async () => {
  const paper = await run('paper.rtf', Buffer.from('{\\rtf1 Rohan Gupta wrote this report about the bridge in March}'));
  assert.equal(paper.copy, 'paper.rtf.md');
  assert.equal(paper.converted.length, 1);
  // A style named after someone, and a part with text that the reader cannot line up.
  for (const [name, change] of [['style.docx', { 'word/styles.xml': `<w:styles ${W}><w:style><w:name w:val="Priya Patel"/></w:style></w:styles>` }], ['cdata.docx', { 'word/header1.xml': `<w:hdr ${W}><w:p><w:r><w:t><![CDATA[Priya Patel]]></w:t></w:r></w:p></w:hdr>` }]]) {
    const { copy, file, converted } = await run(name, { ...WORD, ...change });
    assert.equal(copy, `${name}.md`);
    assert.equal(converted.length, 1);
    assert.doesNotMatch(fs.readFileSync(file, 'utf8'), GONE);
  }
});

test('reused and numeric style attributes cannot carry private data through a Word rebuild', async () => {
  for (const [i, detail] of ['unit17@example.invalid', '400123456'].entries()) {
    const result = await run('private' + i + '.docx', {
      ...WORD,
      'word/document.xml': WORD['word/document.xml'].replace('<w:body>', '<w:body>' + p(detail)),
      'word/styles.xml': WORD['word/styles.xml'].replace('w:val="Normal"', 'w:val="' + detail + '"'),
    });
    assert.match(result.copy, /\.md$/);
    assert.ok(!fs.readFileSync(result.file, 'utf8').includes(detail));
  }
});

test('a formula never survives a workbook rebuild, even with a neutral sheet name', async () => {
  const result = await run('calculated.xlsx', {
    ...EXCEL,
    'xl/workbook.xml': EXCEL['xl/workbook.xml'].replace('Priya Patel', 'Sheet two'),
    'xl/worksheets/sheet1.xml': EXCEL['xl/worksheets/sheet1.xml'].replace('1+1', '400123456-400123454'),
  });
  assert.equal(result.copy, 'calculated.xlsx');
  const sheet = everythingIn(result.file)['xl/worksheets/sheet1.xml'];
  assert.doesNotMatch(sheet, /<f>|400123456/);
  assert.match(sheet, /<v>2<\/v>/);
});
