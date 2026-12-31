'use strict';

// Everyone here is invented.
const test = require('node:test');
const assert = require('node:assert/strict');
const { redact, find, buildPeople, loadNames, peopleIn, categoriesFor } = require('../lib/index.js');

const lexicon = loadNames();
const CLASS = 'Last Name,First Name,Email,Username\nZarnecki,Quillon,zarneckq@mcmaster.ca,zarneckq\nFenwick-Osei,Marigold,fenwim22@mcmaster.ca,fenwim22\nBrânză,Élodie,branzae@mcmaster.ca,branzae\nPower,Will,powerw@mcmaster.ca,powerw\nRivers,Alex,riversa1@mcmaster.ca,riversa1';
const listed = buildPeople(peopleIn(CLASS));
function hide(text, options = {}) {
  const labels = new Map();
  const labelFor = (type, value) => { const key = `${type}:${value.toLowerCase()}`; if (!labels.has(key)) labels.set(key, `[${type} ${[...labels.keys()].filter((one) => one.startsWith(`${type}:`)).length + 1}]`); return labels.get(key); };
  return redact(text, { labelFor, lexicon, guess: 'all', allMail: true, ...options }).text;
}

test('a student number is hidden however it is written', () => {
  for (const number of ['400123456', '400 123 456', '400-123-456', '#400123456', '400\u200b123\u200b456', '4\u00ad00123456', '４００１２３４５６', '٤٠٠١٢٣٤٥٦', '400\u00a0123\u00a0456', 'lab1_400123456_final', 'Student ID: 001234567', 'student # 123456789']) assert.doesNotMatch(hide(`Number ${number}.`), /\d{3}/, number);
  for (const harmless of ['A total of 400 123 456 789 atoms', '3.400123456', 'https://avenue.example/content/123456789/view', 'mass 400,123,456 kg', 'at 400 500 600 K', 'E = 1.234567890']) assert.equal(hide(harmless), harmless);
});

test('other numbers that name a person are hidden', () => {
  assert.equal(hide('SIN 046 454 286'), 'SIN [ID number 1]');
  assert.equal(hide('My number is 046-454-286'), 'My number is [ID number 1]');
  assert.equal(hide('Health card 1234 567 890 AB'), 'Health card [ID number 1]');
  assert.equal(hide('Card 4111 1111 1111 1111 or 4111111111111111'), 'Card [ID number 1] or [ID number 2]');
  assert.doesNotMatch(hide('Passport no. AB123456, licence plate ABCD 123'), /123/);
  assert.equal(hide('Call (905) 555-0199, +44 20 7946 0958 or 905.555.0199'), 'Call [Phone 1], [Phone 2] or [Phone 1]');
  assert.equal(hide('Call 1-800-555-0199 or 905-525-9140 x 24000'), 'Call 1-800-555-0199 or 905-525-9140 x 24000');
});

test('contact details, birth dates, passwords and profiles are hidden', () => {
  assert.equal(hide('Write to q.zarnecki+lab@school.example, q.zarnecki (at) school.example or info@school.example'), 'Write to [Email 1], [Email 2] or info@school.example');
  assert.equal(hide('Date of birth: March 3, 2004'), 'Date of birth: [Birth date 1]');
  assert.doesNotMatch(hide('She lives at 12 Oak Hill Street, Hamilton, ON L8P 1A1.'), /Oak|L8P/);
  assert.equal(hide('Password: hunter22'), 'Password: [Password 1]');
  assert.equal(hide('See linkedin.com/in/quillon-z'), 'See [Profile link 1]');
});

test('names nobody listed are found by the words themselves', () => {
  for (const [text, gone] of [
    ['The report was written with Priya Thirunavukkarasu in the lab.', /Priya|Thiru/], ['Xiaoming Li and John Smith measured it.', /Xiaoming|Li\b|John|Smith/],
    ['Submitted by: Chukwuemeka Obi', /Chukwu|Obi/], ['Patel, Rohan\nNguyen, Thi Minh', /Patel|Rohan|Nguyen|Minh/], ['Dear Siobhan,\nthe file is attached.\nThanks,\nMarigold', /Siobhan|Marigold/],
    ['Lab 2\nOluwaseun Adeyemi\nMarch 3', /Olu|Ade/], ['Jean-Luc van der Berg arrived.', /Jean|Luc|Berg/], ['PATEL ROHAN', /PATEL|ROHAN/], ['JohnSmith_Lab1.pdf', /John|Smith/], ["Siobhán O'Connor's work", /Siobh|Connor/],
  ]) assert.doesNotMatch(hide(text), gone, text);
  assert.equal(hide('Priya Patel wrote it. Patel said so, and Priya agreed.'), '[Person 1] wrote it. [Person 1] said so, and [Person 1] agreed.');
});

