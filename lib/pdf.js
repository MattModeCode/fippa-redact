'use strict';

// Gives a PDF back as a PDF that looks the same. Nothing is taken out of the original: a new file is drawn, so there is
// nothing left to find in it. It holds only the outlines of the letters that stay, in fonts made here, and plain lines
// and boxes. Where something was hidden, the rest of its line is laid out again, because the exact place of the letters
// around a gap tells how wide the name in it was (Bland, Iyer and Levchenko, "Story Beyond the Eye", 2023).
const zlib = require('node:zlib');
const { Unreadable, openPdf } = require('./read.js');
const { relabel } = require('./office.js');

const unsafe = () => new Unreadable('unsafe');
const TEXT = 1; const PATH = 2; const IMAGE = 3; const FORM = 5; // kinds of things on a page
const LINE = 0; const CURVE = 1; const MOVE = 2; // parts of an outline
const INVISIBLE = new Set([3, 7]);
const STANDARD = ['Helvetica', 'Times', 'Courier'];
const STYLES = { Helvetica: ['Helvetica', 'Helvetica-Bold', 'Helvetica-Oblique', 'Helvetica-BoldOblique'], Times: ['Times-Roman', 'Times-Bold', 'Times-Italic', 'Times-BoldItalic'], Courier: ['Courier', 'Courier-Bold', 'Courier-Oblique', 'Courier-BoldOblique'] };
const SERIF = /\b(?:cm(?:r|bx|ti|sl|csc)\d|sfrm|lmroman)|times|georgia|garamond|cambria|palatino|minion|serif(?!.*sans)/i;
const NEAR = 1; // points: closer than this counts as lined up
const GRID = 18; // where nothing says how a line was placed, it starts at a multiple of this
const LONG = 24; // a sloping line shorter than this could be part of a signature
const num = (value) => { const text = value.toFixed(3).replace(/\.?0+$/, ''); return text === '-0' ? '0' : text; };

// Short names for the calls into PDFium that are needed here.
function reader(engine) {
  const { module } = engine;
  const at = engine.malloc(64);
  const floats = (count) => { const view = new DataView(module.HEAPU8.buffer, at, 64); return Array.from({ length: count }, (_, i) => view.getFloat32(i * 4, true)); };
  const doubles = (count) => { const view = new DataView(module.HEAPU8.buffer, at, 64); return Array.from({ length: count }, (_, i) => view.getFloat64(i * 8, true)); };
  const integers = (count) => { const view = new DataView(module.HEAPU8.buffer, at, 64); return Array.from({ length: count }, (_, i) => view.getInt32(i * 4, true)); };
  const spots = (count, size) => Array.from({ length: count }, (_, i) => at + i * size);
  const outline = (count, segment) => Array.from({ length: Math.max(0, count) }, (_, i) => { const one = segment(i); module._FPDFPathSegment_GetPoint(one, at, at + 4); return { type: module._FPDFPathSegment_GetType(one), point: floats(2), isClosed: Boolean(module._FPDFPathSegment_GetClose(one)) }; });
  return {
    module,
    nameOf: (font) => { const size = font ? module._FPDFFont_GetBaseFontName(font, 0, 0) : 0; if (!size || size > 1000) return ''; const to = engine.malloc(size); try { module._FPDFFont_GetBaseFontName(font, to, size); return Buffer.from(module.HEAPU8.subarray(to, to + size - 1)).toString('latin1'); } finally { module.wasmExports.free(to); } },
    free: () => module.wasmExports.free(at),
    matrixOf: (object) => (module._FPDFPageObj_GetMatrix(object, at) ? floats(6) : [1, 0, 0, 1, 0, 0]),
    matrixAt: (page, i) => { if (!module._FPDFText_GetMatrix(page, i, at)) throw unsafe(); return floats(6); },
    originAt: (page, i) => { if (!module._FPDFText_GetCharOrigin(page, i, ...spots(2, 8))) throw unsafe(); return doubles(2); },
    boundsOf: (object) => (module._FPDFPageObj_GetBounds(object, ...spots(4, 4)) ? floats(4) : null),
    boxOf: (page, name) => (module[`_FPDFPage_Get${name}Box`](page, ...spots(4, 4)) ? floats(4) : null),
    fillOf: (object) => (module._FPDFPageObj_GetFillColor(object, ...spots(4, 4)) ? integers(4) : [0, 0, 0, 255]),
    strokeOf: (object) => (module._FPDFPageObj_GetStrokeColor(object, ...spots(4, 4)) ? integers(4) : [0, 0, 0, 255]),
    strokeWidthOf: (object) => (module._FPDFPageObj_GetStrokeWidth(object, at) ? floats(1)[0] : 1),
    drawModeOf: (object) => (module._FPDFPath_GetDrawMode(object, ...spots(2, 4)) ? integers(2) : [0, 0]),
    advanceOf: (font, letter) => (module._FPDFFont_GetGlyphWidth(font, letter, 1000, at) ? floats(1)[0] : 0),
    pathOf: (object) => outline(module._FPDFPath_CountSegments(object), (i) => module._FPDFPath_GetPathSegment(object, i)),
    glyphOf: (font, letter) => { const path = module._FPDFFont_GetGlyphPath(font, letter, 1000); return path ? outline(module._FPDFGlyphPath_CountGlyphSegments(path), (i) => module._FPDFGlyphPath_GetGlyphPathSegment(path, i)).map((one) => ({ ...one, point: one.point.map((value) => Math.round(value * 1e4) / 10) })) : []; }, // PDFium gives a part of the letter size
  };
}

