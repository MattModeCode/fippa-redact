'use strict';

// Headings, lists and tables as Markdown. The readers put marks no document has around them (`mark` and ROW), and
// `finish` turns those into Markdown once the text is in lines. Bold and italic are left out on purpose: "**Pri**ya" would
// hide a name from the rules.
const ROW = '\u0002';
const MARKS = /\u0003[^\u0004]*\u0004/g;
const mark = (text) => `\u0003${text}\u0004`;
const attributeOf = (xml, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(xml)?.[1];
const heading = (level) => mark(`${'#'.repeat(Math.min(Math.max(level, 1), 6))} `);
const item = (level, isNumbered = false) => mark(`${'  '.repeat(Math.min(level, 8))}${isNumbered ? '1.' : '-'} `);

function finish(text) {
  const out = [];
  let table = [];
  const endTable = () => {
    const width = Math.max(0, ...table.map((cells) => cells.length));
    const line = (cells) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
    if (table.length) out.push('', line(table[0]), `|${' --- |'.repeat(width)}`, ...table.slice(1).map(line), '');
    table = [];
  };
  for (const line of text.split('\n')) {
    if (line.startsWith(ROW)) { table.push(line.replaceAll(ROW, '').replace(MARKS, '').split('\t').map((cell) => cell.trim().replaceAll('|', '\\|'))); continue; }
    if (!line.replace(MARKS, '').trim()) { if (!table.length) out.push(''); continue; }
    endTable();
    // A mark in the middle of a line stands for nothing.
    const [first = ''] = /^\s*(?:\u0003[^\u0004]*\u0004)?/.exec(line);
    const isHeading = first.includes('#');
    const words = line.slice(first.length).replace(MARKS, '').replaceAll(ROW, '');
    if (isHeading) { out.push('', `${first.trim().slice(1, -1)}${words.trim()}`, ''); continue; }
    // The items of one list stay together.
    if (first.includes('\u0003') && out.at(-1) === '' && /^\s*(?:-|1\.) /.test(out.at(-2) ?? '')) out.pop();
    out.push(first.replace(/[\u0003\u0004]/g, '') + words);
  }
  endTable();
  return out.join('\n');
}

// What the paragraph styles and list numbers of a Word document mean.
function wordMarks(zip) {
  const levels = new Map();
  const lists = new Map();
  for (const [style] of zip.text('word/styles.xml').matchAll(/<w:style\b[\s\S]*?<\/w:style>/g)) {
    const id = attributeOf(style, 'w:styleId');
    const name = attributeOf(/<w:name\b[^>]*>/.exec(style)?.[0] || '', 'w:val') || '';
    const outline = /<w:outlineLvl w:val="(\d)"/.exec(style)?.[1];
    if (/^title$/i.test(name)) levels.set(id, 1); else if (/^heading \d$/i.test(name)) levels.set(id, Number(name.at(-1))); else if (outline && outline < 9) levels.set(id, Number(outline) + 1);
    if (/^list (?:bullet|number)/i.test(name)) lists.set(id, /number/i.test(name));
  }
  const numbering = zip.text('word/numbering.xml');
  const isNumbered = new Map();
  for (const [abstract] of numbering.matchAll(/<w:abstractNum\b[\s\S]*?<\/w:abstractNum>/g)) for (const [level] of abstract.matchAll(/<w:lvl\b[\s\S]*?<\/w:lvl>/g)) isNumbered.set(`${attributeOf(abstract, 'w:abstractNumId')} ${attributeOf(level, 'w:ilvl')}`, !/<w:numFmt w:val="(?:bullet|none)"/.test(level));
  const abstractOf = new Map([...numbering.matchAll(/<w:num\b[^>]*w:numId="(\d+)"[^>]*>\s*<w:abstractNumId w:val="(\d+)"/g)].map(([, id, abstract]) => [id, abstract]));
  return (xml) => xml.replace(/<w:tr(?:\s[^>]*)?>/g, `$&<w:t>${ROW}</w:t>`).replace(/<w:p(?:\s[^>]*)?>\s*<w:pPr>([\s\S]*?)<\/w:pPr>/g, (whole, about) => {
    const style = /<w:pStyle w:val="([^"]*)"/.exec(about)?.[1];
    const level = levels.get(style) || Number(/^Heading(\d)$/i.exec(style || '')?.[1]) || 0;
    const number = /<w:numId w:val="(\d+)"/.exec(about)?.[1];
    const depth = Number(/<w:ilvl w:val="(\d+)"/.exec(about)?.[1] || 0);
    const sign = level ? heading(level) : number && number !== '0' ? item(depth, isNumbered.get(`${abstractOf.get(number)} ${depth}`)) : lists.has(style) ? item(0, lists.get(style)) : '';
    return sign ? `${whole}<w:t>${sign}</w:t>` : whole;
  });
}