test('ordinary text and the names of methods, places and products stay', () => {
  for (const text of [
    'The Navier-Stokes equations and the Runge-Kutta method are used in Heat Transfer.', 'Isaac Newton and Marie Curie', 'McMaster University, Hamilton, Ontario', 'Chemical Engineering Department, Final Grade Breakdown',
    'Will power is needed. Mark the page in May.', 'Install Arduino and Python on Windows.', 'JsonParser extends DomException in Java', 'Monday March 3, Tutorial T04, Room 137', 'Young\'s modulus of Stainless Steel',
  ]) assert.equal(hide(text), text);
  assert.equal(hide('Priya Patel and the Fluke Meter', { keepWords: new Set(['priya']) }).includes('Priya'), true);
});

test('a class list finds its people however they are written', () => {
  const only = (text) => hide(text, { people: listed, guess: '' });
  for (const text of ['Quillon Zarnecki', 'Zarnecki, Quillon', 'QUILLON ZARNECKI', 'Quillon\nZarnecki', 'QuillonZarnecki', `Zarnecki${' '.repeat(20)}Quillon`, 'Quillon (Q) Zarnecki', 'Quillon James Zarnecki', 'Zarnecki_Quillon', 'Quillon\u200b Zarnecki']) assert.doesNotMatch(only(text), /Quillon|Zarnecki/i, text);
  assert.doesNotMatch(only('Elodie Branza met Marigold Fenwick and Marigold Osei'), /Elodie|Branza|Marigold|Fenwick|Osei/);
  assert.equal(only('will power is needed'), 'will power is needed');
  assert.equal(only('MacID: zarneckq, page https://x.example/?who=fenwim22'), 'MacID: [MacID 1], page https://x.example/?who=[MacID 2]');
});

test('the first name of someone on the class list is hidden alone, unless it is an everyday word', () => {
  const only = (text, options) => hide(text, { people: listed, guess: '', ...options });
  assert.equal(only("I asked Quillon about it. Quillon's part and Elodie's are late."), "I asked [Person 1] about it. [Person 1]'s part and [Person 2]'s are late.");
  assert.equal(only('Team 4: Quillon, Élodie and QUILLON\nlab2_Quillon_final.pdf'), 'Team 4: [Person 1], [Person 2] and [Person 1]\nlab2_[Person 1]_final.pdf');
  for (const text of ['Ask Will. Marigold is a flower.', 'a quillon of a sword', 'The Quillon method and Quillon expansions', 'Quillon Newton wrote the textbook, and Quillon J. Newton signed it.']) assert.equal(only(text), text);
  assert.equal(only('Quillon', { keepWords: new Set(['quillon']) }), 'Quillon');
  assert.equal(only('Quillon', { firstNames: false }), 'Quillon');
  // The dictionary has these too, but nobody reads them as words.
  const cohort = buildPeople(peopleIn('William Stone\nEmma Stone\nAmir Stone\nJohn Stone\nGrace Stone\nMark Stone'));
  assert.equal(only('William, Emma, Amir, John, Grace and Mark', { people: cohort }), '[Person 1], [Person 2], [Person 3], [Person 4], Grace and Mark');
  const taught = buildPeople([{ id: '1', first: 'Quillon', last: 'Zarnecki', display: '', user: '', course: '7', role: 'Instructor' }, { id: '2', first: 'Elodie', last: 'Branza', display: '', user: '', course: '7', role: 'Student' }]);
  assert.equal(only('Ask Quillon or Elodie', { people: taught, course: '7' }), 'Ask Quillon or [Person 1]');
});

test("the reader's own details are told apart, also a first name alone", () => {
  const own = buildPeople(peopleIn(CLASS), 'riversa1');
  const labelFor = (type, value) => `[${type}: ${type === 'You' ? value : '-'}]`;
  const read = (text) => redact(text, { people: own, labelFor, lexicon, guess: 'all', ownNumber: '400000001' }).text;
  assert.equal(read('Alex and Priya met.\nThanks,\nAlex'), '[You: name] and [Person: -] met.\nThanks,\n[You: name]');
  assert.equal(read('Alex Rivers, 400 000 001, riversa1@mcmaster.ca'), '[You: name], [You: student number], [You: email]');
});

