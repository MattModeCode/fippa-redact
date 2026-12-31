'use strict';

// Gives a Word, PowerPoint or Excel file back in its own type. The file is built anew from the few parts that are known
// to be needed, so whatever else was inside stays behind: comments, authors, tracked changes, pictures, charts, links,
// macros and attached files. What cannot be done with certainty is refused as "unsafe".
const { Unreadable, decode, partsOf, readSheetCells } = require('./read.js');
const { openZip, writeZip } = require('./zip.js');
const { tidy } = require('./redact.js');

const unsafe = () => new Unreadable('unsafe');
const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
const extensionOf = (file) => /\.\w+$/.exec(file.toLowerCase())[0];
const TYPE_OF = { '.docx': '.docx', '.docm': '.docx', '.dotx': '.docx', '.pptx': '.pptx', '.pptm': '.pptx', '.ppsx': '.pptx', '.xlsx': '.xlsx', '.xlsm': '.xlsx' };
const typeKept = (file) => { const type = /\.\w+$/.exec(file.toLowerCase())?.[0]; return type === '.pdf' ? type : TYPE_OF[type] || ''; };

const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const DOCUMENT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const MAIN_TYPE = Object.fromEntries([['.docx', 'wordprocessingml.document'], ['.pptx', 'presentationml.presentation'], ['.xlsx', 'spreadsheetml.sheet']].map(([type, name]) => [type, `application/vnd.openxmlformats-officedocument.${name}.main+xml`]));
const KEPT_PARTS = {
  '.docx': /\/(?:document|header|footer|footnotes|endnotes|styles|numbering|fontTable|theme)\d*\.xml$/,
  '.pptx': /\/(?:presentation|tableStyles)\.xml$|\/(?:slides|slideLayouts|slideMasters|notesSlides|notesMasters|theme)\/[^/]+\.xml$/,
  '.xlsx': /\/(?:styles|theme\d*)\.xml$/,
};

const words = (text) => new Set(text.split(/\s+/));
// Left out with everything inside them.
const DROPPED = words(`w:del w:moveFrom w:delText w:instrText w:delInstrText w:fldChar w:sdtPr w:sdtEndPr w:smartTagPr w:customXmlPr w:object w:control w:altChunk w:subDoc w:attachedTemplate w:docVars
  w:commentRangeStart w:commentRangeEnd w:commentReference w:annotationRef w:bookmarkStart w:bookmarkEnd w:permStart w:permEnd w:proofErr w:moveFromRangeStart w:moveFromRangeEnd w:moveToRangeStart w:moveToRangeEnd
  w:rPrChange w:pPrChange w:sectPrChange w:tblPrChange w:tblPrExChange w:trPrChange w:tcPrChange w:tblGridChange w:numberingChange w:cellIns w:cellDel w:cellMerge w:embedRegular w:embedBold w:embedItalic w:embedBoldItalic
  mc:Fallback a:blip a:buBlip a:hlinkClick a:hlinkHover a:hlinkMouseOver a:extLst p:extLst a:snd v:imagedata v:textpath o:OLEObject o:signatureline pic:pic p:pic p:contentPart p:timing p:transition p:custDataLst p:custShowLst p:embeddedFontLst p:handoutMasterIdLst p:modifyVerifier p:oleObj p:controls`);
// The tags go and what is inside them stays.
const UNWRAPPED = words('w:ins w:moveTo w:hyperlink w:fldSimple w:smartTag w:customXml w:sdt w:sdtContent mc:AlternateContent mc:Choice');
const TEXT_IN = words('w:t m:t a:t');
const SAFE_TEXT = /^(?:[\s\d.-]*|left|right|center|top|bottom|inside|outside)$/;
const SAID_ASIDE = /\s(?:descr|title|alt|string|o:title|o:href|href|w:author|w:initials|w:date|w:rsid\w*|w14:paraId|w14:textId|w15:\w+|w:tooltip)=(?:"[^"]*"|'[^']*')/g;
const TAG = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>|[^<]+/g;