const times = ([a, b, c, d, e, f], [g, h, i, j, k, l]) => [a * g + b * i, a * h + b * j, c * g + d * i, c * h + d * j, e * g + f * i + k, e * h + f * j + l];
const apply = ([a, b, c, d, e, f], [x, y]) => [a * x + c * y + e, b * x + d * y + f];

// What a letter looks like, as a grid of what is inside it, for comparing it with a letter of a standard font.
const CELLS = 12;
const LEEWAY = 14; // how much further a letter may be from itself than from the nearest other one
function pictureOf(outline) {
  const loops = [];
  for (let i = 0; i < outline.length; i += 1) {
    const { type, point } = outline[i];
    if (type === MOVE) loops.push([point]);
    else if (type === CURVE) {
      const loop = loops.at(-1); const from = loop.at(-1); const [one, two, to] = [0, 1, 2].map((k) => outline[i + k].point);
      for (const t of [0.25, 0.5, 0.75, 1]) loop.push([0, 1].map((k) => (1 - t) ** 3 * from[k] + 3 * (1 - t) ** 2 * t * one[k] + 3 * (1 - t) * t * t * two[k] + t ** 3 * to[k]));
      i += 2;
    } else loops.at(-1).push(point);
  }
  const points = loops.flat();
  if (points.length < 3) return null;
  const [left, right, low, high] = [Math.min(...points.map(([x]) => x)), Math.max(...points.map(([x]) => x)), Math.min(...points.map(([, y]) => y)), Math.max(...points.map(([, y]) => y))];
  const cells = [];
  for (let row = 0; row < CELLS; row += 1) for (let column = 0; column < CELLS; column += 1) {
    const x = left + (column + 0.5) / CELLS * (right - left); const y = low + (row + 0.5) / CELLS * (high - low);
    let winding = 0;
    for (const loop of loops) for (let i = 0; i < loop.length; i += 1) {
      const [ax, ay] = loop[i]; const [bx, by] = loop[(i + 1) % loop.length];
      if ((ay <= y) !== (by <= y) && ax + (y - ay) / (by - ay) * (bx - ax) > x) winding += by > ay ? 1 : -1;
    }
    cells.push(winding ? 1 : 0);
  }
  return { cells, shape: Math.atan2(high - low, right - left) };
}
const LETTERS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
const JOINED = { ff: '\ufb00', fi: '\ufb01', fl: '\ufb02', ffi: '\ufb03', ffl: '\ufb04' };
const alike = (letter) => ({ I: 'l', 1: 'l', i: 'l', j: 'l', 0: 'o' }[letter] || letter.toLowerCase());
const distance = (a, b) => a.cells.reduce((sum, cell, i) => sum + (cell !== b.cells[i]), 0) + 60 * Math.abs(a.shape - b.shape);

// The letters used in the copy, in fonts that hold nothing else. A letter is known by its outline, so nothing about the
// fonts of the original comes along, not even their names.
function createFonts(read, documentHandle, standardFonts) {
  const { module } = read;
  const byLook = new Map(); // every glyph of the copy, by letter and outline
  let glyphs = new Map(); // of the page at hand: PDFium may use the address of a font again on the next page
  let trusted = new Map();
  let used = new Map();
  const standard = (name) => { if (!standardFonts.has(name)) { const text = Buffer.from(`${name}\0`, 'latin1'); const at = module.wasmExports.malloc(text.length); module.HEAPU8.set(text, at); standardFonts.set(name, module._FPDFText_LoadStandardFont(documentHandle, at)); module.wasmExports.free(at); } return standardFonts.get(name); };
  let samples = null;
  const sampled = () => { samples ||= STANDARD.flatMap((family) => STYLES[family]).flatMap((name) => LETTERS.map((letter) => ({ kind: alike(letter), picture: pictureOf(read.glyphOf(standard(name), letter.codePointAt(0))) })).filter(({ picture }) => picture)); return samples; };
  const looksRight = new Map();
  function isItself(letter, outline) {
    const key = `${letter}${JSON.stringify(outline)}`;
    if (!looksRight.has(key)) {
      const picture = pictureOf(outline);
      let best = Infinity; let own = Infinity;
      if (picture) for (const one of sampled()) { const far = distance(picture, one.picture); best = Math.min(best, far); if (one.kind === alike(letter)) own = Math.min(own, far); }
      looksRight.set(key, own < Infinity && own <= best + LEEWAY);
    }
    return looksRight.get(key);
  }
  // The outline of a letter in a font of the original, or nothing when the font does not have it.
  const absent = new Map();
  function outlineIn(font, letter) {
    if (!absent.has(font)) absent.set(font, JSON.stringify(read.glyphOf(font, 0xe5c3)));
    const outline = read.glyphOf(font, letter.codePointAt(0));
    return JSON.stringify(outline) === absent.get(font) ? [] : outline;
  }
  // A font can say "a" and draw a "P". Its text would pass the check and the page would show the name. So every letter is
  // compared with what it claims to be, and one that does not match is drawn with a standard font instead. Letters that
  // no standard font has can only be trusted when the others in their font are right.
  function isHonest(font) {
    if (!trusted.has(font)) {
      const own = [...used.get(font) || []].filter((letter) => LETTERS.includes(letter));
      const right = own.filter((letter) => isItself(letter, outlineIn(font, letter))).length;
      trusted.set(font, own.length >= 3 && right / own.length >= 0.8);
    }
    return trusted.get(font);
  }
  const add = (font, letter, outline) => {
    const near = `${font}:${letter}`;
    if (!glyphs.has(near)) {
      const advance = read.advanceOf(font, letter.codePointAt(0));
      const key = `${letter}${advance}${JSON.stringify(outline)}`;
      if (!byLook.has(key)) byLook.set(key, { letter, outline, advance });
      glyphs.set(near, byLook.get(key));
    }
    return glyphs.get(near);
  };
  function standardGlyph(letter, style) {
    const font = standard(style);
    const outline = /\s/.test(letter) ? [] : read.glyphOf(font, letter.codePointAt(0));
    return outline.length || /\s/.test(letter) ? add(font, letter, outline) : null;
  }
  return {
    standardGlyph,
    startPage(letters) { glyphs = new Map(); trusted = new Map(); absent.clear(); used = Map.groupBy(letters.filter(({ font }) => font), ({ font }) => font); for (const [font, list] of used) used.set(font, new Set(list.map(({ letter }) => letter))); },
    // isAlone: not part of a word, such as a letter in a formula, whose font may hold too few letters to compare.
    glyph(font, letter, style, isAlone) {
      const isLetter = /[\p{L}\p{N}]/u.test(letter);
      let outline = font ? outlineIn(font, letter) : [];
      if (isLetter && !isAlone && outline.length && !(LETTERS.includes(letter) ? isItself(letter, outline) : isHonest(font))) outline = [];
      return outline.length ? add(font, letter, outline) : standardGlyph(letter, style);
    },
    // Two or three letters drawn as one, such as "fi".
    joined(font, letters) {
      const outline = font && JOINED[letters] && isHonest(font) ? outlineIn(font, JOINED[letters]) : [];
      return outline.length ? add(font, JOINED[letters], outline) : null;
    },
  };
}