test('the columns of a table are hidden by their heading, and it keeps its shape', () => {
  assert.equal(hide('Last Name,First Name,Email,Student ID,Grade\nBird,Sky,sky@x.example,77,88\n"Stone, Jr",River,,78,91'), 'Last Name,First Name,Email,Student ID,Grade\n[Person 1],[Person 1],[Email 1],[Student number 1],88\n"[Person 2]",[Person 2],,[Student number 2],91');
  assert.equal(hide('Student | Gender | Mark\n--- | --- | ---\nSky Bird | F | 70'), 'Student | Gender | Mark\n--- | --- | ---\n[Person 1] | [Private detail 1] | 70');
  assert.equal(hide('Name,Price,Stock\nBolt,2,10\nWasher,1,12'), 'Name,Price,Stock\nBolt,2,10\nWasher,1,12');
  assert.equal(hide('Last Name\tFirst Name\tGrade\nZarnecki\tQuillon\t80', { people: listed }), 'Last Name\tFirst Name\tGrade\n[Student 1]\t[Student 1]\t80');
});

test('a private cell or field is hidden whole, also when a part of it is hidden already', () => {
  assert.equal(hide('Student,Medical notes,Grade\nSky Bird,"severe asthma, call 905-555-0199 (home)",80'), 'Student,Medical notes,Grade\n[Person 1],"[Private detail 1] [Phone 1] ([Private detail 1])",80');
  assert.equal(hide('{"address":"14 Elm Hill, call 905-555-0199"}'), '{"address":"[Address 1] [Phone 1]"}');
});

test('a tier and single switches decide what is hidden', () => {
  const [first, third] = [1, 3].map((tier) => ({ categories: categoriesFor({ tier }) }));
  const table = 'Name,Age,Section,Grade\nSky Bird,19,T04,85';
  assert.equal(hide(table, first), 'Name,Age,Section,Grade\n[Person 1],19,T04,85');
  assert.equal(hide(table), 'Name,Age,Section,Grade\n[Person 1],[Private detail 1],T04,85');
  assert.equal(hide(table, third), 'Name,Age,Section,Grade\n[Person 1],[Private detail 1],[Group 1],[Grade 1]');
  assert.equal(hide('Mix,Age,Strength\nA,28,40', third), 'Mix,Age,Strength\nA,28,40');
  assert.equal(hide('Your grade is 85%, group 12, Figure 3', third), 'Your grade is [Grade 1], group [Group 1], Figure 3');
  assert.equal(hide('Allergies: peanuts, call Priya Patel', first), 'Allergies: peanuts, call [Person 1]');
  assert.equal(hide('Priya Patel, 905-555-0199, 400123456', { categories: categoriesFor({ leave: ['names', 'phones'] }) }), 'Priya Patel, 905-555-0199, [Student number 1]');
  assert.equal(hide('Priya Patel wrote it with Siobhan. Priya left.', { categories: categoriesFor({ leave: ['first-names'] }) }), '[Person 1] wrote it with Siobhan. Priya left.');
  assert.throws(() => categoriesFor({ tier: 4 }), /Use tier/);
  assert.throws(() => categoriesFor({ hide: ['name'] }), /Unknown category/);
  assert.throws(() => categoriesFor({ hide: ['age'], leave: ['age'] }), /both/);
});

test('the lines of a form are hidden, and ages, but not the age of a thing', () => {
  assert.equal(hide('Gender: F\n- **Religion**: Hindu\nAccommodations\t50% extra time\nAllergies: none'), 'Gender: [Private detail 1]\n- **Religion**: [Private detail 2]\nAccommodations\t[Private detail 3]\nAllergies: none');
  assert.equal(hide("I'm 19 years old. The bridge is 40 years old and was tested at age 28 days."), "I'm [Private detail 1] years old. The bridge is 40 years old and was tested at age 28 days.");
});

test('staff stay, unless they are to be hidden or are also a student on the list', () => {
  const text = 'Prof. Jane Smith (smithj@school.example) teaches. Ask Jane Smith.';
  assert.equal(hide(text), text);
  assert.equal(hide(text, { categories: categoriesFor({ hide: ['staff'] }) }), 'Prof. [Person 1] ([Email 1]) teaches. Ask [Person 1].');
  assert.equal(hide('Prof. Smith met John Smith.'), 'Prof. Smith met [Person 1].');
  assert.equal(hide('TA: Quillon Zarnecki', { people: listed }), 'TA: [Student 1]');
  const roles = buildPeople(peopleIn('Last Name,First Name,Role\nQuorra,Zeb,Instructor\nVantor,Wix,Student'));
  assert.equal(hide('Zeb Quorra and Wix Vantor', { people: roles }), 'Zeb Quorra and [Student 1]');
});

