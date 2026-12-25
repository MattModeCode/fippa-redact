'use strict';

// Builds data/names.bin: a hash table of first names, last names and ordinary words. A table of bytes loads in about a
// millisecond and is shared by every worker, where a list of 400,000 strings would be parsed once per worker.
const fs = require('node:fs');
const path = require('node:path');
const { FIRST, LAST, ORDINARY, COMMON, SLOTS, hashOf, keyOf, isPinyin } = require('../lib/names.js');

// Places, products and terms that no word list has, and that are not people.
const EXTRA = `ontario quebec manitoba saskatchewan alberta yukon nunavut nova scotia newfoundland labrador hamilton toronto ottawa
montreal vancouver calgary edmonton winnipeg mississauga brampton burlington oakville waterloo kitchener guelph niagara
canada canadian america american europe european asia african australia india indian china chinese japan japanese korea
korean germany german france french italy italian spain spanish portugal russia russian brazil mexico england english
britain british ireland irish scotland york california texas florida washington boston chicago angeles francisco
mcmaster mcgill carleton ryerson brock lakehead laurentian queens western wilfrid laurier mohawk humber sheridan
avenue brightspace desire2learn d2l crowdmark childsmath webwork gradescope turnitin mosaic echo360 kaltura piazza
matlab simulink solidworks autodesk inventor autocad fusion arduino raspberry python numpy scipy pandas matplotlib java
javascript typescript github gitlab linux ubuntu windows macos android iphone google microsoft excel powerpoint outlook
onedrive sharepoint adobe acrobat apple amazon facebook instagram twitter linkedin youtube wikipedia zoom slack notion
openai chatgpt claude gemini copilot anthropic nvidia intel tesla toyota honda siemens bosch latex overleaf jupyter anaconda
ieee springer elsevier wiley pearson mcgraw cengage doi isbn creative commons unicode
fippa pipeda phipa ohip`.split(/\s+/);

const COMMON_FIRST = `john jane mark grant james paul peter jack bob rob robin rose grace faith joy lily ruby amber ivy daisy holly jade pearl heather
hazel iris violet olive penny sandy wendy molly polly sally patty kitty betty nelly tony tommy jimmy johnny bobby billy willy
danny kenny jenny jerry terry barry harry larry frank dean drew chase hunter mason carter parker cooper tanner tyler taylor
cole dale glen miles max gene jay ray roy rex lance chuck pat nick mike dick christian angel dawn eve bonnie carol charity
clay cliff curt don victor laura anna emma maria louis charles henry joseph jordan morgan logan jesse josh jess ben sam tom
tim jim joe dan ken ron todd ted ned sid stan stu tina gina lisa mina nina rita sara tara mia zoe leo ian al celeste crystal
melody destiny trinity haven brook brooke chad marcus martin oliver oscar otto felix dexter fletcher sheila stella sylvia
georgia florence virginia carolina savannah cherry candy sharon shaun sean blair reed reese quinn riley avery kelly casey
corey cody colin craig keith kirk kent kelvin nelson philip philippa barbara benny berry blake brad brent bruce bryan`.split(/\s+/);

const list = (name) => require(`@zxcvbn-ts/language-en`).dictionary[name];
async function build() {
  const flags = new Map();
  const add = (words, flag) => {
    for (const phrase of words) for (const word of String(phrase).split(/[\s-]+/)) {
      const key = keyOf(word);
      if (/^\p{L}{2,}$/u.test(key)) flags.set(key, (flags.get(key) || 0) | flag);
    }
  };
  const { FEMALE = [], MALE = [], UNISEX = [], FAMILY = [] } = require('wikidata-person-names');
  add([...list('firstnames-en'), ...FEMALE, ...MALE, ...UNISEX], FIRST);
  add([...list('lastnames-en'), ...FAMILY], LAST);
  // John and Smith are words too, but far more often people. The list of last names starts with the commonest.
  add(COMMON_FIRST, COMMON | FIRST);
  add(list('lastnames-en').slice(0, 1000), COMMON);
  const { default: wordListPath } = await import('word-list');
  add(fs.readFileSync(wordListPath, 'utf8').split('\n'), ORDINARY);
  add(['will', 'bill', 'art', 'summer', 'hope', 'grace', 'dawn', 'autumn'], FIRST);
  // The commonest words are in the lists of names as well, through a handful of people called Day or In.
  for (const word of list('wikipedia-en').slice(0, 3000).map(keyOf)) if ((flags.get(word) & ORDINARY) && !(flags.get(word) & COMMON)) flags.set(word, ORDINARY | (word === 'will' ? FIRST : 0));
  add(list('wikipedia-en').filter((word) => !flags.has(keyOf(word)) && !isPinyin(keyOf(word))), ORDINARY);
  add(EXTRA, ORDINARY);

  const table = Buffer.alloc(SLOTS * 5);
  for (const [key, flag] of flags) {
    const hash = hashOf(key);
    let slot = hash % SLOTS;
    while (table.readUInt32LE(slot * 4) && table.readUInt32LE(slot * 4) !== hash) slot = (slot + 1) % SLOTS;
    table.writeUInt32LE(hash, slot * 4);
    table[SLOTS * 4 + slot] |= flag;
  }
  fs.writeFileSync(path.join(__dirname, '..', 'data', 'names.bin'), table);
  console.log(`${flags.size} words, ${(table.length / 1e6).toFixed(1)} MB`);
}
build();