// The letters of a page with their place and look, in the order the reader gives them.
function lettersOf(read, textPage, fresh) {
  const { module } = read;
  const looks = new Map(); // by text object
  return fresh.map(({ letter, words }, i) => {
    const object = module._FPDFText_GetTextObject(textPage, i);
    const isMade = Boolean(module._FPDFText_IsGenerated(textPage, i)) || !object;
    if (isMade) return { letter, words, isMade, isSpace: /^\s*$/.test(letter) };
    if (!looks.has(object)) {
      const font = module._FPDFTextObj_GetFont(object);
      const flags = font ? module._FPDFFont_GetFlags(font) : 0;
      const name = read.nameOf(font);
      const family = flags & 1 || /courier|mono|consol|cmtt/i.test(name) ? 'Courier' : (flags & 2 && !/sans/i.test(name)) || SERIF.test(name) ? 'Times' : 'Helvetica';
      const fill = read.fillOf(object);
      looks.set(object, { font, style: STYLES[family][(/bold|black|heavy|cmbx/i.test(name) ? 1 : 0) + (flags & 64 || /italic|oblique|cmti/i.test(name) ? 2 : 0)], color: fill, isHidden: INVISIBLE.has(module._FPDFTextObj_GetTextRenderMode(object)) || !fill[3] });
    }
    const [a, b, c, d] = read.matrixAt(textPage, i);
    const size = module._FPDFText_GetFontSize(textPage, i);
    const place = [a * size, b * size, c * size, d * size];
    const [x, y] = read.originAt(textPage, i);
    const length = Math.hypot(place[0], place[1]) || 1;
    const along = [place[0] / length, place[1] / length];
    const isHyphen = Boolean(module._FPDFText_IsHyphen(textPage, i)); // one that breaks a word at the end of a line
    return { letter, words, isMade, isHyphen, isSpace: !isHyphen && /^\s*$/.test(letter), object, ...looks.get(object), place, x, y, size: length, along, u: x * along[0] + y * along[1], v: y * along[0] - x * along[1] };
  });
}

// Letters next to each other on one line, without a wide gap between them.
function piecesOf(letters) {
  const pieces = [];
  let piece = null;
  let last = null;
  let hasSpace = false;
  for (const one of letters) {
    if (one.isMade || one.isSpace) { if (piece) { piece.all.push(one); hasSpace = true; if (/[\r\n]/.test(one.letter)) piece.isEnded = true; } continue; }
    const gap = last && one.u - (last.u + last.width);
    const isNext = piece && !(piece.isEnded && Math.abs(one.v - last.v) > one.size * 0.1) && Math.abs(one.along[0] - last.along[0]) + Math.abs(one.along[1] - last.along[1]) < 0.01 && Math.abs(one.v - last.v) < Math.max(one.size, last.size) * 0.5 && gap > -one.size * 0.5 && gap < Math.max(one.size, last.size) * (hasSpace ? 1.2 : 0.6);
    if (!isNext) { piece = { all: [] }; pieces.push(piece); }
    piece.isEnded = false;
    piece.all.push(one);
    last = one;
    hasSpace = false;
  }
  for (const one of pieces) {
    const drawn = one.all.filter((letter) => !letter.isMade && !letter.isSpace);
    Object.assign(one, { first: drawn[0], start: drawn[0].u, end: Math.max(...drawn.map((letter) => letter.u + letter.width)), v: drawn[0].v, size: Math.max(...drawn.map(({ size }) => size)), along: drawn[0].along, isChanged: one.all.some((letter) => letter.words !== letter.letter), isShown: drawn.some(({ isHidden }) => !isHidden) });
  }
  return pieces;
}

// What stands further along the line of a hidden name was pushed there by it, unless it lines up with something else.
function joinPushed(pieces, spanOf) {
  for (let i = 0; i < pieces.length; i += 1) {
    const piece = pieces[i];
    const next = pieces[i + 1];
    if (!next || !piece.isChanged || next.start < piece.end || Math.abs(next.v - piece.v) > piece.size * 0.1 || next.size > piece.size * 1.3 || Math.abs(next.along[0] - piece.along[0]) > 0.01 || !anchorOf(next, pieces, spanOf(next)).isGuess) continue;
    piece.all.push({ letter: ' ', words: ' ', isMade: true, isSpace: true, isWide: true }, ...next.all);
    Object.assign(piece, { end: next.end, isShown: piece.isShown || next.isShown });
    pieces.splice(i + 1, 1);
    i -= 1;
  }
  return pieces;
}