test('a table of people without headings hides the ones nobody listed', () => {
  const rows = ['Quillon Zarnecki', 'Marigold Fenwick-Osei', 'Will Power', 'Élodie Brânză', 'Alex Rivers'].map((name, i) => `${name}  T0${i} ${i + 10} 9:30 Gym`);
  const out = hide([...rows, 'Stone Bridge Field  T07 88 9:30 Gym', 'Bring a pencil.'].join('\n'), { people: listed, guess: '' });
  assert.match(out, /\n\[Person 1\]  T07 88 9:30 Gym\nBring a pencil\.$/);
  const known = ['Priya Patel', 'Rohan Gupta', 'Xiaoming Li', 'Siobhan Murphy', 'Oluwaseun Adeyemi', 'Stone Bridge'].map((name, i) => `${name} T0${i} 1${i} 9:30 Gym`).join('\n');
  assert.doesNotMatch(hide(known, { guess: 'tables' }), /Stone|Priya/);
  assert.equal(hide('Priya Patel wrote it.', { guess: 'tables' }), 'Priya Patel wrote it.');
});

test('usernames in a column beside the names are hidden, words in a sentence are not', () => {
  const rows = [['Priya Patel', 'patelp12'], ['Rohan Gupta', 'guptar'], ['Xiaoming Li', 'lix44'], ['Siobhan Murphy', 'murphs9'], ['Oluwaseun Adeyemi', 'adeyemo'], ['Joy Stone', 'stone']];
  assert.doesNotMatch(hide(rows.map(([name, user], i) => `${name} ${user} C0${i}`).join('\n')), /[a-z]{3,}\d* C0/);
  assert.match(hide('Priya Patel wrote 3 pages, Rohan Gupta read 2.'), /wrote 3 pages.*read 2/);
});

test('encoded data is left out and labels are not redacted twice', () => {
  assert.equal(hide(`![x](data:image/png;base64,${'iVBORw0KGgo'.repeat(60)}==)`), '![x]([encoded data left out])');
  const once = hide('Priya Patel, 400123456, p@x.example');
  assert.equal(hide(once), once);
});

test('data from other programs is hidden by field', () => {
  assert.equal(hide('{"first_name":"Sky","last_name":"Bird","student_id":77,"email":"s@x.example","title":"Lab 1"}'), '{"first_name":"[Person 1]","last_name":"[Person 2]","student_id":77,"email":"[Email 1]","title":"Lab 1"}');
});

test('an escaped line break or letter in JSON or source code does not hide a name from the rules', () => {
  const code = (text) => hide(text, { isCode: true });
  const out = code(JSON.stringify({ note: 'Lab notes:\nPriya Patel\nRohan Gupta\tlate\npriya.patel@example.com\n400123456' }));
  assert.equal(out, '{"note":"Lab notes:\\n[Person 1]\\n[Person 2]\\tlate\\n[Email 1]\\n[Student number 1]"}');
  assert.doesNotThrow(() => JSON.parse(out));
  assert.equal(code('{"by":"Andr\\u00e9 Lef\\u00e8vre"}'), '{"by":"[Person 1]"}');
  assert.equal(code('{"address":"12 Oak Hill\\nHamilton"}'), '{"address":"[Address 1]"}');
  for (const text of ['"$\\\\nu$ is the viscosity"', '"say \\"hi\\""', '"\\u0022 \\u005c \\ud83d\\ude00"']) assert.equal(code(text), text);
});

test('people on lines of their own are different people', () => {
  assert.equal(hide('Priya Patel\nRohan Gupta\nSiobhan Murphy'), '[Person 1]\n[Person 2]\n[Person 3]');
  assert.equal(hide('This was written by Priya\nPatel in March.'), 'This was written by [Person 1] in March.');
});

test('an email address does not make the name in it an ordinary word', () => {
  assert.equal(hide('Rohan Gupta, priya@x.example. Step two was done by Priya\nand it worked.'), '[Person 1], [Email 1]. Step two was done by [Person 2]\nand it worked.');
  assert.doesNotMatch(hide('See x.example/priya and @priya. Priya said so.'), /Priya/);
});

