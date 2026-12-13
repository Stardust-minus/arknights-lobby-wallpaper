// util/pinyin.js — pinyin initials of an operator name (阿米娅 → AMY) for search and the A–Z index, from the browser's
// own Chinese collation (ICU zh pinyin order): a character's initial is the last boundary character (the first
// character of each letter in that order) that sorts at or before it. A polyphone takes ICU's reading; FIX corrects
// the names that read otherwise.

const LETTERS = 'ABCDEFGHJKLMNOPQRSTWXYZ';
const FIRST = '阿八嚓咑妸发旮哈丌咔垃妈拏噢妑七呥仨他屲夕丫帀';
const FIX = { 重岳: 'CY' };

let col = null;
try { col = new Intl.Collator('zh-Hans-CN-u-co-pinyin'); } catch { col = null; }
const memo = new Map();

function initialOf(ch) {
  if (/[a-z0-9]/i.test(ch)) return ch.toUpperCase();
  if (!col || !/[㐀-鿿豈-﫿]/.test(ch)) return '';
  let hit = memo.get(ch);
  if (hit !== undefined) return hit;
  hit = '';
  for (let i = 0; i < FIRST.length; i++) {
    if (col.compare(FIRST[i], ch) <= 0) hit = LETTERS[i]; else break;
  }
  memo.set(ch, hit);
  return hit;
}

/** 'AMY' for 阿米娅; letters and digits kept as they are (upper case), other symbols dropped. */
export function initials(s) {
  if (!s) return '';
  const t = String(s).normalize('NFKC');
  if (FIX[t]) return FIX[t];
  return [...t].map(initialOf).join('');
}

/** Pinyin order (for sorting names). */
export function comparePinyin(a, b) {
  return col ? col.compare(a || '', b || '') : String(a || '').localeCompare(String(b || ''));
}