const near = (a, b) => Math.abs(a - b) < NEAR;
// Where a line that is laid out again belongs. Its own start and end tell how wide the hidden words were unless other
// lines share them, so only what other lines show is used.
function anchorOf(piece, pieces, [pageStart, pageEnd], walls = []) {
  const others = pieces.filter((one) => one !== piece && Math.abs(one.along[0] - piece.along[0]) < 0.01 && Math.abs(one.along[1] - piece.along[1]) < 0.01);
  const sharing = (edge, opposite) => others.filter((one) => near(one[edge], piece[edge]) && (!one.isChanged || !near(one[opposite], piece[opposite])));
  const middle = (one) => (one.start + one.end) / 2;
  const [lefts, rights] = [sharing('start', 'end'), sharing('end', 'start')];
  // One other line can match by chance, so two on the left count for more than one in the middle.
  if (lefts.length > 1) return { side: 0, at: lefts[0].start };
  const center = near(middle(piece), (pageStart + pageEnd) / 2) ? (pageStart + pageEnd) / 2 : others.filter((one) => !one.isChanged).map(middle).find((at) => near(at, middle(piece)));
  if (center !== undefined) return { side: 0.5, at: center };
  if (lefts.length) return { side: 0, at: lefts[0].start };
  if (rights.length) return { side: 1, at: rights[0].end };
  // The right margin is as wide as the left one.
  const margin = Math.min(...others.filter((one) => !one.isChanged).map(({ start }) => start), Infinity) - pageStart;
  if (near(pageEnd - piece.end, margin)) return { side: 1, at: pageEnd - margin };
  const wall = Math.max(...walls.filter((x) => x < piece.start + 1), -Infinity);
  return { side: 0, at: wall > piece.start - 2 * piece.size ? wall + piece.size * 0.4 : Math.max(pageStart, Math.floor(piece.start / GRID) * GRID), isGuess: true };
}

// Lays a line out again: the letters that stay at their natural width, one space between words, and the labels.
function layOut(piece, pieces, fonts, span, walls) {
  const { first } = piece;
  const out = [];
  let pen = 0;
  let pending = 0;
  let base = first;
  const moved = []; // where each letter was and where it is now
  let label = null;
  for (const one of piece.all) {
    if (!one.isMade && !one.isSpace) base = one;
    if (one.words === '') { if (label && !one.isMade && !one.isSpace) moved.push({ from: one.u, to: one.u + one.width, now: label }); continue; }
    if (one.words === one.letter && one.isSpace) { if (out.length) pending = Math.max(pending, base.size * (one.isWide ? 1.5 : 0.25)); continue; }
    if (pending) { out.push({ glyph: fonts.standardGlyph(' ', 'Helvetica'), base, at: pen, scale: pending / base.size / 0.278 }); pen += pending; pending = 0; }
    if (one.words !== one.letter) {
      label = { start: pen, end: pen, isLabel: true };
      for (const letter of one.words) {
        const glyph = fonts.standardGlyph(letter, base.style);
        if (!glyph) throw unsafe();
        out.push({ glyph, base, at: pen, isLabel: true });
        pen += glyph.advance / 1000 * base.size;
      }
      label.end = pen;
      if (!one.isMade) moved.push({ from: one.u, to: one.u + one.width, now: label });
    } else if (one.isJoined) continue;
    else if (!one.isHidden && one.glyph) { out.push({ glyph: one.glyph, base: one, at: pen, rise: Math.abs(one.v - piece.v) > 0.01 ? one.v - piece.v : 0 }); moved.push({ from: one.u, to: one.u + one.width, now: { start: pen, end: pen + one.width } }); pen += one.width; }
  }
  const [pageStart, pageEnd] = span;
  const { side, at } = anchorOf(piece, pieces, span, walls);
  const row = pieces.filter((one) => one !== piece && Math.abs(one.v - piece.v) < piece.size * 0.5 && Math.abs(one.along[0] - piece.along[0]) < 0.01 && Math.abs(one.along[1] - piece.along[1]) < 0.01);
  // Room up to the next column, or to where the other lines end.
  const next = Math.min(...row.filter((one) => one.start > piece.start).map((one) => one.start - piece.size * 0.3));
  const before = Math.max(pageStart, ...walls.filter((x) => x < piece.start + 1).map((x) => x + 2), ...row.filter((one) => one.start < piece.start).map((one) => (one.isChanged ? one.start : one.end) + piece.size * 0.3));
  const level = pieces.filter((one) => Math.abs(one.along[0] - piece.along[0]) < 0.01 && Math.abs(one.along[1] - piece.along[1]) < 0.01);
  const margin = Math.max(...level.filter((one) => !one.isChanged).map(({ end }) => end), pageEnd - (level.length > 2 ? Math.max(18, Math.min(...level.map(({ start }) => start)) - pageStart) : 18));
  const right = Math.min(Number.isFinite(next) ? next : Math.min(margin, pageEnd - 4), ...walls.filter((x) => x > piece.end - 1).map((x) => x - 2));
  const room = side === 0 ? right - at : side === 1 ? at - before : 2 * Math.min(at - before, right - at);
  const squeeze = Math.min(1, Math.max(0.3, room / (pen || 1)));
  const start = at - side * pen * squeeze;
  const nowAt = (x) => start + x * squeeze;
  return { items: out, start, squeeze, moved: moved.map(({ from, to, now }) => ({ from, to, isLabel: now.isLabel, start: nowAt(now.start), end: nowAt(now.end) })) };
}

