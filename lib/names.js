'use strict';

// Tells names from ordinary words, using a table built from open lists (see scripts/build-names.js).
const assets = require('./assets.js');

const FIRST = 1;
const LAST = 2;
const ORDINARY = 4;
const COMMON = 8;
const EVERYDAY = 16; // a word people read as a word, also with a capital: Will, Mark, Grace, but not John or Emma
const SLOTS = 786433; // a prime, about twice the number of words

const keyOf = (word) => word.normalize('NFKD').replace(/[\p{M}'’]/gu, '').toLowerCase();

function hashOf(key) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
  return (hash >>> 0) || 1; // 0 marks an empty slot
}

// Chinese names in Latin letters are one or two of these syllables, more than any list holds.
const SYLLABLES = 'a ai an ang ao ba bai ban bang bao bei ben beng bi bian biao bie bin bing bo bu ca cai can cang cao ce cen ceng cha chai chan chang chao che chen cheng chi chong chou chu chuai chuan chuang chui chun chuo ci cong cou cu cuan cui cun cuo da dai dan dang dao de deng di dian diao die ding diu dong dou du duan dui dun duo e en er fa fan fang fei fen feng fo fou fu ga gai gan gang gao ge gen geng gong gou gu gua guai guan guang gui gun guo ha hai han hang hao he hei hen heng hong hou hu hua huai huan huang hui hun huo ji jia jian jiang jiao jie jin jing jiong jiu ju juan jue jun ka kai kan kang kao ke ken keng kong kou ku kua kuai kuan kuang kui kun kuo la lai lan lang lao le lei leng li lia lian liang liao lie lin ling liu long lou lu lv luan lun luo ma mai man mang mao mei men meng mi mian miao mie min ming miu mo mou mu na nai nan nang nao ne nei nen neng ni nian niang niao nie nin ning niu nong nu nuan nuo ou pa pai pan pang pao pei pen peng pi pian piao pie pin ping po pu qi qia qian qiang qiao qie qin qing qiong qiu qu quan que qun ran rang rao re ren reng ri rong rou ru ruan rui run ruo sa sai san sang sao se sen sha shai shan shang shao she shei shen sheng shi shou shu shua shuai shuan shuang shui shun shuo si song sou su suan sui sun suo ta tai tan tang tao te teng ti tian tiao tie ting tong tou tu tuan tui tun tuo wa wai wan wang wei wen weng wo wu xi xia xian xiang xiao xie xin xing xiong xiu xu xuan xue xun ya yan yang yao ye yi yin ying yo yong you yu yuan yue yun za zai zan zang zao ze zei zen zeng zha zhai zhan zhang zhao zhe zhen zheng zhi zhong zhou zhu zhua zhuan zhuang zhui zhun zhuo zi zong zou zu zuan zui zun zuo'.split(' ').sort((a, b) => b.length - a.length);
const PINYIN = new RegExp(`^(?:${SYLLABLES.join('|')}){1,2}$`);
const isPinyin = (key) => key.length > 1 && PINYIN.test(key);

// shared: the table another thread already loaded.
function loadNames(shared) {
  let buffer = shared;
  if (!buffer) {
    const bytes = assets.nameTable();
    buffer = new SharedArrayBuffer(bytes.length);
    new Uint8Array(buffer).set(bytes);
  }
  const hashes = new Uint32Array(buffer, 0, SLOTS);
  const flags = new Uint8Array(buffer, SLOTS * 4);
  return {
    buffer,
    flagsOf(key) {
      const hash = hashOf(key);
      for (let slot = hash % SLOTS; hashes[slot]; slot = (slot + 1) % SLOTS) if (hashes[slot] === hash) return flags[slot];
      return 0;
    },
  };
}

module.exports = { loadNames, keyOf, hashOf, isPinyin, FIRST, LAST, ORDINARY, COMMON, EVERYDAY, SLOTS };