test('a first name after a greeting is the person the document named before', () => {
  assert.equal(hide('Priya Patel wrote it. Dear Priya,\nI worked with Priya.\nThanks,\nPriya'), '[Person 1] wrote it. Dear [Person 1],\nI worked with [Person 1].\nThanks,\n[Person 1]');
});

test('a full name without capitals is hidden, and ordinary words are not', () => {
  assert.equal(hide('Written by priya patel and gupta, rohan. Priya left.'), 'Written by [Person 1] and [Person 2]. [Person 1] left.');
  for (const text of ['we install jupyter and arduino first', 'la maison est petite et rosa', 'a long summer day in june', 'grant will mark the page']) assert.equal(hide(text), text);
  const unsure = [];
  const text = 'See P. Patel and Gupta, R. for more.';
  find(text, { lexicon, guess: 'all', onUnsure: (start, end) => unsure.push(text.slice(start, end)) });
  assert.deepEqual(unsure, ['Patel', 'Gupta']);
});

test('names in other scripts are hidden', () => {
  assert.equal(hide('王小明 submitted the lab with 李四光.'), '[Person 1] submitted the lab with [Person 2].');
  assert.equal(hide('Мария Иванова and Νίκος Παπαδόπουλος came'), '[Person 1] and [Person 2] came');
  assert.equal(hide('这个方程式 and 方程式'), '这个方程式 and 方程式');
  const known = { people: buildPeople(peopleIn('Last Name,First Name\n王,小明')), guess: '' };
  assert.equal(hide('昨天王小明提交了报告', known), '昨天[Student 1]提交了报告');
  assert.equal(hide('昨天王小明提交了报告', { people: buildPeople(peopleIn('王小明\nPriya Patel')), guess: '' }), '昨天[Student 1]提交了报告');
  const unsure = [];
  find('محمد علي submitted it', { lexicon, guess: 'all', onUnsure: (start) => unsure.push(start) });
  assert.equal(unsure.length, 2);
});

test('a name cut in two by any kind of line end is one name', () => {
  for (const between of ['\u2028', '\u2029', '  \n  ', '\r\n']) assert.equal(hide(`It was Priya${between}Patel.`), 'It was [Person 1].', JSON.stringify(between));
});

test('contact details in unusual spellings are hidden, and package versions are not', () => {
  assert.equal(hide('Write to priya dot patel at mail dot example or priya.patel at mail dot example.'), 'Write to [Email 1] or [Email 1].');
  assert.equal(hide('instagram: @bridgefan and @priya_patel99'), 'instagram: [Profile link 1] and [Profile link 2]');
  assert.equal(hide('See github.com/priyapatel and github.com/numpy/numpy.'), 'See [Profile link 1] and github.com/numpy/numpy.');
  for (const text of ['npm install lodash@4.17.21 react@18.2.0', 'Use @param and @media here.', 'meet at noon dot', '@article{key}']) assert.equal(hide(text), text);
});

test('phone and student numbers are hidden in the ways people space them', () => {
  assert.equal(hide('905 555 0199, 9055550199 and (905) 555-0199'), '[Phone 1], [Phone 1] and [Phone 1]');
  assert.equal(hide('400 12 3456, 400.123.456 and stu no 1234567'), '[Student number 1], [Student number 1] and stu no [Student number 2]');
  for (const text of ['data 200 300 4000 and 250 310 4200 1200', 'timestamp 1700000000', '9051234567', '1 905 555 0199 3', '400 500 600']) assert.equal(hide(text), text);
});

test('an address is hidden without its postal code, and the one of the university stays', () => {
  assert.equal(hide('I live at 14 Elm Road, Hamilton'), 'I live at [Address 1], Hamilton');
  assert.equal(hide('Send it to Apt 4, 14 Elm Rd today, or to P.O. Box 123'), 'Send it to [Address 1] today, or to [Address 2]');
  assert.equal(hide('Postal code: L8P 1A1'), 'Postal code: [Address 1]');
  assert.equal(hide('Birthday: March 3'), 'Birthday: [Birth date 1]');
  for (const text of ['1280 Main Street West, Hamilton, ON L8S 4L8', 'a 4 lane road and 20 Newton metres', 'born in Hamilton', 'Step 3 Drive the motor']) assert.equal(hide(text), text);
});

test('usernames of other universities are hidden beside their label', () => {
  assert.equal(hide('UTORid: pppatel1, WatIAM p2patel, NetID ppat12'), 'UTORid: [MacID 1], WatIAM [MacID 2], NetID [MacID 3]');
});