// Lines and boxes as a list of drawing steps, or null for anything that could be handwriting or a word drawn as a shape.
function plainShape(outline, matrix) {
  const points = outline.map(({ type, point, isClosed }) => ({ type, isClosed, point: apply(matrix, point) }));
  let straight = 0; let round = 0;
  let from = null; let start = null;
  for (let i = 0; i < points.length; i += 1) {
    const { type, point, isClosed } = points[i];
    if (type === MOVE) { from = start = point; continue; }
    if (!from) return null;
    if (type === CURVE) { const to = points[i + 2]?.point; if (!to) return null; round += Math.hypot(to[0] - from[0], to[1] - from[1]); from = to; i += 2; if (points[i].isClosed) from = start; continue; }
    const check = (a, b) => { const [w, h] = [Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1])]; if (Math.min(w, h) > 0.05 && Math.hypot(w, h) < LONG) return false; straight += Math.hypot(w, h); return true; };
    if (!check(from, point)) return null;
    from = point;
    if (isClosed) { if (!check(from, start)) return null; from = start; }
  }
  if (round && round > straight * 0.35) return null; // rounded corners are fine, a circle or a letter is not
  return points;
}

// Text extraction ignores the painting order. Reject pages on which a later
// object could cover earlier text. Never fall back to that same extraction.
function validatePdfPage(engine, page) {
  const read = reader(engine);
  const text = [];
  try {
    for (const { object, kind, matrix } of thingsOn(read, page)) {
      if (kind === PATH && !read.drawModeOf(object)[0]) continue;
      const bounds = read.boundsOf(object);
      if (!bounds) throw new Unreadable('broken');
      const [x, y, right, top] = bounds;
      const box = boxAround([[x, y], [right, top], [x, top], [right, y]].map((pt) => ({ point: apply(matrix, pt) })));
      if (kind === TEXT) { text.push(box); continue; }
      // A thin horizontal rule under a line cannot obscure a whole glyph.
      if (kind === PATH && box[3] - box[1] <= 1.1 && box[2] - box[0] > 10) continue;
      if (text.some(([a, b, c, d]) => Math.min(c, box[2]) - Math.max(a, box[0]) > 0.5 &&
        Math.min(d, box[3]) - Math.max(b, box[1]) > 0.5)) throw new Unreadable('broken');
    }
  } finally { read.free(); }
}

function drawingOf(points) {
  const out = [];
  for (let i = 0; i < points.length; i += 1) {
    const { type, point } = points[i];
    if (type === CURVE) { out.push(`${[0, 1, 2].flatMap((k) => points[i + k].point).map(num).join(' ')} c`); i += 2; } else out.push(`${point.map(num).join(' ')} ${type === MOVE ? 'm' : 'l'}`);
    if (points[i].isClosed) out.push('h');
  }
  return out.join('\n');
}

// Everything drawn on a page, in order, also what sits inside a group.
function* thingsOn(read, page) {
  const { module } = read;
  function* inside(count, get, matrix, depth) {
    for (let i = 0; i < count; i += 1) {
      const object = get(i);
      const kind = module._FPDFPageObj_GetType(object);
      if (kind === FORM) { if (depth > 8) throw unsafe(); yield* inside(module._FPDFFormObj_CountObjects(object), (k) => module._FPDFFormObj_GetObject(object, k), times(read.matrixOf(object), matrix), depth + 1); } else yield { object, kind, matrix };
    }
  }
  yield* inside(module._FPDFPage_CountObjects(page), (i) => module._FPDFPage_GetObject(page, i), [1, 0, 0, 1, 0, 0], 0);
}

const colorOf = ([r, g, b], sign) => `${[r, g, b].map((value) => num(value / 255)).join(' ')} ${sign}`;
const boxAround = (points) => { const xs = points.map(({ point }) => point[0]); const ys = points.map(({ point }) => point[1]); return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; };