const slideMarks = (xml) => xml.replace(/<a:tr(?:\s[^>]*)?>/g, `$&<a:t>${ROW}</a:t>`).replace(/<p:sp\b[\s\S]*?<\/p:sp>/g, (shape) => {
  const place = /<p:ph\b[^>]*>/.exec(shape)?.[0];
  if (!place || /type="(?:sldNum|dt|ftr|hdr)"/.test(place)) return shape;
  const isTitle = /type="(?:title|ctrTitle)"/.test(place);
  return shape.replace(/<a:p(?:\s[^>]*)?>(?:\s*<a:pPr\b([^>]*)>)?/g, (whole, about = '') => (whole.endsWith('/>') && !about ? whole : `${whole}<a:t>${isTitle ? heading(2) : /type="subTitle"/.test(place) ? '' : item(Number(attributeOf(about, 'lvl') || 0))}</a:t>`));
});

const openDocumentMarks = (xml) => xml.replace(/<table:table-row\b[^>]*>/g, `$&${ROW}`)
  .replace(/<text:h\b[^>]*(?<!\/)>/g, (tag) => tag + heading(Number(attributeOf(tag, 'text:outline-level') || 1)))
  .replace(/<text:list-item\b[^>]*>\s*<text:p\b[^>]*(?<!\/)>/g, `$&${item(0)}`);

const htmlMarks = (html, markdown = true) => (markdown ? html.replace(/<h([1-6])\b[^>]*>/gi, (tag, level) => `<p>${heading(Number(level))}`).replace(/<li\b[^>]*>/gi, `\n${item(0)}`) : html)
  .replace(/<\/t[dh]>\s*(?=<t[dh]\b)/gi, '\u0005').replace(/<tr\b[^>]*>/gi, markdown ? `\n${ROW}` : '\n')
  // A paragraph or a line break in a cell must not end the row.
  .replace(/<t[dh]\b[^>]*>((?:(?!<table\b|<t[dh]\b)[\s\S])*?)(?=\u0005|<\/t[dh]>|<\/tr>)/gi, (cell) => cell.replace(/<\/?(?:p|div|br|li|ul|ol)\b[^>]*>|\n/gi, ' '));

// A preview must not fetch a remote image, even through a reference definition.
// Remove image targets, raw embedded HTML and source-level emphasis inside words.
function inertMarkdown(text) {
  return text.replace(/!\[([^\]\n]*)\](?:\s*\((?:[^()]|\([^()]*\))*\)|[ \t]*\[[^\]\n]*\])?/g, '$1')
    .replace(/^ {0,3}\[[^\]\n]+\]:[ \t]*\S+.*$/gm, '')
    .replace(/<(?:img|picture|source|video|audio|link|embed|object|iframe|svg|image|script|style)\b[^>]*>/gi, '')
    .replace(/!\[/g, '[')
    .replace(/(\*{1,3})([\p{L}\p{M}]+)\1/gu, '$2')
    .replace(/(?<=\p{L})\*{1,3}(?=\p{L})/gu, '');
}

module.exports = { inertMarkdown, ROW, finish, wordMarks, slideMarks, openDocumentMarks, htmlMarks };
