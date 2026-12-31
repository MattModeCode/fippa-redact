'use strict';

// Finds personal information in text and replaces it with labels such as [Student 12]. Fixed rules, word lists and an
// optional class list decide; nothing here calls a model or the network. What counts follows the definition of personal
// information in Ontario's Freedom of Information and Protection of Privacy Act (FIPPA). Pure, so each rule is unit-tested.
const { keyOf, isPinyin, FIRST, LAST, ORDINARY, COMMON, EVERYDAY } = require('./names.js');

const OWN_NUMBER = 'student number';

const WORD = /[\p{L}\p{M}]+(?:['’](?!s\b)[\p{L}\p{M}]+)*/gu;
// What may stand between the words of one name: "Smith, John", "John_Smith", "Smith | John", "John (Jack) Smith", or the
// width of a table column.
const GAP = /^[\s,_|.()"“”\-‐-―]{1,60}$/u;
const ASIDE = /^[ \t()"“”]{1,4}$/;
const STAFF_ROLE = /\b(?:instructor|professor|teaching assistant|ta|developer|coordinator|faculty|staff|librarian|admin(?:istrator)?)\b/i;
const PERSONAL_MAIL = /@(?:gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|proton|protonmail|qq|163|rogers|bell|sympatico|cogeco)\.(?:com|ca|me|net|cn)$/i;
// Also ordinary words, so alone they are not taken for a person named earlier in the document.
const UNTELLING = new Set(['may', 'april', 'june', 'august', 'summer', 'will', 'mark', 'art', 'bill', 'page', 'price', 'long', 'young', 'grant', 'law', 'field', 'power', 'best', 'new', 'the', 'you', 'can', 'and', 'for', 'her', 'his', 'see', 'our', 'king', 'day', 'major',
  'van', 'von', 'der', 'den', 'del', 'dos', 'los', 'bin', 'ibn', 'abu']);
const isTelling = (part) => part.length > 2 && !UNTELLING.has(part);
// Chinese, Korean and others write a name of a few signs without a space or a capital.
const UNSPACED = /^\p{Lo}+$/u;
const partsOf = (name) => (String(name || '').match(WORD) || []).map(keyOf).filter((part) => part.length > 1 || UNSPACED.test(part));
// The common Chinese last names. With two more signs, and nothing else around them, it is a full name.
const HAN_NAME = /(?<!\p{Script=Han})(?:(?:欧阳|歐陽|司马|司馬|上官|诸葛|諸葛)\p{Script=Han}{1,2}|[王李张張刘劉陈陳杨楊赵趙黄黃周吴吳徐孙孫胡朱高林何郭马馬罗羅梁宋郑鄭谢謝韩韓唐冯馮于董萧蕭程曹袁邓鄧许許傅沈曾彭吕呂苏蘇卢盧蒋蔣蔡贾賈丁魏薛叶葉阎閻余潘杜戴夏钟鍾汪田任姜范方石姚谭譚廖邹鄒熊金陆陸郝孔白崔康毛邱秦江史顾顧侯邵孟龙龍万萬段雷钱錢汤湯尹黎易常武乔喬贺賀赖賴龚龔文]\p{Script=Han}{2})(?!\p{Script=Han})/gu;
const NOT_HAN_NAMES = new Set(['方程式', '高中生', '高等教', '常用的', '任何人', '白血病', '金属性', '江苏省']);

// Text can hide a number or a name from every rule with characters nobody sees: a zero-width space, a soft hyphen,
// full-width digits, a joined "fi". They are made plain first. Everything else stays as it is.
const UNSEEN = /[\u0000-\u0008\u000b\u000e-\u001f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff\ufff0-\uffff]/g;
const ODD = /[\ufb00-\ufb06\uff01-\uff5e\u{1d400}-\u{1d7ff}]|(?![0-9])\p{Nd}/gu;
const SPACES = /[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g;
const plain = (char) => { const known = char.normalize('NFKC'); return /^\p{Nd}$/u.test(known) && !/\d/.test(known) ? String(digitOf(known)) : known; };
function digitOf(char) {
  // Every script's digits stand in one run of ten, zero first.
  let zero = char.codePointAt(0);
  while (/^\p{Nd}$/u.test(String.fromCodePoint(zero - 1)) && char.codePointAt(0) - zero < 9) zero -= 1;
  return char.codePointAt(0) - zero;
}
// A long run of encoded bytes, such as a picture inside a page or a notebook, cannot be checked, so it is left out.
const ENCODED = /(?:data:[\w/+.-]+;base64,)?[A-Za-z0-9+/_-]{400,}={0,2}|(?:[A-Za-z0-9+/]{60,76}\r?\n){6,}[A-Za-z0-9+/]*={0,2}/g;
// JSON and source code can write any letter as \u00e9. Quotes, slashes and control characters stay escaped, so JSON stays JSON.
const spelledOut = (text) => text.replace(/\\(?:u([0-9a-fA-F]{4})|[\s\S])/g, (whole, hex) => { const char = hex && String.fromCharCode(parseInt(hex, 16)); return char && (char > '\u007f' ? !/\p{Cs}/u.test(char) : /[\w@.+ -]/.test(char)) ? char : whole; });
// In those files a line break inside a string is written \n, which would join the next name as "nPriya". Same length, so
// what is found stays where it is.
const withBreaks = (text) => text.replace(/\\[\s\S]/g, (whole) => ({ '\\n': ' \n', '\\r': '  ', '\\t': ' \t' })[whole] ?? whole);
const tidy = (text) => spelledOut(String(text ?? '')).replace(/\r\n?|[\u0085\u2028\u2029]/g, '\n').replace(UNSEEN, '').replace(SPACES, ' ').replace(ODD, plain).replace(ENCODED, '[encoded data left out]');

// rows: { id, first, last, display, user, course, role }, one per person and course.
function buildPeople(rows, ownUser = '') {
  const people = new Map();
  for (const row of rows) {
    const person = people.get(row.id) || { name: `${row.first} ${row.last}`.trim() || row.display, first: partsOf(row.first), last: partsOf(row.last), forms: [], user: String(row.user || '').toLowerCase(), staffIn: new Set(), studentIn: new Set(), isStudent: false };
    if (STAFF_ROLE.test(row.role) && !/\bstudent\b/i.test(row.role)) person.staffIn.add(row.course);
    else { person.studentIn.add(row.course); person.isStudent = true; }
    const shown = partsOf(row.display);
    if (shown.length > 1) person.forms.push(shown);
    people.set(row.id, person);
  }
  const names = new Map();
  const firsts = new Map(); // who is called by a first name
  const longest = new Map();
  const users = new Map();
  for (const person of people.values()) {
    if (person.user && !users.get(person.user)?.isStudent) users.set(person.user, person);
    const { first, last } = person;
    for (const part of new Set(first.filter(isTelling))) firsts.set(part, [...(firsts.get(part) || []), person]);
    if (first.length && last.length) {
      person.forms.push([...first, ...last], [...last, ...first], [first[0], ...last], [...last, first[0]], [first[0], last.at(-1)], [last.at(-1), first[0]]);
      // People go by a second given name, or by half of a double surname.
      for (const one of first.filter(isTelling)) for (const other of last.filter(isTelling)) person.forms.push([one, other], [other, one]);
      // File names often run a name together.
      for (const joined of [first.join('') + last.join(''), last.join('') + first.join('')]) if (joined.length >= 8 || UNSPACED.test(joined)) person.forms.push([joined]);
    }
    for (const form of person.forms) {
      const key = form.join(' ');
      const known = names.get(key);
      if (!known) names.set(key, [person]); else if (!known.includes(person)) known.push(person);
      longest.set(form[0], Math.max(longest.get(form[0]) || 0, form.length));
    }
    delete person.forms;
  }
  const own = users.get(String(ownUser).toLowerCase()) || null;
  const called = own?.name.match(WORD)?.[0] || '';
  const unspaced = [...names].filter(([key]) => UNSPACED.test(key) && [...key].length > 1).map(([key, found]) => [key, found]).sort((a, b) => b[0].length - a[0].length);
  return { names, firsts, longest, users, unspaced, own, called, size: people.size };
}
const NOBODY = buildPeople([]);

// What can be hidden, and the tier each belongs to. The tiers are this tool's own: FIPPA has one definition and no levels.
const TIERS = {
  1: ['names', 'first-names', 'student-numbers', 'usernames', 'emails', 'phones', 'addresses', 'id-numbers', 'passwords', 'profiles'],
  2: ['birth-dates', 'age', 'gender', 'religion', 'ethnicity', 'marital-status', 'health', 'finances', 'criminal'],
  3: ['grades', 'groups'],
};
const CATEGORIES = [...Object.values(TIERS).flat(), 'staff'];
const CATEGORY_OF = { You: 'names', Student: 'names', Person: 'names', 'Student number': 'student-numbers', MacID: 'usernames', Email: 'emails', Phone: 'phones', Address: 'addresses', 'ID number': 'id-numbers', Password: 'passwords', 'Profile link': 'profiles', 'Birth date': 'birth-dates', Grade: 'grades', Group: 'groups' };
// Every category up to a tier, with some added and some left out. Staff names are not personal information under FIPPA
// (section 2 (3)), so they are in no tier.
function categoriesFor({ tier = 2, hide = [], leave = [] } = {}) {
  if (![1, 2, 3, '1', '2', '3'].includes(tier)) throw new Error('Use tier 1, 2 or 3.');
  if ([...hide, ...leave].some((one) => !CATEGORIES.includes(one))) throw new Error(`Unknown category. Choose from ${CATEGORIES.join(', ')}.`);
  const both = hide.find((one) => leave.includes(one));
  if (both) throw new Error(`"${both}" cannot be both hidden and left.`);
  const chosen = new Set([...Object.keys(TIERS).filter((one) => one <= tier).flatMap((one) => TIERS[one]), ...hide]);
  for (const one of leave) chosen.delete(one);
  return chosen;
}

// Someone acting in a professional role is not personal information: staff in the course at hand, or anywhere if they
// are never a student. A teaching assistant is a classmate in every other course.
const isStaff = (person, course) => person.staffIn.size > 0 && (!person.isStudent || (person.staffIn.has(course) && !person.studentIn.has(course)));

const digits = (text) => text.replace(/\D/g, '');
function luhn(number) {
  let sum = 0;
  [...number].reverse().forEach((digit, index) => { const n = Number(digit) * (index % 2 ? 2 : 1); sum += n > 9 ? n - 9 : n; });
  return sum % 10 === 0;
}

const EMAIL = /(?<![\p{L}\p{N}_.+-]|[\p{L}\p{N}_.+-]')(?!')[\p{L}\p{N}_.+'-]+(?:@|%40| ?[[(]at[\])] ?)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}[\p{L}\p{N}-]+/giu;
// "priya dot patel at mail dot example", written so that programs miss it.
const SPOKEN_MAIL = /(?<![\p{L}\p{N}_.+-])[\p{L}\p{N}_.+-]{1,40}(?: dot [\p{L}\p{N}_+-]{1,40}){0,3} at [\p{L}\p{N}-]{1,40}(?:(?: dot |\.)[\p{L}\p{N}-]{1,40}){0,3} dot (?:com|ca|org|net|edu|example)(?![\p{L}\p{N}])/giu;
const HANDLE = /\b(?:instagram|insta|twitter|snapchat|tiktok|discord|telegram|github|linkedin|facebook)\b[ \t]*(?:handle|user ?name|id)?[ \t]*(?:is|[:=])[ \t]*(@?[\w.#-]{3,40})(?<![.])(?![\w./])|(?<![\w@/.])(@[a-z][\w.]{2,30})(?![\w{(])/gi;
// A name or title alone is not enough to exempt a personal mailbox.
const STAFF_MAIL = /@(?:[\w-]+\.)*(?:mcmaster\.ca|[\w-]+\.edu(?:\.[a-z]{2})?|[\w-]+\.ac\.[a-z]{2}|(?:school|college|university)\.[a-z]+)$/i;
// An address that belongs to an office, not a person.
const OFFICE_MAIL = /^(?:info|support|help|helpdesk|contact|admin|office|registrar|admissions|library|noreply|no-reply|donotreply|sales|service|services|privacy|security|accessibility|webmaster|hello|team|press|media|jobs|careers|hr|billing|feedback|enquiries|inquiries)@/i;
const URL_TEXT = /https?:\/\/[^\s"'<>]+/g;
const PROFILE = /\b(?:https?:\/\/)?(?:[a-z]{2,3}\.)?(?:linkedin\.com\/in|facebook\.com|instagram\.com|tiktok\.com\/@|snapchat\.com\/add|twitter\.com|x\.com|threads\.net\/@|wa\.me|t\.me)\/?[\w.%+-]{2,}|\b(?:https?:\/\/)?(?:www\.)?(?:github\.com|gitlab\.com|discord\.com\/users)\/[\w-]{2,}(?![\w./-]*\/?[\w-])/gi;
const SECRET_PARAMETER = /[?&](?:pwd|password|passcode|passwd)=([^&#\s"'<>]+)/gi;
// [pattern, label type, optional test]. The value is the first group, or the whole match.
const LABELLED = [
  [SECRET_PARAMETER, 'Password'],
  [/[?&](?:phone|mobile|tel|telephone)=([^&#\s"'<>]+)/gi, 'Phone'],
  [/[?&](?:student[_-]?(?:id|number)|orgdefinedid)=(\d{3,})/gi, 'Student number'],

  [/\b(?:user[ _-]?name|netid|macid|utorid|wat[iI]am)\b[ \t]*(?:is\b|:|=)[ \t]*["'“]?([\p{L}\d_.-]+)/giu, 'MacID'],
  [/\bPIN\b[ \t]*(?:is|:|=)?[ \t]*(\d{4,8})\b/g, 'Password'],
  [/\b(?:S\.?I\.?N\.?|social insurance(?: number)?)\b[^\d\n]{0,20}(\d{3}[ -]?\d{3}[ -]?\d{3})(?!\d)/g, 'ID number'],
  [/\b(?:health card|OHIP|passport|driver'?s licen[cs]e|study permit|work permit|UCI)\b[^\d\n]{0,25}?\b((?:[A-Z]{1,4}[ -]?)?\d[\dA-Z -]{2,18}\d(?:[ -]?[A-Z]{2}\b)?)/gi, 'ID number'],
  [/\blicen[cs]e plate\b[^\d\n]{0,12}?\b([A-Z]{2,4}[ -]?\d{2,4}(?:[ -]?[A-Z]{1,3})?)\b/gi, 'ID number'],
  [/(?<![\d-])(\d{4}[ -]\d{3}[ -]\d{3}[ -]?[A-Z]{2})(?![\w-])/g, 'ID number'],
  [/\b(?:account|transit)[ \t]*(?:number|no\.?|#)[ \t]*:?[ \t]*(\d[\d -]{3,16}\d)/gi, 'ID number'],
  [/(?<![\d.-])(\d{4}([ -]?)\d{4}\2\d{4}\2\d{4}|3\d{3}[ -]?\d{6}[ -]?\d{5})(?![\d-])/g, 'ID number', (value) => luhn(digits(value))],
  [/\b(?:date of birth|birth ?date|birthday|born(?: on)?|d\.?o\.?b\.?)[ \t]*[:=-]?[ \t]*((?=[^\n|]{0,12}\d)[\p{L}\d][^\n|;]{3,24})/giu, 'Birth date', (value) => /\d{4}|\d[/-]\d|^(?:\d{1,2}(?:st|nd|rd|th)?[ \t]+)?(?:Jan|Feb|Mar|Apr|May|June?|July?|Aug|Sept?|Oct|Nov|Dec)[a-z]*\b/i.test(value)],
  [/\b(?:home|mailing|permanent|residential|street) address[ \t]*[:=-][ \t]*([^\n|]{6,100})/gi, 'Address'],
  [/\b(\d{1,6}[ \t]+(?:[\p{L}\d.'’-]{1,30}[ \t]+){1,5}(?:St|Street|Ave|Avenue|Rd|Road|Dr|Drive|Cres|Crescent|Blvd|Boulevard|Lane|Ln|Court|Crt|Ct|Way|Pl|Place|Terrace|Trail|Circle)\b[^\n]{0,60}\n?[^\n]{0,40}?\b[A-Z]\d[A-Z][ -]?\d[A-Z]\d)\b/gu, 'Address', (value) => !/\b1280 Main\b|\bL8S ?4/i.test(value)],
  [/((?:\b(?:Apt|Apartment|Unit|Suite)\.?[ \t]*#?\d{1,5}[A-Z]?,?[ \t]+)?(?<![\d.])\b\d{1,5}[A-Z]?[ \t]+(?:\p{Lu}[\p{L}'’.-]{1,30}[ \t]+){1,3}(?:Street|St|Avenue|Ave|Road|Rd|Crescent|Cres|Boulevard|Blvd|Drive|Dr|Court|Lane|Terrace)\b\.?(?:[ \t]+(?:North|South|East|West|[NSEW])\b\.?)?(?:,?[ \t]+(?:Apt|Apartment|Unit|Suite)\.?[ \t]*#?\d{1,5}[A-Z]?\b)?)/gu, 'Address', (value) => !/\b1280 Main\b/.test(value)],
  [/\b(P\.?[ \t]?O\.?[ \t]Box[ \t]+\d{1,6})\b/gi, 'Address'],
  [/(?<![\w-])([ABCEGHJ-NPRSTVXY]\d[A-Z][ ]\d[A-Z]\d)(?![\w-])/g, 'Address', (value) => !/^L8S 4/.test(value)],
  [/\b(?:student|stu|stud|person|employee)\.?[ \t]*(?:id|no\.?|num(?:ber)?|#)(?: number)?[ \t]*(?:is|[:#=])?[ \t]*(\d{6,10}|\d{3}[ -]\d{3}[ -]\d{3})(?!\d)/gi, 'Student number'],
];
// A line of a form: "Gender: F", or a table of two columns. [what the line says, type, category]
const FORM_LINES = [
  ['gender(?: identity)?|sex|(?:preferred )?pronouns?|sexual orientation', 'gender'], ['religion|religious affiliation', 'religion'], ['ethnicity|ethnic origin|race|nationality|citizenship', 'ethnicity'], ['marital status|family status', 'marital-status'],
  ['diagnos[ie]s|disabilit(?:y|ies)|medical (?:conditions?|history|notes?)|(?:academic )?accommodations?|allerg(?:y|ies)|medications?|mental health', 'health'],
  ['(?:(?:annual|household|family|gross|net) )?(?:income|salary)|balance owing|student loans?|OSAP', 'finances'], ['criminal (?:record|history|charges?)|convictions?', 'criminal'],
].map(([label, category]) => [new RegExp(`(?:^|\\n)[ \\t|*#>-]*(?:${label})[ \\t*]*(?:[:=][ \\t*]*([^\\n|]+)|[\\t|][ \\t]*([^\\n|\\t]+)[ \\t|]*(?=\\n|$))`, 'gi'), category]);
const NO_ANSWER = /^(?:n\/?a|none|-+|:?-+:?|tbd|count|number|total|n|frequency|percent(?:age)?|%)$/i;
const AGE = /\b(?:aged?|age is)[ \t]*[:=]?[ \t]*(\d{1,3})(?![\d.]|[ \t]*(?:s|h|d|hours?|days?|weeks?|months?|minutes?|%)\b)|\b(?:I am|I['’]m|(?:he|she)(?: is|['’]s)|they(?: are|['’]re))[ \t]+(\d{1,3})(?=[ -]years?[ -]old\b)|\b(\d{1,3})(?=[ -]years?[ -]old[ \t]+(?:man|woman|student|male|female|person|patient|boy|girl|child|client)\b)/gi;
const GRADE = /\b(?:grade|mark|score|GPA|average)s?\b[ \t]*(?:is|was|of|[:=])?[ \t]*(\d{1,3}(?:\.\d+)?(?:[ \t]?%|[ \t]?\/[ \t]?\d{1,4}(?:\.\d+)?)?|[A-DF][+-]?(?![\p{L}\d]))/giu;
const GROUP = /\b(?:group|team|tutorial|cohort|lab section|section)\b[ \t]*(?:[:#]|no\.?)?[ \t]*([A-Z]?\d{1,3})(?![\w.])|(?<![\w-])([TCL]\d{2})(?![\w-])/gi;
// Someone introduced by what they do, not by who they are. A teaching assistant is also somebody's classmate, so that
// holds only in the document that says so.
const NAMES_AFTER = "((?:\\p{Lu}[\\p{L}\\p{M}'’.-]*)(?: \\p{Lu}[\\p{L}\\p{M}'’.-]*){0,3})";
const STAFF_NAMED = [
  new RegExp(`(?<![\\p{L}\\d])(?:Prof(?:essor)?|Dr|Dean|Lecturer|Instructor)\\b(?: of Record)?\\.?[ \\t]?:?[ \\t]?${NAMES_AFTER}`, 'gu'),
  new RegExp(`(?<![\\p{L}\\d])(?:Teaching Assistant|TA|Coordinator|Lab Manager)s?[ \\t]?:?[ \\t]?${NAMES_AFTER}`, 'gu'),
];
// McMaster numbers are nine digits, and today's start with 400. Those are taken anywhere, also written 400 123 456; any
// other nine digits only when they stand alone. "400 500 600" is a row of round numbers.
const NUMBER_400 = /(?<!\d|\d\.)400\d{6}(?!\d)|(?<![\d.,]|\d[ -])400([ .-])(?!\d00\1\d00)(?:\d{3}\1\d{3}|\d{2}\1\d{4})(?![ -]?\d|[.,]\d)/g;
const NUMBER_ANY = /(?<![\d.\-/=]|\d,)\d{9}(?!\d|[.\-]\d)/g;
const NUMBER_SPACED = /(?<![\d.,]|\d[ -])\d{3}([ -])\d{3}\1\d{3}(?![ -]?\d|[.,]\d)/g;
// The university's own, whose words look like a name.
const OWN_ADDRESS = /\b1280 Main St(?:reet)?\b\.?(?: W(?:est)?\b\.?)?(?:,? Hamilton\b)?/g;
const PHONE = /(?<![\d.\-])(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\) ?|[2-9]\d{2}[.-])\d{3}[ .-]\d{4}(?!\d|[.-]\d)|(?<=\b(?:phone|tel|telephone|cell|mobile|text|call|whatsapp)\b[^\d\n]{0,12})(?:\+?1 ?)?[2-9]\d{2} ?\d{3} ?\d{4}(?!\d)|(?<![\w.])\+\d{1,3}[ .-]?(?:\d[ .-]?){7,12}\d(?!\d)/gi;
// Without a mark or a word that says so, only with a Canadian area code.
const PHONE_PLAIN = /(?<![\d.,\-/=]|\d )(?:1 )?(?:204|226|236|249|250|263|289|306|343|354|365|367|368|382|403|416|418|428|431|437|438|450|468|474|506|514|519|548|579|581|584|587|604|613|639|647|672|683|705|709|742|753|778|780|782|807|819|825|867|873|879|902|905)( ?)[2-9]\d{2}\1\d{4}(?![ -]?\d|[.,]\d)/g;
// McMaster's main line, and toll-free numbers.
const PUBLIC_PHONE = /^1?(?:9055259140|8(?:00|33|44|55|66|77|88)\d{7})/;
const NAME_LABEL = /(?:^|\n)[ \t|*#>-]*(?:(student(?:'s)? name|full name|name|names|submitted by|(?:group|team|lab) (?:members?|partners?)|partners?)|(authors?|written by|prepared by|created by|by))[ \t*]*[:|][ \t*]*([^\n|]{3,300})/gi;
const PROPER_NAME = /^(?:[\p{Lu}][\p{L}'’.-]*)(?:[ \t]+[\p{Lu}][\p{L}'’.-]*){1,3}$/u;
// Fields that hold a person in Avenue's own data, and in most other programs'.
const DATA_FIELD = /"((?:[A-Za-z]*User)?DisplayName|FirstName|MiddleName|LastName|UserName|Username|UniqueName|(?:External)?Email|OrgDefinedId|Pronouns|ProfileIdentifier|(?:PostingUser|User)(?:Id|Identifier|Name)|(?:first|last|full|middle|given|family|preferred|student)_?[nN]ame|student_?(?:[iI]d|[nN]umber)|e?-?mail|phone(?:_?[nN]umber)?|date_?[oO]f_?[bB]irth|dob|(?:home_?)?[aA]ddress)"\s*:\s*(?:"([^"\n]{1,200})"|(\d{3,}))/g;
const FIELD_TYPE = (field) => (/mail/i.test(field) ? 'Email' : /^User[nN]ame$|UniqueName/.test(field) ? 'MacID' : /OrgDefinedId|^student_?(?:id|number)/i.test(field) ? 'Student number'
  : /phone/i.test(field) ? 'Phone' : /birth|dob/i.test(field) ? 'Birth date' : /address/i.test(field) ? 'Address' : /Id(entifier)?$/.test(field) ? 'ID number' : 'Person');
// Beside its label, or where an address names a person.
const MACID_LABEL = /(?:\b(?:mac[ _-]?id|net[ _-]?id|utor[ _-]?id|wat[ _-]?iam|user ?name)\b[ \t]*(?:is|[:#=|])?[ \t]*|[?&](?:user(?:_?name|_?id)?|who|login|author|owner|student)=|\/~)([a-z][a-z0-9]{2,15})\b/gi;
const LABEL = /\[(?:Student|Person|Student number|MacID|Username|Email|Phone|ID number|Birth date|Address|Password|Private detail|Profile link|Grade|Group) \d+\]/g;

// A table of people also lists some who are on no class list, such as those who left the course. A row that ends the way
// the rows of known people do ("… T04 12 9:30 Gym") is a person too.
const ROSTER_ROWS = 5;
const MAX_ROW_NAME = 90;
const endingOf = (text) => text.trimEnd().replace(/\p{L}+|\d+|\s+|[^\p{L}\d\s]/gu, (part) => (/\p{L}/u.test(part) ? '\\p{L}+' : /\d/.test(part) ? '\\d+' : /\s/.test(part) ? '\\s+' : `\\u{${part.codePointAt(0).toString(16)}}`));

// The heading of a column that holds something personal, and what it is.
const COLUMNS = [
  [/^(?:first|given|preferred|legal first)[ _-]*names?$/i, 'first'],
  [/^(?:last|family|sur|legal last)[ _-]*names?$|^surname$/i, 'last'],
  [/^(?:(?:students?|participants?|patients?|clients?|employees?|candidates?|applicants?|members?|parents?|guardians?|emergency contacts?|attendees?|respondents?)(?:['’]s)?[ _-]*(?:full[ _-]*)?(?:names?)?|(?:full|display|legal|middle|maiden)[ _-]*names?|names?)$/i, 'Person'],
  [/^(?:(?:student|personal|school|work|mcmaster|university)[ _-]*)?e-?mail(?:[ _-]*address)?$/i, 'Email'],
  [/^(?:(?:home|cell|mobile|work|emergency)[ _-]*)?(?:phone|telephone|cell|mobile|tel)(?:[ _-]*(?:number|no\.?|#))?$/i, 'Phone'],
  [/^(?:student|employee|person|sis|org ?defined|orgdefined)[ _-]*(?:id|number|num|no\.?|#)$/i, 'Student number'],
  [/^(?:user[ _-]?name|user[ _-]?id|mac[ _-]?id|net[ _-]?id|login(?:[ _-]?id)?|utorid)$/i, 'MacID'],
  [/^(?:password|passcode|passwd|pwd|access[ _-]*code|enroll?ment[ _-]*key)$/i, 'Password'],
  [/^(?:(?:home|mailing|street|permanent)[ _-]*)?address(?:[ _-]*(?:line)?[ _-]*\d)?$|^(?:postal|zip)[ _-]*code$/i, 'Address'],
  [/^(?:date[ _-]*of[ _-]*birth|birth[ _-]*date|birthday|dob|d\.o\.b\.?)$/i, 'Birth date'],
  [/^(?:sin|social[ _-]*insurance(?:[ _-]*number)?|health[ _-]*card(?:[ _-]*(?:number|no\.?|#))?|passport(?:[ _-]*(?:number|no\.?|#))?)$/i, 'ID number'],
  [/^(?:gender(?:[ _-]*identity)?|sex|(?:preferred[ _-]*)?pronouns?|sexual[ _-]*orientation)$/i, 'Private detail', 'gender'],
  [/^(?:religion|religious[ _-]*affiliation)$/i, 'Private detail', 'religion'],
  [/^(?:ethnicity|ethnic[ _-]*origin|race|nationality|citizenship)$/i, 'Private detail', 'ethnicity'],
  [/^(?:marital|family)[ _-]*status$/i, 'Private detail', 'marital-status'],
  [/^(?:medical[ _-]*(?:conditions?|history|notes?)|diagnos[ie]s|disabilit(?:y|ies)|(?:academic[ _-]*)?accommodations?|allerg(?:y|ies)|medications?|mental[ _-]*health)$/i, 'Private detail', 'health'],
  [/^criminal[ _-]*(?:record|history|charges?)$/i, 'Private detail', 'criminal'],
  // These say something about a person only in a table that has people in it.
  [/^age(?:[ _-]*\(?(?:years?|yrs?)\)?)?$/i, 'Private detail', 'age'],
  [/^(?:(?:annual|household|family|gross|net)[ _-]*)?(?:income|salary)$|^(?:balance|tuition)[ _-]*owing$|^student[ _-]*loans?$|^osap$/i, 'Private detail', 'finances'],
  [/^(?:[\p{L}\d]+[ _-]*){0,3}(?:grade|mark|score|gpa|average|percentage)s?(?:[ _-]*\(?(?:%|\/?[ _-]*\d+|out of \d+)\)?)?$|^(?:quiz|lab|test|exam|midterm|assignment|project|final)[ _-]*\d*$/iu, 'Grade'],
  [/^(?:(?:lab|tutorial|lecture|course|project)[ _-]*)?(?:section|group|team|cohort)(?:[ _-]*(?:number|no\.?|#|name))?$|^tutorial$/i, 'Group'],
];
const NEEDS_PEOPLE = new Set(['age', 'finances', 'grades', 'groups']);
// Cell offsets always refer to the original text, even across quoted newlines and doubled quotes.
// Only an opening quote at a field boundary starts a quoted field. Markdown uses escaped pipes instead.
function recordAt(source, start, mark, strict = true) {
  const cells = [];
  let at = start;
  for (;;) {
    if (strict && (at - start > 1024 * 1024 || cells.length >= 16386)) throw Object.assign(new Error('Table row too large.'), { reason: 'large' });
    while (source[at] === ' ' || (mark !== '\t' && source[at] === '\t')) at += 1;
    const quoted = mark !== '|' && source[at] === '"';
    if (quoted) at += 1;
    const from = at;
    if (quoted) {
      while (at < source.length) {
        if (source[at] !== '"') { at += 1; continue; }
        if (source[at + 1] !== '"') break;
        at += 2;
      }
      if (at === source.length && strict) throw new Error('Unclosed table field.');
    }
    let to = at;
    if (quoted && at < source.length) at += 1;
    while (at < source.length && source[at] !== '\n' && source[at] !== mark) {
      if (mark === '|' && source[at] === '\\' && /[\\|]/.test(source[at + 1])) at += 1;
      at += 1;
    }
    if (strict && at - start > 1024 * 1024) throw Object.assign(new Error('Table row too large.'), { reason: 'large' });
    if (quoted && /\S/.test(source.slice(to + 1, at))) {
      if (strict) throw new Error('Invalid quoted table field.');
      to = at;
    }
    if (!quoted) {
      to = at;
      while (to > from && /\s/.test(source[to - 1])) to -= 1;
    }
    cells.push([from, to]);
    if (source[at] !== mark) return { cells, next: at + 1 };
    at += 1;
  }
}
const cellsOf = (line, mark) => recordAt(line, 0, mark, false).cells;

// Names that belong to a method, not to a person in the document: the Navier-Stokes equations, the Runge-Kutta method.
const TERM = /^['’]?s?[ \t\n]+(?:[a-z-]+[ \t]+)?(?:equation|method|theorem|law|number|distribution|test|model|effect|principle|algorithm|diagram|cycle|constant|coefficient|rule|function|transform|series|matrix|inequality|condition|process|relation|approximation|scheme|criterion|plot|curve|kinetics|isotherm|flow|scale|formula|identity|lemma|conjecture|decomposition|elimination|ratio|factor|force|potential|bridge|experiment|test|expansion|polynomial|modulus|circle|notation|correlation|regression|index|score)s?\b/;
const ONLY_NAMES = /^[ \t]*(?:#{1,6} |[-*] |\d{1,3}\. )?\p{Lu}[\p{L}\p{M}'’-]+,?[ \t]+(?:\p{Lu}\.?[ \t]+)?\p{Lu}[\p{L}\p{M}'’-]+(?:[ \t]+\p{Lu}[\p{L}\p{M}'’-]+)?[ \t]*$/u;
const KNOWN_PEOPLE = new Set(('isaac newton|albert einstein|marie curie|charles darwin|galileo galilei|nikola tesla|thomas edison|james watt|michael faraday|james maxwell|james clerk maxwell|max planck|niels bohr|werner heisenberg|erwin schrodinger|richard feynman|stephen hawking|alan turing|ada lovelace|grace hopper|john von neumann|claude shannon|carl friedrich gauss|leonhard euler|blaise pascal|rene descartes|pierre de fermat|gottfried leibniz|louis pasteur|gregor mendel|rosalind franklin|francis crick|james watson|linus pauling|dmitri mendeleev|robert boyle|antoine lavoisier|john dalton|ernest rutherford|enrico fermi|paul dirac|sadi carnot|lord kelvin|bernhard riemann|david hilbert|emmy noether|'
  + 'william shakespeare|jane austen|george orwell|karl marx|adam smith|john maynard keynes|john locke|immanuel kant|john stuart mill|sigmund freud|carl jung|jean piaget|ivan pavlov|abraham maslow|martin luther king|nelson mandela|mahatma gandhi|abraham lincoln|george washington|winston churchill|justin trudeau|mark carney|doug ford|donald trump|joe biden|barack obama|steve jobs|bill gates|elon musk|mark zuckerberg|jeff bezos|'
  + 'william osler|frederick banting|terry fox|henry ford|frank lloyd wright|leonardo da vinci|van der waals|new york|los angeles|san francisco|hong kong|new zealand|sri lanka|saudi arabia|el salvador|costa rica|puerto rico|south korea|north korea|prince edward island|st catharines|niagara falls|john hodgins|burke science|michael degroote|david braley|peter george|ron joyce|ivor wynne|divinity college').split('|'));

const LINK = /^(?:van|von|der|den|de|del|della|da|dos|das|di|la|le|el|al|bin|bint|ibn|abu|ul|ur|st|ter|ten|y)$/;
const NAME_GAP = /^(?:[ \t]{1,40}|_|[ \t]?[-‐‑][ \t]?|,[ \t]{0,2}|\.[ \t]?|[ \t]?[("“][ \t]?|[ \t]?[)"”][ \t]{0,2}|[ \t]{0,3}\n[ \t]{0,4})$/;
// Words after which a name is likely, so it needs less evidence there.
const GREETING = /(?<![\p{L}\d])(?:(hi|hello|hey|dear|thanks|thank you|regards|sincerely|cheers|best|yours truly|signed|mr|mrs|ms|mx|miss|dr|prof|professor)|(?:from|cc|attn|attention|by|with|partner|student|classmate|named))[.,:]?(?:[ \t]+|[ \t]*\n\s*)(?=(\p{Lu}[\p{L}\p{M}'’-]+(?:[ \t]+\p{Lu}[\p{L}\p{M}'’-]*\.?){0,3}))/giu;
// The line under "Thanks," is whoever wrote the message.
const SIGN_OFF = /(?<![\p{L}\d])(?:thanks|thank you|regards|sincerely|cheers|best|yours truly|signed)\b[^\n]{0,20}\n\s*(?=(\p{Lu}[\p{L}\p{M}'’.-]+(?:[ \t]+\p{Lu}[\p{L}\p{M}'’.-]*){0,2})[ \t]*(?:\n|$))/giu;
const NOT_NAMES = new Set('dear hi hello hey thanks thank regards sincerely cheers best mr mrs ms mx miss dr prof professor student students group team lab section course week class final midterm test quiz exam report assignment project tutorial lecture chapter figure table page january february march april may june july august september october november december ask tell email contact call meet see note please when then after before also both did does was monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun jan feb mar apr jun jul aug sep sept oct nov dec fall winter spring summer'.split(' '));
const PAIR = 2.5; // how much evidence two words together need

// Names nobody listed, told by the words themselves: known first and last names, and capitalized words that are not
// English. Returns [first word, last word, name] for each.
function guessNames(source, words, { lexicon, keepWords, isCode, isFree }) {
  const lowered = new Set();
  // Not the "priya" of an email address or a username, which would make Priya look like a word.
  for (const word of words) if (word.isLower && isFree(word.start, word.end) && !/[\d@/\\_.]/.test(source[word.start - 1] || '')) lowered.add(word.key);
  const known = new Map();
  // 0 for an ordinary word, up to 2 for a word that is only ever a name.
  const weigh = (word) => {
    const cached = known.get(word.key);
    if (cached !== undefined) return cached;
    const { key } = word;
    const flags = lexicon.flagsOf(key);
    const isName = (flags & (FIRST | LAST)) > 0 || isPinyin(key);
    const isOrdinary = (flags & ORDINARY) > 0 || (lowered.has(key) && !(flags & COMMON));
    let weight = 0;
    if (keepWords.has(key) || NOT_NAMES.has(key)) weight = 0;
    else if (isName) weight = !isOrdinary ? 2 : flags & COMMON ? 1.5 : 1;
    else if (!isCode && key.length > 2 && /^[\p{Script=Cyrillic}\p{Script=Greek}]+$/u.test(key)) weight = 1.5;
    else if (!isOrdinary && !isCode && key.length > 2 && /[aeiouy]/.test(key) && !/[aeiou]{4}|[^aeiouy]{6}/.test(key)) weight = 1.5;
    known.set(key, weight);
    return weight;
  };
  const isSolid = (word) => !/[\d@/\\]/.test(source[word.start - 1] || '') && !/[\d@/\\]/.test(source[word.end] || '') && !/^\.(?:com|ca|org|net|edu|gov|io|ai|co|app|dev|js|ts|py)\b/.test(source.slice(word.end, word.end + 5));
  // Capitals alone mean an acronym, unless the word is a known name.
  // JsonParser is code, McDonald is not.
  const isIdentifier = (word) => /\p{Ll}\p{Lu}/u.test(source.slice(word.start, word.end).replace(/^(?:Mc|Mac|De|Di|Du|La|Le|Van|Von|Fitz|O['’]?)(?=\p{Lu})/u, ''));
  const isAcronym = (word) => word.end - word.start < 5 && source.slice(word.start, word.end) === source.slice(word.start, word.end).toUpperCase() && !(lexicon.flagsOf(word.key) & (FIRST | LAST));
  const lineAt = (at) => { const start = source.lastIndexOf('\n', at) + 1; const end = source.indexOf('\n', at); return { start, end: end < 0 ? source.length : end, text: source.slice(start, Math.min(end < 0 ? source.length : end, start + 80)) }; };
  const found = [];
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].isLower || words[i].key.length < 2 || !isSolid(words[i])) continue;
    const start = isIdentifier(words[i]) && !lexicon.flagsOf(words[i].key) ? 0 : weigh(words[i]);
    if ((!start && !isIdentifier(words[i])) || isAcronym(words[i])) continue;
    let last = i;
    let sum = start;
    let count = 1;
    let least = start;
    let hasComma = false;
    for (let j = i + 1; j < words.length && count < 6; j += 1) {
      const gap = source.slice(words[j - 1].end, words[j].start);
      if (!NAME_GAP.test(gap)) break;
      if (gap.includes(',')) { if (hasComma || count > 1) break; hasComma = true; } // "Smith, John", but not a list
      if (gap.includes('.') && words[j - 1].key.length > 1) break;
      // A whole name on the next line is the next person.
      if (gap.includes('\n') && count > 1 && words[j + 1] && !words[j].isLower && !words[j + 1].isLower && /^[ \t]{1,3}(?:\p{Lu}\.?[ \t])?$/u.test(source.slice(words[j].end, words[j + 1].start)) && weigh(words[j]) && weigh(words[j + 1])) break;
      if (LINK.test(words[j].key) && j + 1 < words.length && !/\n/.test(gap)) continue;
      if (words[j].isLower) break;
      if (words[j].key.length === 1) continue; // an initial
      const weight = start && isSolid(words[j]) && !isAcronym(words[j]) && !isIdentifier(words[j]) ? weigh(words[j]) : 0;
      if (!weight || (/\n|[ \t]{3}/.test(gap) && (weight < 2 || least < 2))) break;
      sum += weight;
      least = Math.min(least, weight);
      count += 1;
      last = j;
    }
    if (count === 1) {
      // A name beside an English word is still a name when the two stand alone on their line, as on a title page.
      const line = lineAt(words[i].start);
      const alone = start === 2 && ONLY_NAMES.test(line.text) ? words.slice(Math.max(0, i - 3), i + 4).filter((word) => word.start >= line.start && word.end <= line.end && word.key.length > 1) : [];
      if ((alone.length === 2 || alone.length === 3) && !alone.some((word) => word.isLower || isAcronym(word) || NOT_NAMES.has(word.key) || keepWords.has(word.key)) && !TERM.test(` ${line.text.toLowerCase().split(/\s+/).slice(1).join(' ')}`)) {
        const from = words.indexOf(alone[0], Math.max(0, i - 3));
        if (!found.length || found.at(-1)[1] < from) { found.push([from, from + alone.length - 1, line.text.trim()]); i = Math.max(i, from + alone.length - 1); continue; }
      }
      // "JohnSmith" in the name of a file.
      const halves = /^(\p{Lu}\p{Ll}{2,})(\p{Lu}\p{Ll}{2,})$/u.exec(source.slice(words[i].start, words[i].end));
      if (halves && !(lexicon.flagsOf(words[i].key) & (FIRST | LAST)) && halves.slice(1).every((half) => lexicon.flagsOf(keyOf(half)) & (FIRST | LAST)) && halves.slice(1).some((half) => (lexicon.flagsOf(keyOf(half)) & COMMON) || !(lexicon.flagsOf(keyOf(half)) & ORDINARY))) found.push([i, i, halves.slice(1).join(' ')]);
      // A word that is only ever a first name is a person, also alone.
      else if (start === 2 && words[i].key.length > 3 && (lexicon.flagsOf(words[i].key) & FIRST) && !TERM.test(source.slice(words[i].end, words[i].end + 60))) found.push([i, i, source.slice(words[i].start, words[i].end)]);
      continue;
    }
    const inside = words.slice(i, last + 1).filter((word) => word.key.length > 1);
    // Words that are all English words are a name only when one is a first name: Rose Green, not Green Stone.
    const isOrdered = inside.some((word) => lexicon.flagsOf(word.key) & FIRST) && inside.every((word) => lexicon.flagsOf(word.key) & (FIRST | LAST));
    const isPlain = inside.every((word) => lexicon.flagsOf(word.key) & ORDINARY);
    const isPair = sum >= PAIR && (!isPlain || isOrdered);
    const parts = inside.map((word) => word.key);
    const text = source.slice(words[i].start, words[last].end);
    const isTerm = !(lexicon.flagsOf(parts[0]) & FIRST && !hasComma && !/[-‐-―]/.test(text)) && TERM.test(source.slice(words[last].end, words[last].end + 60));
    if (!isPair || isTerm || KNOWN_PEOPLE.has(parts.join(' '))) { if (isPair) i = last; continue; }
    const [before, after] = text.split(/\s*,\s*/);
    found.push([i, last, (after ? `${after} ${before}` : text).replace(/[\s_]+/g, ' ')]);
    i = last;
  }
  return { found, weigh };
}

const DEFAULT_CATEGORIES = categoriesFor();

// Staff nobody listed: "Professor Jane Smith", and after that Jane Smith, Smith and the email address.
function staffIn(source, people = NOBODY, patterns = STAFF_NAMED) {
  const found = [];
  for (const pattern of patterns) for (const match of source.matchAll(pattern)) {
    const parts = [];
    let end = 0;
    for (const word of match[1].matchAll(WORD)) { if (NOT_NAMES.has(keyOf(word[0]))) break; parts.push(keyOf(word[0])); end = word.index + word[0].length; }
    const whole = parts.filter((part) => part.length > 1);
    if (!whole.length || people.names.get(whole.join(' '))?.some((one) => one.isStudent)) continue;
    const start = match.index + match[0].length - match[1].length;
    found.push({ start, end: start + end, parts: whole });
  }
  return found;
}
// Those who are staff in every document once one says so.
const professorsIn = (source, people) => staffIn(source, people, STAFF_NAMED.slice(0, 1)).filter(({ parts }) => parts.length > 1).map(({ parts }) => parts.sort().join(' '));

// Everything personal in a text, as { start, end, type, value, person }, in order. `text` must have been through tidy().
// people: a class list from buildPeople. guess: 'all' looks for names nobody listed, 'tables' only for tables of them.
// ownNumber: the reader's own student number. keepWords: words never taken for a name. firstNames: also hide the first
// name of someone on the class list where it stands alone, which needs the lexicon. categories: what to hide, as given by
// categoriesFor. onUnsure: called with the start and end of a word that stays although it may be a first name.
function find(written, { people = NOBODY, ownNumber = '', course = '', isStudentWork = false, guess = '', lexicon = null, keepWords = new Set(), isCode = false, allMail = false, firstNames = true, categories = DEFAULT_CATEGORIES, onUnsure = null } = {}) {
  const source = isCode ? withBreaks(written) : written;
  const spans = [];
  const taken = new Uint8Array(source.length);
  const isFree = (start, end) => { for (let i = start; i < end; i += 1) if (taken[i]) return false; return true; };
  const keep = (start, end) => taken.fill(1, start, end);
  const hide = (start, end, type, value, person = null, category = CATEGORY_OF[type]) => {
    if (end <= start || !isFree(start, end)) return;
    // Something left on purpose is not taken for something else. A cell of free text can still hold a name.
    if (!categories.has(category)) { if (type !== 'Private detail' && type !== 'Address') keep(start, end); return; }
    keep(start, end);
    spans.push({ start, end, type, value, person });
  };
  // A cell or field that is personal as a whole, of which a part, such as a phone number, is already taken.
  const hideRest = (start, end, type, value, category) => {
    for (let from = start; from < end; from += 1) {
      let to = from;
      while (to < end && !taken[to]) to += 1;
      const piece = source.slice(from, to);
      if (/[\p{L}\d]/u.test(piece)) hide(from + piece.search(/[\p{L}\d]/u), from + piece.search(/[^\p{L}\d]*$/u), type, value, null, category);
      from = to;
    }
  };
  const hidePerson = (start, end, person, category) => hide(start, end, person === people.own ? 'You' : person.isGuess ? 'Person' : 'Student', person === people.own ? 'name' : person.name, person, category);
  const isLeft = (found) => !categories.has('staff') && found.every((one) => isStaff(one, course));
  // A name nobody listed. The reader's own first name is known, also alone.
  const hideGuess = (start, end) => { const value = source.slice(start, end); const isOne = partsOf(value).length < 2; const category = categories.has('names') && isOne ? 'first-names' : 'names'; const known = isOne ? alone.get(partsOf(value)[0]) : null; if (staff.has(keyOf(value))) { keep(start, end); return; } if (people.own && keyOf(value) === people.own.first[0]) hidePerson(start, end, people.own, category); else if (known) hidePerson(start, end, known, category); else hide(start, end, 'Person', value, null, category); };
  const hideUser = (start, end, person) => hide(start, end, person === people.own ? 'You' : 'MacID', person === people.own ? 'MacID' : person.user, person);
  const hideNumber = (start, end) => { const value = digits(source.slice(start, end)); if (value === ownNumber) hide(start, end, 'You', OWN_NUMBER); else hide(start, end, 'Student number', value); };

  for (const match of source.matchAll(LABEL)) keep(match.index, match.index + match[0].length);
  if (people.called) for (const own of ['', "'s MacID", "'s email", `'s ${OWN_NUMBER}`].map((rest) => `[${people.called}${rest}]`)) for (let at = source.indexOf(own); at !== -1; at = source.indexOf(own, at + 1)) keep(at, at + own.length);

  // An explicit secret can contain punctuation, addresses or a whole phrase.
  // Take it before the ordinary email and office exceptions have claimed it.
  if (categories.has('passwords')) for (const match of source.matchAll(/(?<![?&])\b(?:password|passcode|passwd|access code|enroll?ment key)\b["'”]?[ \t]*(?:is\b|:|=)[ \t]*("[^"\n]*"|'[^'\n]*'|“[^”\n]*”|[^\n]+)/gi)) {
    const raw = match[1].trimEnd();
    const quoted = /^("[^"]*"|'[^']*'|“[^”]*”)$/u.test(raw);
    const value = quoted ? raw.slice(1, -1) : raw;
    const start = match.index + match[0].length - match[1].length + Number(quoted);
    hide(start, start + value.length, 'Password', value);
  }

  const staff = new Set();
  const staffNames = [];
  for (const { start, end, parts } of guess === 'all' && !categories.has('staff') ? staffIn(source, people) : []) {
    keep(start, end);
    staff.add(parts.at(-1)).add([...parts].sort().join(' '));
    staffNames.push(parts);
  }
  const isStaffMail = (local) => { const written = keyOf(local).replace(/[^a-z]/g, ''); return staffNames.some((parts) => { const last = parts.at(-1); const first = parts.length > 1 ? parts[0] : ''; return first ? [first + last, last + first, first[0] + last, last + first[0], last].includes(written) : written.length - last.length <= 1 && (written.startsWith(last) || written.endsWith(last)); }); };

  for (const match of source.matchAll(OWN_ADDRESS)) keep(match.index, match.index + match[0].length);
  const strangers = new Set(); // where an email of someone unknown stands, left alone unless a table shows it is a student's
  for (const match of source.matchAll(EMAIL)) {
    const [written] = match;
    const end = match.index + written.length;
    const [user, domain] = written.replace(/%40| ?[[(]at[\])] ?/i, '@').split('@');
    const address = user + '@' + domain.toLowerCase();
    const local = user.toLowerCase();
    const matches = people.names.get(partsOf(local.replace(/[._]/g, ' ')).join(' '));
    const account = people.users.get(local);
    const person = account?.isStudent ? account : matches?.find((one) => one.isStudent) || account || matches?.[0];
    if (STAFF_MAIL.test(address) && (person ? isLeft([person]) : isStaffMail(local))) { keep(match.index, end); strangers.add(match.index); }
    else if (person) hide(match.index, end, person === people.own ? 'You' : 'Email', person === people.own ? 'email' : address, person);
    else if ((allMail && !OFFICE_MAIL.test(address)) || PERSONAL_MAIL.test(address) || (isStudentWork && /mcmaster\.ca$/i.test(address))) hide(match.index, end, 'Email', address);
    else { keep(match.index, end); strangers.add(match.index); }
  }
  for (const match of source.matchAll(SPOKEN_MAIL)) hide(match.index, match.index + match[0].length, 'Email', match[0].toLowerCase().replace(/ dot /g, '.').replace(' at ', '@'));
  if (guess === 'all' && !isCode) for (const match of source.matchAll(HANDLE)) {
    const value = match[1] || match[2].replace(/\.+$/, '');
    // "@param" and "@media" are not people.
    if (!match[1] && !value.split(/[^\p{L}]+/u).some((part) => { const flags = part.length > 2 ? lexicon.flagsOf(keyOf(part)) : 0; return (flags & (FIRST | LAST)) && !(flags & ORDINARY); })) continue;
    const start = match.index + match[0].lastIndexOf(value);
    hide(start, start + value.length, 'Profile link', value.toLowerCase());
  }
  for (const [pattern, type, test] of LABELLED) {
    for (const match of source.matchAll(pattern)) {
      const value = match[1].trimEnd();
      const start = match.index + match[0].lastIndexOf(match[1]);
      if (test && !test(value)) continue;
      if (type === 'Student number') hideNumber(start, start + value.length);
      else if ((type === 'Password' || type === 'MacID') && isFree(start, start + value.length)) hide(start, start + value.length, type, value);
      else hideRest(start, start + value.length, type, value);
    }
  }
  for (const [pattern, category] of FORM_LINES) for (const match of source.matchAll(pattern)) {
    const value = (match[1] ?? match[2]).replace(/[\s*]+$/, '');
    if (!value || NO_ANSWER.test(value) || COLUMNS.some(([heading]) => heading.test(value))) continue;
    const start = match.index + match[0].lastIndexOf(value);
    if (categories.has(category)) hideRest(start, start + value.length, 'Private detail', value, category);
  }
  for (const [pattern, type, category] of [[AGE, 'Private detail', 'age'], [GRADE, 'Grade', 'grades'], [GROUP, 'Group', 'groups']]) if (categories.has(category)) for (const match of source.matchAll(pattern)) {
    const value = match.slice(1).find(Boolean);
    const start = match.index + match[0].lastIndexOf(value);
    hide(start, start + value.length, type, value, null, category);
  }
  for (const match of source.matchAll(NUMBER_400)) hideNumber(match.index, match.index + match[0].length);
  // An address is full of long numbers that name a page, not a person.
  const addresses = [...source.matchAll(URL_TEXT)].map((match) => [match.index, match.index + match[0].length]);
  const inAddress = (at) => {
    let low = 0;
    let high = addresses.length;
    while (low < high) { const middle = (low + high) >> 1; if (addresses[middle][1] <= at) low = middle + 1; else high = middle; }
    return low < addresses.length && addresses[low][0] <= at;
  };
  for (const match of source.matchAll(NUMBER_ANY)) if (!inAddress(match.index)) hideNumber(match.index, match.index + match[0].length);
  for (const match of source.matchAll(NUMBER_SPACED)) if (luhn(digits(match[0]))) hide(match.index, match.index + match[0].length, 'ID number', digits(match[0]));
  for (const pattern of [PHONE, PHONE_PLAIN]) for (const match of source.matchAll(pattern)) if (!PUBLIC_PHONE.test(digits(match[0])) && !inAddress(match.index)) hide(match.index, match.index + match[0].length, 'Phone', digits(match[0]));

  for (const [key, found] of people.unspaced) if (!isLeft(found)) for (let at = source.indexOf(key); at !== -1; at = source.indexOf(key, at + 1)) hidePerson(at, at + key.length, found.includes(people.own) ? people.own : found[0]);
  if (guess === 'all') for (const match of source.matchAll(HAN_NAME)) if (!NOT_HAN_NAMES.has(match[0]) && !keepWords.has(match[0])) hide(match.index, match.index + match[0].length, 'Person', match[0]);

  // Full names. The longest match wins, and a staff name uses up its words so no classmate is seen inside it.
  const words = [];
  for (const match of source.matchAll(WORD)) words.push({ key: keyOf(match[0]), start: match.index, end: match.index + match[0].length, isLower: /^\p{Ll}/u.test(match[0]) });
  const named = new Set();
  const between = (j) => source.slice(words[j - 1].end, words[j].start);
  // The longest name that starts at word i, or null. `skip` is one word to pass over.
  const nameAt = (i, skip) => {
    const most = people.longest.get(words[i].key) || 0;
    let best = null;
    let form = '';
    for (let j = i, count = 0; j < words.length && count < most; j += 1) {
      if (j > i && !GAP.test(between(j))) break;
      if (j === skip || words[j].key.length === 1) continue; // a middle initial
      form = count ? `${form} ${words[j].key}` : words[j].key;
      count += 1;
      const found = people.names.get(form);
      if (found) best = { found, last: j };
    }
    return best;
  };
  // Columns with a heading that says what they hold, cell by cell, so a table keeps its shape.
  for (const { start, end, type, value, category } of columnsOf(source)) {
    const known = type === 'Person' ? people.names.get(partsOf(value).join(' ')) || people.names.get(partsOf(value).reverse().join(' ')) : null;
    if (type === 'Email' && strangers.delete(start)) taken.fill(0, start, end);
    const from = spans.length;
    if (!known) hideRest(start, end, type, value, category);
    else if (isLeft(known)) keep(start, end);
    else { const person = known.includes(people.own) ? people.own : known[0]; hidePerson(start, end, person); named.add(person); }
    if (type === 'Person') for (let i = from; i < spans.length; i++) spans[i].explicitName = true;
  }
  if (people.size) for (let i = 0; i < words.length; i += 1) {
    if (!people.longest.has(words[i].key)) continue;
    let best = nameAt(i);
    // A nickname or middle name that the class list does not have: "John (Jack) Smith", "John Paul Smith".
    if (!best && i + 2 < words.length && !words[i + 1].isLower && ASIDE.test(between(i + 1)) && ASIDE.test(between(i + 2))) best = nameAt(i, i + 1);
    if (!best) continue;
    const { found, last } = best;
    // "will power" is not Will Power, but classmates do write names in lower case.
    if (!isStudentWork && (words[i].isLower || words[last].isLower)) continue;
    const person = found.includes(people.own) ? people.own : found[0];
    // A classmate who shares a name with someone teaching elsewhere is still a classmate.
    if (isLeft(found)) keep(words[i].start, words[last].end);
    else { hidePerson(words[i].start, words[last].end, person); named.add(person); }
    i = last;
  }

  // "Isaac Newton" is not the Isaac in this class: a last name follows, on the same line.
  const startsOtherName = (i) => {
    let j = i + 1;
    while (words[j]?.key.length === 1) j += 1; // an initial
    if (!words[j] || words[j].isLower || !/^(?:[ \t]{1,2}|-)(?:\p{Lu}\.?[ \t]?){0,2}$/u.test(source.slice(words[i].end, words[j].start))) return false;
    const flags = lexicon.flagsOf(words[j].key);
    return !NOT_NAMES.has(words[j].key) && ((flags & LAST) > 0 || !(flags & ORDINARY));
  };

  const guessed = guess && lexicon ? guessNames(source, words, { lexicon, keepWords, isCode, isFree }) : { found: [] };
  const guesses = new Map();
  const singles = [];
  for (const [first, last, name] of guessed.found) {
    if (partsOf(name).length < 2) { singles.push(words[first]); continue; }
    const key = partsOf(name).sort().join(' ');
    if (staff.has(key)) { if (guess === 'all') keep(words[first].start, words[last].end); continue; }
    if (!guesses.has(key)) guesses.set(key, { name, first: partsOf(name), last: [], isGuess: true });
    if (guess === 'all') { hidePerson(words[first].start, words[last].end, guesses.get(key)); named.add(guesses.get(key)); }
  }
  // "priya patel handed it in late": a first and a last name that are no words at all, also without capitals.
  if (guess === 'all' && !isCode) for (let i = 0; i + 1 < words.length; i += 1) {
    const [one, other] = [words[i], words[i + 1]];
    if (!one.isLower || !other.isLower || !/^(?: |, )$/.test(source.slice(one.end, other.start)) || LINK.test(one.key) || LINK.test(other.key) || keepWords.has(one.key) || keepWords.has(other.key)) continue;
    const [first, last] = source[one.end] === ',' ? [other, one] : [one, other];
    const [a, b] = [first, last].map(({ key }) => (key.length > 2 ? lexicon.flagsOf(key) : 0));
    if (!(a & FIRST) || !(b & LAST) || (a | b) & ORDINARY) continue;
    const key = [one.key, other.key].sort().join(' ');
    if (staff.has(key) || !isFree(one.start, other.end)) continue;
    if (!guesses.has(key)) guesses.set(key, { name: `${source.slice(first.start, first.end)} ${source.slice(last.start, last.end)}`, first: [first.key, last.key], last: [], isGuess: true });
    hidePerson(one.start, other.end, guesses.get(key));
    named.add(guesses.get(key));
  }

  // Once a document names someone, their first name, last name or MacID alone is that person too.
  const alone = new Map();
  for (const person of named) for (const part of [...person.first, ...person.last]) if (isTelling(part) && !alone.has(part) && !(person.isGuess && guessed.weigh({ key: part }) < 1.5 && !((lexicon.flagsOf(part) & (FIRST | LAST)) && !(lexicon.flagsOf(part) & ORDINARY)))) alone.set(part, person);
  if (guess === 'all') for (const match of source.matchAll(GREETING)) {
    const at = match.index + match[0].length;
    const parts = [];
    for (const part of match[2].matchAll(WORD)) {
      if (!/^\p{Lu}/u.test(part[0]) || NOT_NAMES.has(keyOf(part[0]))) break;
      parts.push({ weight: guessed.weigh({ key: keyOf(part[0]) }), end: at + part.index + part[0].length });
    }
    while (parts.length && !parts.at(-1).weight) parts.pop();
    if (!match[1] && parts.length === 1 && !(lexicon.flagsOf(keyOf(source.slice(at, parts[0].end))) & (FIRST | LAST))) continue;
    if (!parts.length || Math.max(...parts.map(({ weight }) => weight)) < (match[1] ? 1 : 1.5) || TERM.test(source.slice(parts.at(-1).end, parts.at(-1).end + 60))) continue;
    hideGuess(at, parts.at(-1).end);
  }

  if (guess === 'all') for (const match of source.matchAll(SIGN_OFF)) {
    const at = match.index + match[0].length;
    if (!(match[1].match(WORD) || []).some((word) => NOT_NAMES.has(keyOf(word)))) hideGuess(at, at + match[1].length);
  }

  if (alone.size) for (const word of words) {
    const person = word.isLower ? null : alone.get(word.key);
    if (person) hidePerson(word.start, word.end, person, categories.has('names') && (person.isGuess ? keyOf(person.name.match(WORD).at(-1)) !== word.key : person.first.includes(word.key)) ? 'first-names' : 'names');
  }

  if (guess === 'all') for (const { start, end } of singles) hideGuess(start, end);

  // A classmate's first name with no last name near. It may be another person with that name, so it gets a label of its own.
  if (firstNames && categories.has('first-names') && lexicon && people.firsts.size) for (const [i, word] of words.entries()) {
    const found = word.isLower ? null : people.firsts.get(word.key);
    if (!found || NOT_NAMES.has(word.key) || keepWords.has(word.key) || (lexicon.flagsOf(word.key) & EVERYDAY)) continue;
    if (isLeft(found)) continue;
    const written = source.slice(word.start, word.end);
    if ((written.length < 5 && written === written.toUpperCase()) || TERM.test(source.slice(word.end, word.end + 60)) || startsOtherName(i)) continue;
    hideGuess(word.start, word.end);
  }

  // A few words in a script without capitals, in a text that is mostly Latin, are often a name.
  if (onUnsure && !isCode) {
    const others = words.filter(({ start, end }) => UNSPACED.test(source.slice(start, end).replace(/\p{M}/gu, '')));
    if (others.length * 20 < words.length || others.length < 4) for (const { start, end } of others) if (isFree(start, end)) onUnsure(start, end);
  }

  // "I asked Grace": a first name that is also a word, in the middle of a sentence, where a word would have no capital.
  if (onUnsure && lexicon && categories.has('first-names')) for (const [i, word] of words.entries()) {
    if (word.isLower || word.key.length < 3 || NOT_NAMES.has(word.key) || keepWords.has(word.key) || !isFree(word.start, word.end)) continue;
    const flags = lexicon.flagsOf(word.key);
    const isAmong = /[\p{Ll},]['’)]? $/u.test(source.slice(Math.max(0, word.start - 3), word.start)) && !/^[ -]\p{Lu}/u.test(source.slice(word.end, word.end + 2)) && source.slice(word.start, word.end) !== source.slice(word.start, word.end).toUpperCase();
    if (people.firsts.has(word.key) ? !isLeft(people.firsts.get(word.key)) && !startsOtherName(i) : (isAmong && (flags & FIRST) && (flags & COMMON) && !TERM.test(source.slice(word.end, word.end + 60)))
      // "P. Patel" may be a classmate or the author of a book.
      || ((flags & LAST) && !(flags & ORDINARY) && (/(?<![\p{L}\d])\p{Lu}\.? ?$/u.test(source.slice(Math.max(0, word.start - 4), word.start)) || /^, ?\p{Lu}(?:\.|(?![\p{L}\d]))/u.test(source.slice(word.end, word.end + 4))))) onUnsure(word.start, word.end);
  }

  const labelledIds = new Set([...source.matchAll(MACID_LABEL)].map((match) => match.index + match[0].length - match[1].length));
  if (people.size || labelledIds.size) for (const match of source.matchAll(/(?<![\p{L}\p{N}@.-])[a-z][a-z0-9]{2,15}(?![\p{L}\p{N}@])/giu)) {
    const person = people.users.get(match[0].toLowerCase());
    const isLabelled = labelledIds.has(match.index);
    if (!person) { if (isLabelled && /\d/.test(match[0])) hide(match.index, match.index + match[0].length, 'MacID', match[0].toLowerCase()); continue; }
    if (isLeft([person])) continue;
    // Many MacIDs are also words, so letters alone count only beside a label, for the student, or for someone named here.
    if (isLabelled || (person === people.own && match[0].length > 3) || (named.has(person) && !inAddress(match.index)) || (/\d/.test(match[0]) && match[0].length > 4)) hideUser(match.index, match.index + match[0].length, person);
  }

  if (named.size >= ROSTER_ROWS || guesses.size >= ROSTER_ROWS) {
    const known = spans.filter((span) => span.person).map(({ start, end, person }) => ({ start, end, person }));
    if (guess === 'tables') for (const [first, last, name] of guessed.found) if (guesses.has(partsOf(name).sort().join(' '))) known.push({ start: words[first].start, end: words[last].end, person: guesses.get(partsOf(name).sort().join(' ')) });
    known.sort((a, b) => a.start - b.start);
    const rows = [];
    let next = 0;
    for (const { 0: line, index: start } of source.matchAll(/[^\n]+/g)) {
      const row = { line, start, person: null, ending: '' };
      for (; next < known.length && known[next].start < start + line.length; next += 1) { row.person = known[next].person; row.ending = line.slice(Math.max(0, known[next].end - start)); }
      rows.push(row);
    }
    const endings = new Map();
    for (const { person, ending } of rows) if (person && ending.length < MAX_ROW_NAME && /\d/.test(ending)) endings.set(endingOf(ending), (endings.get(endingOf(ending)) || 0) + 1);
    // The commonest ending first: a rarer one can begin with a middle name that no class list has.
    const usual = [...endings].filter(([, count]) => count >= ROSTER_ROWS).sort((a, b) => b[1] - a[1]).map(([ending]) => new RegExp(`${ending}\\s*$`, 'u'));
    for (const { line, start, person } of usual.length ? rows : []) {
      if (line.length > MAX_ROW_NAME * 2) continue;
      const length = usual.find((ending) => ending.test(line))?.exec(line).index;
      if (!length || length > MAX_ROW_NAME) continue;
      const pieces = [...line.slice(0, length).matchAll(/[^\s,|()]*@[^\s,|()]+|[^\s,|()-]+/g)].map((match) => ({ text: match[0], start: start + match.index, end: start + match.index + match[0].length }));
      let name = null;
      const hideName = () => { if (name) { if (person) hidePerson(name.start, name.end, person); else hide(name.start, name.end, 'Person', source.slice(name.start, name.end)); } name = null; };
      for (const piece of pieces) {
        const isLast = piece === pieces.at(-1);
        if (strangers.has(piece.start)) { taken.fill(0, piece.start, piece.end); hideName(); hide(piece.start, piece.end, 'Email', piece.text.toLowerCase()); }
        else if (!isFree(piece.start, piece.end) || !/\p{L}/u.test(piece.text)) hideName();
        else if (isLast && pieces.length > 1 && /^[a-z][a-z0-9]{2,15}$/.test(piece.text)) { hideName(); hide(piece.start, piece.end, 'MacID', piece.text); }
        else name = { start: name?.start ?? piece.start, end: piece.end };
      }
      hideName();
    }
  }

  // A column of usernames beside the names: "[Person 4] patelp12 C02".
  const beside = [];
  for (const span of spans) {
    if (!span.person && span.type !== 'Person') continue;
    const match = /^[ \t|,]{1,20}([a-z][a-z0-9]{2,15})(?![\p{L}\p{N}'’@.-])([^\n]{0,90})/u.exec(source.slice(span.end, span.end + 130));
    if (match) beside.push({ start: span.end + match[0].length - match[1].length - match[2].length, value: match[1], isRow: /\d/.test(match[2]), isWord: !/\d/.test(match[1]) && (!lexicon || (lexicon.flagsOf(match[1]) & ORDINARY) > 0) });
  }
  if (beside.filter(({ isWord }) => !isWord).length >= ROSTER_ROWS) for (const { start, value, isRow, isWord } of beside) if (isRow || !isWord) hide(start, start + value.length, 'MacID', value);

  for (const match of source.matchAll(NAME_LABEL)) {
    if (match[2] && !isStudentWork) continue; // the author of a course handout is a professional or a public figure
    let at = match.index + match[0].length - match[3].length;
    for (const piece of match[3].split(/(,|;|&|\/|\*|\band\b)/)) {
      const name = piece.trim();
      const start = at + piece.indexOf(name);
      if (PROPER_NAME.test(name)) hide(start, start + name.length, 'Person', name);
      at += piece.length;
    }
  }
  for (const match of written.matchAll(DATA_FIELD)) {
    const value = match[2] ?? match[3];
    const start = match.index + match[0].lastIndexOf(value);
    hideRest(start, start + value.length, FIELD_TYPE(match[1]), value);
  }
  for (const match of source.matchAll(PROFILE)) hide(match.index, match.index + match[0].length, 'Profile link', match[0].toLowerCase());
  // "Priya P.": the first letter of the last name goes with the first name.
  for (const span of spans) {
    if (!['Person', 'Student'].includes(span.type) || partsOf(source.slice(span.start, span.end)).length > 1) continue;
    const initial = /^ \p{Lu}\.(?=[\s,;:!?)]|$)/u.exec(source.slice(span.end, span.end + 4));
    if (initial && isFree(span.end, span.end + initial[0].length)) { keep(span.end, span.end + initial[0].length); span.end += initial[0].length; }
  }
  return spans.sort((a, b) => a.start - b.start);
}

function* columnsOf(source) {
  let header = null;
  for (let at = 0; at < source.length;) {
    const end = source.indexOf('\n', at);
    const line = source.slice(at, end < 0 ? source.length : end);
    if (!line.trim()) { at += line.length + 1; continue; }
    // Never guess a new header from a data row. An answer can itself look like a heading.
    if (!header || (header.mark && !line.includes(header.mark) && !line.trimStart().startsWith('"'))) {
      header = headerOf(line);
      at += line.length + 1;
      continue;
    }
    const { mark, columns, categories } = header;
    const { cells, next } = recordAt(source, at, mark);
    at = next;
    const read = (index) => (cells[index] ? source.slice(...cells[index]) : '');
    const first = columns.indexOf('first');
    const last = columns.indexOf('last');
    const name = [read(first), read(last)].filter(Boolean).join(' ');
    for (const [index, type] of columns.entries()) {
      const value = read(index);
      if (!type || !value || /^:?-+:?$/.test(value)) continue;
      const isName = type === 'first' || type === 'last';
      if ((isName || type === 'Person') && !/\p{L}/u.test(value)) continue;
      yield { start: cells[index][0], end: cells[index][1], type: isName ? 'Person' : type, value: isName ? name : value, category: categories[index] };
    }
  }
}
function headerOf(line) {
  for (const mark of ['\t', ',', ';', '|', '']) {
    if (mark ? !line.includes(mark) : line.length > 64) continue;
    const cells = cellsOf(line, mark).map((cell) => line.slice(...cell).replace(/^[#* ]+|[* ]+$/g, ''));
    if (mark && cells.length < 2) continue;
    const known = cells.map((cell) => cell.length <= 60 && COLUMNS.find(([pattern]) => pattern.test(cell)));
    if (!mark && !['Private detail', 'Password', 'MacID', 'Email', 'Phone', 'Student number'].includes(known[0]?.[1])) continue;
    const columns = known.map((one) => one?.[1] || '');
    const categories = known.map((one) => one && (one[2] || CATEGORY_OF[one[1]] || 'names'));
    const isPeople = columns.some((type, index) => type && type !== 'Person' && !NEEDS_PEOPLE.has(categories[index])) || cells.some((cell) => /^(?!names?$)/i.test(cell) && COLUMNS[2][0].test(cell)) || cells.some((cell) => /\b(?:grade|mark|score|section|attendance|group|team|signature|role|position|job title)\b/i.test(cell));
    if (columns.some((type, index) => type && !NEEDS_PEOPLE.has(categories[index])) && isPeople) return { mark, columns, categories };
  }
  return null;
}

// Puts labels in place of the spans. labelFor(type, value) gives the label, or null for a value marked as not personal.
// Returns the new text and how often each label was used.
function replace(source, spans, labelFor) {
  const found = new Map();
  let out = '';
  let at = 0;
  for (const { start, end, type, value } of spans) {
    const label = labelFor(type, value);
    if (!label) continue;
    out += source.slice(at, start) + label;
    at = end;
    found.set(label, (found.get(label) || 0) + 1);
  }
  return { text: at ? out + source.slice(at) : source, found };
}

function redact(text, { labelFor, ...options }) {
  const source = tidy(text);
  return replace(source, find(source, options), labelFor);
}

function fieldInfo(field) {
  const name = field.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  const column = COLUMNS.find(([pattern]) => pattern.test(name));
  if (column) {
    const type = ['first', 'last'].includes(column[1]) ? 'Person' : column[1];
    return { type, category: column[2] || CATEGORY_OF[type] };
  }
  if (/^(?:[a-z]*userdisplayname|uniquename|externalemail|profileidentifier|(?:postinguser|user)(?:id|identifier|name))$/i.test(field)) {
    const type = FIELD_TYPE(field);
    return { type, category: CATEGORY_OF[type] };
  }
}

module.exports = { fieldInfo, redact, find, replace, categoriesFor, TIERS, CATEGORIES, tidy, buildPeople, headerOf, cellsOf, recordAt, keyOf, withBreaks, professorsIn, TERM, OWN_NUMBER };