// One page as drawing steps for the new file.
function drawPage(read, page, textPage, fresh, fonts, tally) {
  const { module } = read;
  const media = read.boxOf(page, 'Media') || [0, 0, 612, 792];
  const crop = read.boxOf(page, 'Crop');
  const [left, bottom, right, top] = crop ? [Math.max(crop[0], media[0]), Math.max(crop[1], media[1]), Math.min(crop[2], media[2]), Math.min(crop[3], media[3])] : media;
  const letters = lettersOf(read, textPage, fresh);
  fonts.startPage(letters);
  const isWord = (one) => one && !one.isMade && /[\p{L}\p{N}]/u.test(one.letter);
  for (const [i, one] of letters.entries()) {
    if (one.isMade || one.isSpace) continue;
    if (one.words === one.letter) { one.glyph = fonts.glyph(one.font, one.isHyphen ? '-' : one.letter, one.style, !isWord(letters[i - 1]) && !isWord(letters[i + 1])); if (!one.glyph && !one.isHidden) { if (/[\p{L}\p{N}]/u.test(one.letter)) throw unsafe(); tally.pictures += 1; } }
    one.width = (one.font ? read.advanceOf(one.font, (one.isHyphen ? '-' : one.letter).codePointAt(0)) : 500) / 1000 * one.size;
  }
  // The reader gives a "fi" drawn as one letter as two in the same place.
  for (let i = 0; i < letters.length; i += 1) {
    const one = letters[i];
    let end = i + 1;
    while (!one.isMade && !one.isSpace && end < letters.length && letters[end].object === one.object && !letters[end].isMade && !letters[end].isSpace && Math.abs(letters[end].u - one.u) < one.size * 0.02 && Math.abs(letters[end].v - one.v) < one.size * 0.02) end += 1;
    if (end === i + 1) continue;
    const group = letters.slice(i, end);
    const whole = group.map(({ letter }) => letter).join('');
    const glyph = group.every(({ words, letter }) => words === letter) ? fonts.joined(one.font, whole) : null;
    if (glyph) { one.glyph = glyph; one.width = glyph.advance / 1000 * one.size; for (const other of group.slice(1)) { other.glyph = null; other.isJoined = true; other.width = 0; other.u = one.u + one.width; } } else {
      let u = one.u;
      for (const other of group) { const by = u - other.u; other.u = u; other.x += by * other.along[0]; other.y += by * other.along[1]; u += other.width; }
    }
    i = end - 1;
  }
  // An accent drawn by itself goes with the hidden letter that it stands on.
  const gone = letters.filter((one) => one.width && one.words !== one.letter);
  if (gone.length) for (const one of letters) if (one.width && one.words === one.letter && !isWord(one) && gone.some((other) => Math.abs(other.v - one.v) < other.size && one.u + one.width / 2 > other.u && one.u + one.width / 2 < other.u + other.width)) one.words = '';
  const corners = [[left, bottom], [right, bottom], [left, top], [right, top]];
  const spanOf = ({ along: [ax, ay] }) => { const along = corners.map(([x, y]) => x * ax + y * ay); return [Math.min(...along), Math.max(...along)]; };
  const pieces = joinPushed(piecesOf(letters), spanOf);
  const steps = [];
  const byObject = new Map(); // what to write when the turn of a text object comes
  const push = (object, step) => { if (!byObject.has(object)) byObject.set(object, []); byObject.get(object).push(step); };
  const things = [...thingsOn(read, page)];
  // A row of boxes, even without curves, can be a code or outlined digits.
  const paths = things.filter(({ kind }) => kind === PATH);
  const edges = []; // where the boxes and lines of this page start and end
  if (pieces.some(({ isChanged }) => isChanged)) for (const { object, kind, matrix } of things) if (kind === PATH) { const outline = read.pathOf(object); const own = times(read.matrixOf(object), matrix); if (outline.length) edges.push(boxAround(outline.map((one) => ({ point: apply(own, one.point) })))); }
  const isShared = (x, y0, y1) => edges.some((box) => (box[3] < y0 - 1 || box[1] > y1 + 1) && (Math.abs(box[0] - x) < 0.5 || Math.abs(box[2] - x) < 0.5));
  // The upright lines and cell edges that a line of text stands between.
  const wallsOf = ({ v, size, along }) => (along[0] < 0.99 ? [] : edges.filter((box) => box[3] - box[1] > size * 0.8 && box[1] < v + size * 0.5 && box[3] > v && (box[2] - box[0] < 3 || (isShared(box[0], box[1], box[3]) && isShared(box[2], box[1], box[3])))).flatMap((box) => [box[0], box[2]]));
  const laid = [];
  for (const piece of pieces) {
    if (!piece.isShown) continue;
    const [ax, ay] = piece.along;
    if (!piece.isChanged) {
      for (const one of piece.all) {
        if (one.isMade || one.isHidden || !one.object) continue;
        const glyph = one.isSpace ? fonts.standardGlyph(' ', 'Helvetica') : one.glyph;
        if (glyph) push(one.object, { glyph, place: one.place, x: one.x, y: one.y, color: one.color });
      }
      // The reader puts in the spaces that a page only shows as gaps.
      continue;
    }
    const line = layOut(piece, pieces, fonts, spanOf(piece), wallsOf(piece));
    laid.push({ piece, line });
    for (const { glyph, base, at, rise = 0, scale = 1 } of line.items) {
      const u = line.start + at * line.squeeze; const v = piece.v + rise;
      const [a, b, c, d] = base.place;
      push(piece.first.object, { glyph, place: [a * line.squeeze * scale, b * line.squeeze * scale, c, d], x: u * ax - v * ay, y: u * ay + v * ax, color: base.color });
    }
  }
  // A line under a hidden name, or a box around it, is as wide as the name. It moves to what stands there now.
  const fit = (points) => {
    const [x0, y0, x1, y1] = boxAround(points);
    for (const { piece, line } of laid) {
      if (Math.abs(piece.along[0] - 1) > 0.01) {
        // Beside text that is not level, anything about as long as the text goes.
        const { x, y } = piece.first; const long = piece.end - piece.start;
        if (Math.min(Math.abs(x0 - x), Math.abs(x1 - x)) < long + piece.size && Math.min(Math.abs(y0 - y), Math.abs(y1 - y)) < long + piece.size && Math.max(x1 - x0, y1 - y0) < long + 2 * piece.size && !(isShared(x0, y0, y1) && isShared(x1, y0, y1))) return null;
        continue;
      }
      const middle = (y0 + y1) / 2;
      if (middle < piece.v - piece.size * 0.35 || middle > piece.v + piece.size * (y1 - y0 < 3 ? 0.6 : 1) || y1 - y0 > piece.size * 3 || x1 - x0 < 1) continue;
      const [startsIn, endsIn] = [x0, x1].map((x) => x > piece.start - piece.size && x < piece.end + piece.size);
      if (!startsIn && !endsIn) continue;
      // The cells of a table line up with those above and below. They belong to the table and not to one name.
      const isUnderline = y1 - y0 < 3 && x0 > piece.start - 1 && x1 < piece.end + 1;
      if (!isUnderline && isShared(x0, y0, y1) && isShared(x1, y0, y1)) continue;
      if (!line.moved.length) return null;
      const closest = (x, key) => line.moved.reduce((best, one) => (Math.abs(one[key] - x) < Math.abs(best[key] - x) ? one : best));
      const [first, last] = [closest(x0, 'from'), closest(x1, 'to')];
      const pad = (by) => (by < 1 ? 0 : piece.size * 0.4);
      const from = startsIn ? first.start - pad(first.from - x0) : x0;
      const to = endsIn ? last.end + pad(x1 - last.to) : x1;
      if (to - from < 1) return null;
      // LaTeX draws the line lower under a name with a "y" in it.
      const lift = y1 - y0 < 3 && (first.isLabel || last.isLabel || isUnderline) ? piece.v + piece.size * (middle < piece.v + piece.size * 0.1 ? -0.15 : 0.28) - middle : 0;
      return points.map((one) => ({ ...one, point: [one.point[0] < (x0 + x1) / 2 ? from + one.point[0] - x0 : to + one.point[0] - x1, one.point[1] + lift] }));
    }
    return points;
  };
  const isOnPage = ([x0, y0, x1, y1]) => x1 >= left && x0 <= right && y1 >= bottom && y0 <= top;
  for (const { object, kind, matrix } of things) {
    if (kind === TEXT) { if (byObject.has(object)) { steps.push({ text: byObject.get(object) }); byObject.delete(object); } continue; }
    if (kind === PATH) {
      const [fillMode, isStroked] = read.drawModeOf(object);
      const own = times(read.matrixOf(object), matrix);
      const fill = read.fillOf(object); const stroke = read.strokeOf(object);
      const isFilled = fillMode && fill[3]; const isLined = isStroked && stroke[3];
      const outline = read.pathOf(object);
      if (!outline.length || (!isFilled && !isLined)) continue;
      if (!isOnPage(boxAround(outline.map((one) => ({ point: apply(own, one.point) }))))) continue;
      const plain = plainShape(outline, own);
      const singleLine = plain?.length === 2 && !plain[1].isClosed &&
        (plain[0].point[0] === plain[1].point[0] || plain[0].point[1] === plain[1].point[1]);
      const box = plain && plain.length <= 5 && plain.filter((p) => p.type === MOVE).length === 1 &&
        plain.every(({ type, point: [x, y] }, i) => !i || (type === LINE && (plain[i - 1].point[0] === x || plain[i - 1].point[1] === y)));
      if ((!singleLine && !box) || paths.length > 2) { tally.pictures += 1; continue; }
      const points = fit(plain);
      if (!points) continue;
      const width = read.strokeWidthOf(object) * Math.sqrt(Math.abs(own[0] * own[3] - own[1] * own[2]));
      const alpha = Math.min(isFilled ? fill[3] : 255, isLined ? stroke[3] : 255) / 255;
      const blend = (color) => color.map((value, i) => (i < 3 ? 255 - (255 - value) * alpha : 255)); // as it looks on white
      steps.push({ path: `${isFilled ? `${colorOf(blend(fill), 'rg')}\n` : ''}${isLined ? `${colorOf(blend(stroke), 'RG')}\n${num(width)} w\n` : ''}${drawingOf(points)}\n${isFilled && isLined ? 'B' : isFilled ? 'f' : 'S'}${isFilled && fillMode === 1 ? '*' : ''}` });
      continue;
    }
    const bounds = read.boundsOf(object);
    if (!bounds) { tally.pictures += 1; continue; }
    const box = boxAround([[0, 1], [2, 1], [0, 3], [2, 3]].map(([x, y]) => ({ point: apply(matrix, [bounds[x], bounds[y]]) })));
    if (!isOnPage(box)) continue;
    tally.pictures += 1;
    // A pale box shows where a picture was. One as large as the page is its background.
    const [w, h] = [box[2] - box[0], box[3] - box[1]];
    if (kind === IMAGE && w * h < (right - left) * (top - bottom) * 0.8 && w > 4 && h > 4) steps.push({ path: `0.95 g\n0.75 G\n0.5 w\n${[box[0], box[1], w, h].map(num).join(' ')} re\nB` });
  }
  if (byObject.size) throw unsafe();
  return { box: [left, bottom, right, top], turn: module._FPDFPage_GetRotation(page) * 90, steps };
}

