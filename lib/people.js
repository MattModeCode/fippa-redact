'use strict';

// People from a class list: a table with headings, or one name per line. Gives rows for buildPeople.
const { headerOf, cellsOf, recordAt } = require('./redact.js');

function peopleIn(text) {
  const lines = text.split(/\r?\n/);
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
  const rows = [];
  const body = lines.slice(at + 1).join('\n');
  for (let start = 0; start < body.length;) {
    const record = recordAt(body, start, mark);
    start = record.next;
    const cells = record.cells.map((cell) => body.slice(...cell).replaceAll('""', '"'));
    const read = (type) => cells[columns.indexOf(type)] || '';
    const whole = read('Person');
    const [first, last] = read('last') ? [read('first'), read('last')] : split(whole);
    if (first && last) rows.push(person(String(rows.length), first, last, whole || `${first} ${last}`, read('Email'), read('MacID'), cells[roleAt]));
  }
  return rows;
}

module.exports = { peopleIn };