// asideText: what to do with the text of a part that the rules never saw, such as the layout of a slide.
function clean(xml, asideText = null) {
  if (xml.includes('<![CDATA[') || /<!DOCTYPE/i.test(xml)) throw unsafe();
  const out = ['<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'];
  const open = [];
  let skipped = 0; // how deep inside something that is left out
  let read = 0;
  for (const [token, close, name, attributes, isEmpty] of xml.replace(/^\ufeff/, '').matchAll(TAG)) {
    read += token.length;
    if (!name) {
      if (token[0] === '<' || skipped) continue;
      const isText = TEXT_IN.has(open.at(-1));
      if (isText) out.push(asideText ? escape(asideText(decode(token))) : token); else if (SAFE_TEXT.test(token)) out.push(token);
      continue;
    }
    if (close) {
      if (open.pop() !== name) throw unsafe();
      if (skipped) { skipped -= 1; continue; }
      if (!UNWRAPPED.has(name)) out.push(`</${name}>`);
      continue;
    }
    if (!isEmpty) open.push(name);
    if (skipped || DROPPED.has(name)) { if (!isEmpty) skipped += 1; continue; }
    if (UNWRAPPED.has(name)) continue;
    let kept = attributes.replace(SAID_ASIDE, '');
    if (/:(?:docPr|cNvPr)$/.test(name)) kept = kept.replace(/\sname="[^"]*"/, ' name="Item"');
    out.push(`<${name}${kept}${isEmpty}>`);
  }
  if (open.length || read !== xml.replace(/^\ufeff/, '').length) throw unsafe();
  return out.join('');
}

// Puts the labels into the pieces of a file. pieces: { text } in the order the reader read them, and `text`, `spans` what it
// made of them. The two differ only in spaces, so the letters are matched one to one. Gives the new text of each piece.
function relabel(pieces, text, spans) {
  const letters = [];
  const units = pieces.map((piece) => (piece.text.match(/[\s\S]/gu) || []).map((unit) => {
    const known = /^[!-~]$/.test(unit) ? unit : tidy(unit).replace(/\s+/g, '');
    const first = letters.length;
    letters.push(...known);
    return { unit, first, last: letters.length - 1 };
  }));
  const places = [];
  let index = 0;
  for (const one of text) { if (!/\s/.test(one)) { if (letters[places.length] !== one) throw unsafe(); places.push(index); } index += one.length; }
  if (places.length !== letters.length) throw unsafe();
  const spanAt = new Int32Array(places.length + 1).fill(-1);
  let at = 0;
  for (const [number, { start, end }] of spans.entries()) {
    while (at < places.length && places[at] < start) at += 1;
    for (; at < places.length && places[at] < end; at += 1) spanAt[at] = number;
  }
  let before = -1; // the last letter
  return units.map((list) => list.map(({ unit, first, last }) => {
    const span = last < first ? -1 : spanAt[first];
    const isInside = before >= 0 && spanAt[before] >= 0 && spanAt[before] === spanAt[last < first ? before + 1 : first];
    if (last >= first) before = last;
    return isInside ? '' : span < 0 ? unit : spans[span].label;
  }).join(''));
}