// The new file, written from nothing.
function writePdf(pages) {
  const objects = [];
  const add = (body) => { objects.push(body); return objects.length; };
  const stream = (text, extra = '') => { const data = zlib.deflateSync(Buffer.from(text, 'latin1')); return add(Buffer.concat([Buffer.from(`<< /Length ${data.length} /Filter /FlateDecode${extra} >>\nstream\n`), data, Buffer.from('\nendstream')])); };
  const catalog = add('');
  const tree = add('');
  // Only letters that stand on a page, in the order they first do.
  const used = new Map();
  for (const { steps } of pages) for (const { text } of steps) for (const { glyph } of text || []) if (!used.has(glyph)) used.set(glyph, used.size);
  const fonts = [];
  const all = [...used.keys()];
  for (let from = 0; from < all.length; from += 255) {
    const part = all.slice(from, from + 255);
    const procs = part.map(({ outline, advance }) => {
      const box = outline.length ? boxAround(outline) : [0, 0, 0, 0];
      return stream(`${num(advance)} 0 ${[Math.floor(box[0]), Math.floor(box[1]), Math.ceil(box[2]), Math.ceil(box[3])].join(' ')} d1\n${outline.length ? `${drawingOf(outline)}\nf` : ''}`);
    });
    const hex = (letter) => Buffer.from(letter.normalize('NFKC') === letter || !/[\ufb00-\ufb04]/.test(letter) ? letter : letter.normalize('NFKC'), 'utf16le').swap16().toString('hex');
    const code = (i) => (i + 1).toString(16).padStart(2, '0');
    const lines = part.map(({ letter }, i) => `<${code(i)}> <${hex(letter)}>`);
    const map = stream(`/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Copy def\n/CMapType 2 def\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\n${Array.from({ length: Math.ceil(lines.length / 100) }, (_, i) => { const some = lines.slice(i * 100, i * 100 + 100); return `${some.length} beginbfchar\n${some.join('\n')}\nendbfchar`; }).join('\n')}\nendcmap\nend\nend`);
    const bounds = part.filter(({ outline }) => outline.length).map(({ outline }) => boxAround(outline));
    const whole = bounds.length ? [Math.floor(Math.min(...bounds.map((box) => box[0]))), Math.floor(Math.min(...bounds.map((box) => box[1]))), Math.ceil(Math.max(...bounds.map((box) => box[2]))), Math.ceil(Math.max(...bounds.map((box) => box[3])))] : [0, 0, 1000, 1000];
    fonts.push(add(`<< /Type /Font /Subtype /Type3 /FontBBox [${whole.join(' ')}] /FontMatrix [0.001 0 0 0.001 0 0] /FirstChar 1 /LastChar ${part.length} /Widths [${part.map(({ advance }) => num(advance)).join(' ')}] /Encoding << /Type /Encoding /Differences [1 ${part.map((_, i) => `/g${i + 1}`).join(' ')}] >> /CharProcs << ${procs.map((number, i) => `/g${i + 1} ${number} 0 R`).join(' ')} >> /Resources << >> /ToUnicode ${map} 0 R >>`));
  }
  const resources = add(`<< /Font << ${fonts.map((number, i) => `/F${i} ${number} 0 R`).join(' ')} >> >>`);
  const kids = pages.map(({ box, turn, steps }) => {
    const out = [];
    for (const { text, path } of steps) {
      if (path) { out.push(path); continue; }
      out.push('BT');
      let state = '';
      let color = '';
      for (let i = 0; i < text.length;) {
        const one = text[i];
        const number = used.get(one.glyph);
        const font = Math.floor(number / 255);
        if (colorOf(one.color, 'rg') !== color) out.push(color = colorOf(one.color, 'rg'));
        if (state !== `F${font}`) out.push(`/${state = `F${font}`} 1 Tf`);
        out.push(`${one.place.map(num).join(' ')} ${num(one.x)} ${num(one.y)} Tm`);
        const [a, b] = one.place;
        const size = a * a + b * b;
        // Letters that follow on the same line go into one step, each moved to its exact place.
        let shown = '['; let pen = 0; let k = i;
        for (; k < text.length; k += 1) {
          const next = text[k]; const at = used.get(next.glyph);
          if (Math.floor(at / 255) !== font || next.color !== one.color && colorOf(next.color, 'rg') !== color || next.place.some((value, n) => Math.abs(value - one.place[n]) > 1e-4)) break;
          const [dx, dy] = [next.x - one.x, next.y - one.y];
          if (!size || Math.abs(dy * a - dx * b) / Math.sqrt(size) > 0.005) break;
          const move = Math.round(((dx * a + dy * b) / size - pen) * 1000);
          if (move) { shown += `${-move}`; pen += move / 1000; }
          shown += `<${(at % 255 + 1).toString(16).padStart(2, '0')}>`;
          pen += next.glyph.advance / 1000;
        }
        out.push(`${shown.replace(/><(?=[0-9a-f])/g, '')}] TJ`);
        i = k;
      }
      out.push('ET');
    }
    return add(`<< /Type /Page /Parent ${tree} 0 R /MediaBox [${box.map(num).join(' ')}]${turn ? ` /Rotate ${turn}` : ''} /Resources ${resources} 0 R /Contents ${stream(out.join('\n'))} 0 R >>`);
  });
  objects[catalog - 1] = `<< /Type /Catalog /Pages ${tree} 0 R >>`;
  objects[tree - 1] = `<< /Type /Pages /Count ${kids.length} /Kids [${kids.map((number) => `${number} 0 R`).join(' ')}] >>`;
  const parts = [Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let at = parts[0].length;
  const offsets = objects.map((body, i) => { const start = at; for (const part of [Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(body), Buffer.from('\nendobj\n')]) { parts.push(part); at += part.length; } return start; });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

// { bytes, pictures }: the copy, and how many pictures and drawings it leaves out. text and spans as in office.js.
async function redrawPdf(file, text, spans, pdfModule) {
  const pdf = await openPdf(file, pdfModule);
  const read = reader(pdf.engine);
  const { module } = read;
  try {
    const onPage = (number, use) => pdf.withLoadedPage(number, (page) => { const textPage = module._FPDFText_LoadPage(page); if (!textPage) throw unsafe(); try { return use(page, textPage); } finally { module._FPDFText_ClosePage(textPage); } });
    const counts = [];
    const units = [];
    for (let number = 1; number <= pdf.pageCount; number += 1) onPage(number, (_page, textPage) => {
      const count = Math.max(0, module._FPDFText_CountChars(textPage));
      counts.push(count);
      for (let i = 0; i < count; i += 1) { const letter = module._FPDFText_GetUnicode(textPage, i); units.push({ text: letter ? String.fromCodePoint(letter) : '' }); }
    });
    const words = relabel(units, text, spans);
    const fonts = createFonts(read, pdf.documentHandle, new Map());
    const tally = { pictures: 0 };
    let from = 0;
    const pages = counts.map((count, i) => { const fresh = Array.from({ length: count }, (_, k) => ({ letter: units[from + k].text, words: words[from + k] })); from += count; return onPage(i + 1, (page, textPage) => drawPage(read, page, textPage, fresh, fonts, tally)); });
    return { bytes: writePdf(pages), pictures: tally.pictures };
  } finally { read.free(); pdf.destroy(); }
}

module.exports = { validatePdfPage, redrawPdf };