test('the initial after a first name goes with it', () => {
  assert.equal(hide('Priya P. was late, and so was Rohan G.'), '[Person 1] was late, and so was [Person 2]');
  assert.equal(hide('Priya Patel A. came with Priya.'), '[Person 1] A. came with [Person 1].');
});

test('quotes around an email address are not part of it', () => {
  assert.equal(hide("'priya@x.example' and priya@x.example and o'brien@x.example"), "'[Email 1]' and [Email 1] and [Email 2]");
});

test('a long text without spaces does not slow the rules down', () => {
  const started = performance.now();
  for (const text of ['a'.repeat(300000), 'a.'.repeat(150000), 'é'.repeat(300000), '1 '.repeat(150000), 'Abc '.repeat(75000), '@'.repeat(300000), '"name":'.repeat(40000), 'A, '.repeat(100000), '('.repeat(300000)]) hide(text);
  assert.ok(performance.now() - started < 8000, `${performance.now() - started} ms`);
});

test('logical table rows retain their columns across line breaks, quotes, wide fields and escaped pipes', () => {
  const rows = 'Name,Medical notes,Grade\nSky Bird,"test ""quote""\nzzmarker",70\nSky Bird,' + 'abc '.repeat(5100) + 'zzmarker,79';
  assert.doesNotMatch(hide(rows), /zzmarker|quote/);
  assert.match(hide(rows), /,79$/);
  const md = '| Name | Medical notes | Grade |\n| --- | --- | --- |\n| Sky Bird | test \\| zzmarker | 82 |';
  assert.doesNotMatch(hide(md, { categories: categoriesFor({ tier: 3 }) }), /zzmarker|82/);
  assert.equal(hide('Item,Description\nBolt,"two\nlines"'), 'Item,Description\nBolt,"two\nlines"');
});

test('private headings include single columns, meaningful yes/no answers and long form answers', () => {
  assert.doesNotMatch(hide('Name,Criminal record,Disability\nSky Bird,Yes,No'), /\b(?:Yes|No)\b/);
  assert.doesNotMatch(hide('Medical notes\nzzmarker'), /zzmarker/);
  assert.doesNotMatch(hide('Disability: Yes\nCriminal record: No'), /\b(?:Yes|No)\b/);
  assert.doesNotMatch(hide('Medical notes: ' + 'test '.repeat(60) + 'zzmarker'), /zzmarker/);
  assert.equal(hide('All done: Yes\nRain: No'), 'All done: Yes\nRain: No');
});

test('explicit credentials and contact fields override weak heuristics', () => {
  for (const text of ['Password: two zzmarker!', 'password=zzmarker', 'Password: ' + 'x'.repeat(70) + 'zzmarker', 'Username: zzmarker']) {
    assert.doesNotMatch(hide(text), /zzmarker/);
  }
  assert.doesNotMatch(hide('Name,Email\nSky Bird,hello@example.invalid'), /@/);
  assert.doesNotMatch(hide('Prof. Priya Patel uses priya.patel@gmail.com'), /@/);
  assert.doesNotMatch(hide('https://example.invalid/?phone=9055550199&student_id=123456789'), /\d{6}/);
  for (const text of ['Use a password manager.', 'Choose a username.', 'https://example.invalid/?page=123456789']) assert.equal(hide(text), text);
});

test('explicit passwords include punctuation, with quoted values stopping at the closing quote', () => {
  assert.equal(hide("Password: don't&show|more"), 'Password: [Password 1]');
  assert.equal(hide('Password: "test&more" and ordinary text'), 'Password: "[Password 1]" and ordinary text');
  assert.equal(hide('Use a password manager & keep it updated.'), 'Use a password manager & keep it updated.');
});

test('quoted class list lines keep roles aligned and a student match wins for institutional mail', () => {
  const rows = peopleIn('First Name,Last Name,Notes,Role\nQuillon,Zarnecki,"one\ntwo",Instructor\nQuillon,Zarnecki,three,Student');
  assert.deepEqual(rows.map((row) => row.role), ['Instructor', 'Student']);
  const email = 'quillon.zarnecki@school.example';
  assert.equal(hide(email, { people: buildPeople(rows) }), '[Email 1]');
  assert.equal(hide(email, { people: buildPeople(rows.slice(0, 1)) }), email);
  assert.equal(hide(email.replace('school.example', 'personal.invalid'), { people: buildPeople(rows.slice(0, 1)) }), '[Email 1]');
});