function relationsOf(zip, part) {
  const [, folder, name] = /^(.*\/)?([^/]*)$/.exec(part);
  return [...zip.text(`${folder || ''}_rels/${name}.rels`).matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => {
    const read = (key) => decode(new RegExp(`\\b${key}="([^"]*)"`).exec(tag)?.[1] || '');
    const target = read('Target');
    return { id: read('Id'), type: read('Type'), target, isOutside: read('TargetMode') === 'External', part: target.startsWith('/') ? target.slice(1) : new URL(target.replace(/^[a-z]+:.*/i, ''), `file:///${folder || ''}`).pathname.slice(1) };
  });
}
const relationsXml = (relations) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="${PACKAGE}/relationships">${relations.map(({ id, type, target }) => `<Relationship Id="${escape(id)}" Type="${escape(type)}" Target="${escape(target)}"/>`).join('')}</Relationships>`;
const relsName = (part) => part.replace(/([^/]+)$/, '_rels/$1.rels');

function wordsAndSlides(zip, kind, main, text, spans, asideText) {
  // Every run of text the reader saw, also in parts that are not kept.
  const pieces = partsOf(zip, kind).flatMap(({ name, xml }) => [...xml.matchAll(/<(w|m|a):t(?:\s[^>]*)?>([^<]*)<\/\1:t>/g)].filter(([, prefix]) => (kind === '.docx' ? prefix !== 'a' : prefix !== 'w')).map((match) => ({ part: name, start: match.index + match[0].indexOf('>') + 1, end: match.index + match[0].lastIndexOf('<'), text: decode(match[2]) })));
  const fresh = relabel(pieces, text, spans);
  const changes = Map.groupBy(pieces.map((piece, i) => ({ ...piece, fresh: fresh[i] })), ({ part }) => part);
  const files = {};
  const queue = [main];
  while (queue.length) {
    const part = queue.pop();
    if (files[part] !== undefined) continue;
    let xml = zip.text(part);
    if (!xml) throw unsafe();
    const own = changes.get(part);
    for (const { start, end, fresh: words } of (own || []).toReversed()) xml = xml.slice(0, start) + escape(words) + xml.slice(end);
    // Only a table is kept of the things a slide can frame. Charts and diagrams keep their words in files of their own.
    if (kind === '.pptx') xml = xml.replace(/<p:graphicFrame\b[\s\S]*?<\/p:graphicFrame>/g, (frame) => (frame.includes('<a:tbl>') ? frame : ''));
    else xml = xml.replace(/<w:drawing>(?:(?!<w:drawing>)[\s\S])*?<\/w:drawing>/g, (drawing) => (drawing.includes('<w:txbxContent') ? drawing : ''));
    files[part] = clean(xml, own || partsOf(zip, kind).some(({ name }) => name === part) ? null : asideText);
    const relations = relationsOf(zip, part).filter((one) => !one.isOutside && KEPT_PARTS[kind].test(`/${one.part}`) && zip.names.includes(one.part) && files[part].includes(`"${one.id}"`) || (!one.isOutside && /\/(?:styles|numbering|fontTable|theme|tableStyles|slideLayout|slideMaster|notesMaster|slide|notesSlide)$/.test(one.type) && KEPT_PARTS[kind].test(`/${one.part}`) && zip.names.includes(one.part)));
    if (relations.length) files[relsName(part)] = relationsXml(relations);
    const known = new Set(relations.map(({ id }) => id));
    if ([...files[part].matchAll(/\sr:\w+="([^"]+)"/g)].some(([, id]) => !known.has(id))) throw unsafe();
    queue.push(...relations.map((one) => one.part));
  }
  if (kind === '.docx') {
    // Without this, Word lays the page out as an old version would.
    const settings = main.replace(/[^/]+$/, 'settings.xml');
    files[settings] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${/<w:evenAndOddHeaders\/>/.test(zip.text(settings)) ? '<w:evenAndOddHeaders/>' : ''}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
    const relation = `<Relationship Id="settings" Type="${DOCUMENT}/settings" Target="settings.xml"/></Relationships>`;
    files[relsName(main)] = (files[relsName(main)] || relationsXml([])).replace('</Relationships>', relation);
  }
  return files;
}

const SHEET_PARTS = ['sheetFormatPr', 'cols', 'sheetData', 'mergeCells', 'pageMargins'];
function sheets(zip, main, text, spans, isPersonal) {
  const read = readSheetCells(zip);
  const cells = read.sheets.flatMap(({ rows }) => rows.flatMap((row) => row.cells));
  const notes = read.notes.map((note) => ({ text: note }));
  const fresh = relabel([...cells, ...notes], text, spans);
  cells.forEach((cell, i) => { cell.fresh = fresh[i]; });
  const relations = relationsOf(zip, main);
  const book = zip.text(main);
  const files = {};
  const kept = relations.filter((one) => !one.isOutside && KEPT_PARTS['.xlsx'].test(`/${one.part}`) && zip.names.includes(one.part));
  for (const one of kept) files[one.part] = clean(zip.text(one.part).replace(/<(\w*:?)extLst\b[\s\S]*?<\/\1extLst>/g, ''));
  const listed = [];
  let isRenamed = false;
  for (const [, attributes] of book.matchAll(/<sheet\b([^>]*?)\/?>/g)) {
    const of = (key) => decode(new RegExp(`(?:^|\\s)${key}="([^"]*)"`).exec(attributes)?.[1] || '');
    const relation = relations.find(({ id }) => id === of('r:id'));
    const sheet = read.sheets.find(({ name }) => name === relation?.part);
    if (!sheet) continue; // a chart on a sheet of its own
    const number = listed.length + 1;
    const isSafe = !isPersonal(of('name'));
    isRenamed ||= !isSafe;
    listed.push({ sheet, relation, xml: `<sheet name="${escape(isSafe ? of('name') : `Sheet ${number}`)}" sheetId="${number}"${of('state') ? ` state="${escape(of('state'))}"` : ''} r:id="${escape(relation.id)}"/>` });
  }
  if (!listed.length || listed.length !== read.sheets.length) throw unsafe();
  for (const { sheet, relation } of listed) {
    const rows = sheet.rows.map((row) => `<row${row.attributes.replace(/\s[\w]+:\w+="[^"]*"/g, '')}>${row.cells.map(({ attributes, inside, type, text: before, fresh: after }) => {
      const about = attributes.replace(/\s(?:t|cm|vm|ph)="[^"]*"/g, '');
      if (after === before && !['s', 'inlineStr', 'str'].includes(type)) {
        // A formula can hold words, and point into other files.
        const formula = /<f>([^<]*)<\/f>/.exec(inside)?.[1];
        const value = /<v>[^<]*<\/v>/.exec(inside)?.[0] || '';
        return value ? `<c${about}${type ? ` t="${type}"` : ''}>${formula && !isRenamed && !/["'[!]|&quot;|&apos;/.test(formula) ? `<f>${formula}</f>` : ''}${value}</c>` : `<c${about}/>`;
      }
      return after ? `<c${about} t="inlineStr"><is><t xml:space="preserve">${escape(after)}</t></is></c>` : `<c${about}/>`;
    }).join('')}</row>`).join('');
    const xml = zip.text(relation.part);
    const body = SHEET_PARTS.map((name) => (name === 'sheetData' ? `<sheetData>${rows}</sheetData>` : new RegExp(`<${name}\\b(?:[^>]*/>|[\\s\\S]*?</${name}>)`).exec(xml)?.[0].replace(/\s[\w]+:\w+="[^"]*"/g, '') || '')).join('');
    files[relation.part] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="${SHEET}">${body}</worksheet>`;
  }
  files[main] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="${SHEET}" xmlns:r="${DOCUMENT}">${/\bdate1904="(?:1|true)"/.test(book) ? '<workbookPr date1904="1"/>' : ''}<sheets>${listed.map(({ xml }) => xml).join('')}</sheets></workbook>`;
  files[relsName(main)] = relationsXml([...kept, ...listed.map(({ relation }) => relation)]);
  return files;
}

// The bytes of a copy of `file` in its own type. text and spans: what the reader gave and what to put in it, as
// { start, end, label }. isPersonal(text): whether something anywhere else in the file must not be passed on.
function rebuild(file, text, spans, isPersonal) {
  const kind = TYPE_OF[extensionOf(file)];
  const zip = openZip(file);
  try {
    const main = relationsOf(zip, '').find(({ type }) => /\/officeDocument$/.test(type));
    if (!main) throw unsafe();
    const files = kind === '.xlsx' ? sheets(zip, main.part, text, spans, isPersonal) : wordsAndSlides(zip, kind, main.part, text, spans, (words) => (isPersonal(words) ? '' : words));
    const types = zip.text('[Content_Types].xml');
    const typeOf = (part) => (part === main.part ? MAIN_TYPE[kind] : /\/settings\.xml$/.test(part) ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml' : [...types.matchAll(/<Override\b[^>]*>/g)].find(([tag]) => decode(/PartName="([^"]*)"/.exec(tag)?.[1] || '') === `/${part}`)?.[0].match(/ContentType="([^"]*)"/)?.[1]);
    const parts = Object.keys(files).filter((name) => !name.endsWith('.rels'));
    if (parts.some((part) => !typeOf(part))) throw unsafe();
    // Nothing that was hidden may stand in an attribute either, such as the name of a style.
    for (const part of parts) if (isPersonal([...files[part].matchAll(/="([^"]*)"/g)].map(([, value]) => decode(value)).filter((value) => /\p{L}/u.test(value)).join('\n'), true)) throw unsafe();
    return writeZip({
      '[Content_Types].xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${parts.map((part) => `<Override PartName="/${escape(part)}" ContentType="${typeOf(part)}"/>`).join('')}</Types>`,
      '_rels/.rels': relationsXml([{ id: 'rId1', type: `${DOCUMENT}/officeDocument`, target: main.part }]),
      ...files,
    });
  } catch (error) { throw error instanceof Unreadable ? error : unsafe(); } finally { zip.close(); }
}

module.exports = { rebuild, relabel, typeKept };
