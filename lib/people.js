'use strict';

// People from a class list: a table with headings, or one name per line. Gives rows for buildPeople.
const { headerOf, cellsOf } = require('./redact.js');

function peopleIn(text) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const at = lines.slice(0, 15).findIndex((line) => headerOf(line));
  const person = (id, first, last, display, email = '', user = '', role = '') => ({ id, first, last, display, user: (user || (/@mcmaster\.ca$/i.test(email) ? email.split('@')[0] : '')).replace(/^#/, ''), course: '', role: role || 'Student' });
  const split = (name) => {
    const [last, first] = name.split(/\s*,\s*/);
    if (first) return [first, last];
    // 王小明: the last name comes first, and nothing stands between.
    if (/^\p{Script=Han}{2,4}$/u.test(name.trim())) return [name.trim().slice(1), name.trim()[0]];
    const words = name.trim().split(/\s+/);
    return [words.slice(0, -1).join(' '), words.at(-1)];
  };
  if (at < 0) return lines.map((line, id) => { const name = line.replace(/[\t;|].*$/, '').replace(/^[\s\d.)*-]+/, '').trim(); return person(String(id), ...split(name), name); }).filter((row) => row.first && row.last);
  const { mark, columns } = headerOf(lines[at]);
  const roleAt = cellsOf(lines[at], mark).findIndex((cell) => /^(?:role|position|job title)$/i.test(lines[at].slice(...cell)));
  return lines.slice(at + 1).map((line, id) => {
    const cells = cellsOf(line, mark).map((cell) => line.slice(...cell));
    const read = (type) => cells[columns.indexOf(type)] || '';
    const whole = read('Person');
    const [first, last] = read('last') ? [read('first'), read('last')] : split(whole);
    return person(String(id), first, last, whole || `${first} ${last}`, read('Email'), read('MacID'), cells[roleAt]);
  }).filter((row) => row.first && row.last);
}

module.exports = { peopleIn };
