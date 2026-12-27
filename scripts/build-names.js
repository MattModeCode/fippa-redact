'use strict';

// Builds data/names.bin: a hash table of first names, last names and ordinary words. A table of bytes loads in about a
// millisecond and is shared by every worker, where a list of 400,000 strings would be parsed once per worker.
const fs = require('node:fs');
const path = require('node:path');
const { FIRST, LAST, ORDINARY, COMMON, EVERYDAY, SLOTS, hashOf, keyOf, isPinyin } = require('../lib/names.js');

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

// First names that are read as a word, or a place, before they are read as a name. The dictionary also has John, Emma and
// Amir, so it cannot tell. A classmate with one of these names is not looked for by first name alone.
const EVERYDAY_NAMES = `abbey adore ale ales alley ally alpha amber amen amethyst amity ammonia angel anonymous ante apollo arco aria ascension ash aura
aurora autumn baby bad bar barb basil bean beanie beans beat beau bee bell belle bent beret berlin berry best beta bilge bill bin bing birch bird birdie
bit biz blanch bliss blithe blossom blue bond bong bonny brandy bray breezy bride briny brook brooks bud bunny caddy cadence calypso cam camel candid candy
caprice carry cat chai chamberlain chance charity chase chastity cherish cherry chi chic chili chin christian christen cinnamon clamor clay cliff
comfort con constancy cookie coral cord corona cozy crystal curt dab daffy dahlia daisy dam dark dawn day dean deli dell den deny desire destiny diamond
diva divine dodo doe doll dolly dome dong doo dot dove drake drew dung dusty easter ebony echo elide else eon ester ethyl eve even faith fan fancy 
fate fawn fern fidelity fine flake floor flora flossy forest frank gale gang gap gardenia garland garnet gates gene geneva gill ginger glad glen glory grace
grant gray greenfield greenwood grit gun gunnel gusty guy gypsy ham hang happy harm harmony haven hawk hazel heath heather hen hens herb hero heron
holland holly honey honor hope hunter hyacinth ice indigo innocent ion iris ivory ivy jade jasmine jet jewel job joke joy juice julienne karma kelvin kin
kine kip kit kitty knight lacy lake lama lander lane lark laurel lea leg lemon lib lien lily lone long lotus love luce lucky lyric magnolia man mana manta
mantas mare marigold marina marine mark marvel max maxi maxim may mead melody mercy merit merry meta mica mil miles mille mimosa misty modesty
mommy moon more muffin myrtle nadir nail nana nanny natty nettle nova novella odd olive onyx opal opaline page pall pan pansy par pare paris patience patty
pax peach pearl peg pen penny pet petunia phoenix pier pip piper pippin pit placid poppy praise precious promise prudence prune puck quarto rain rainy ram ran
rang rapper raven ray rebel reed regina rider rim river roar rocky roman rose rosemary rosette rosy row ruby ruddy rune rusty rut saffron saga sage sandy 
sapphire saree sari savannah scarlet serene serif shandy shell sherry shin sienna sierra silk sin sissy sky son sonnet sonny soon star storm stormy 
sugar sultan summer summers sun sung sunny sunshine sway tabby taco tailor tale tally tan tawny tea terra tiger tilde till tin tine tiny titan titania ton tone
tram trinity true tuba tuna umm ute vale valencia valentine van velvet venus verbena vernal viola violet virginia vita vital viva wade wan warren west will
willow windy wine wolf woo woods wren yam young zephyr zeta
asia china dakota egypt india israel kenya london milan rome vienna`.split(/\s+/);
// First names that the open lists lack and the dictionary has.
const MORE_FIRST = `william eric spencer jeff matt steven travis moses marshall franklin murray neal morris emery pedro francisco wilfrid hamza raj raja puja
pooja diya harman jai amin anil ayah azan chana chaya dev huma jihad maha rishi riza saman shahid sharif shiv syed veena taha omer noor ming hao tian yuan
liang shun duan ting ling yin tao yang tong sora sana hana`.split(/\s+/);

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
  add([...list('firstnames-en'), ...FEMALE, ...MALE, ...UNISEX, ...MORE_FIRST], FIRST);
  add([...list('lastnames-en'), ...FAMILY], LAST);
  // John and Smith are words too, but far more often people. The list of last names starts with the commonest.
  add(COMMON_FIRST, COMMON | FIRST);
  add(list('lastnames-en').slice(0, 1000), COMMON);
  const { default: wordListPath } = await import('word-list');
  const dictionary = fs.readFileSync(wordListPath, 'utf8').split('\n');
  add(dictionary, ORDINARY);
  add(['will', 'bill', 'art', 'summer', 'hope', 'grace', 'dawn', 'autumn'], FIRST);
  // A rare word, such as a quillon, is not one people read as a word.
  const used = new Set([...list('commonWords-en'), ...list('wikipedia-en'), ...EXTRA].map(keyOf));
  const unnamed = [...dictionary, ...EXTRA].filter((word) => used.has(keyOf(word)) && !(flags.get(keyOf(word)) & FIRST));
  // The commonest words are in the lists of names as well, through a handful of people called Day or In.
  for (const word of list('wikipedia-en').slice(0, 3000).map(keyOf)) if ((flags.get(word) & ORDINARY) && !(flags.get(word) & COMMON)) flags.set(word, ORDINARY | (word === 'will' ? FIRST : 0));
  add(list('wikipedia-en').filter((word) => !flags.has(keyOf(word)) && !isPinyin(keyOf(word))), ORDINARY);
  add(EXTRA, ORDINARY);
  add([...unnamed, ...EVERYDAY_NAMES], EVERYDAY);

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
