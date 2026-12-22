import table from '../../vendor/pinyin.js';

// Search for people who only half remember a name: words in any order, missing or extra characters,
// homophones, full or abbreviated pinyin and typos all match. Closer matches rank first.
const HAN = /\p{Script=Han}/u;
const HINT_WEIGHT = 0.55, MIN_SCORE = 0.4, KEEP_RATIO = 0.5;
let readings;
function readingsOf(char) {
  if (!readings) {
    readings = new Map();
    for (const row of table.split(' ')) {
      const [, syllable, chars] = /^([a-z]+)(.+)$/.exec(row);
      for (const item of chars) readings.set(item, [...(readings.get(item) || []), syllable]);
    }
  }
  return readings.get(char) || [];
}

const normalize = text => String(text || '').normalize('NFKC').toLowerCase().trim();
const pieces = text => text.match(/\p{Script=Han}+|[^\p{Script=Han}\P{L}]+|\p{N}+/gu) || [];

// A unit is one Chinese character with its readings, or one whole word or number.
function parse(value) {
  const text = normalize(value);
  const units = pieces(text).flatMap(piece => HAN.test(piece)
    ? [...piece].map(char => ({ char, sounds: readingsOf(char) })) : [{ sounds: [piece] }]);
  return { text, units, chars: new Set([...text].filter(char => HAN.test(char))), sounds: new Set(units.flatMap(unit => unit.char ? unit.sounds : [])) };
}

function scoreHan(term, target, weightOf, alone) {
  if (target.text.includes(term)) return 1;
  const chars = [...term];
  let hits = 0, matched = 0, total = 0, pairs = 0;
  for (const [index, char] of chars.entries()) {
    const quality = target.chars.has(char) ? 1 : readingsOf(char).some(sound => target.sounds.has(sound)) ? 0.7 : 0;
    const weight = weightOf(char);
    total += weight;
    matched += weight * quality;
    if (quality) hits++;
    if (index && target.text.includes(chars[index - 1] + char)) pairs++;
  }
  // Half a word may be misremembered, but one stray character out of two says nothing unless other words back it up.
  if (hits < (alone && chars.length < 3 ? chars.length : Math.ceil(chars.length / 2))) return 0;
  return matched / total * (0.75 + 0.2 * pairs / Math.max(1, chars.length - 1));
}

// Spell the term along the units, each giving its whole sound or just its beginning: "sousuo", "ss", "sousk".
function scoreSpelling(term, units) {
  const seen = new Map();
  const walk = (at, index, gaps) => {
    if (at === term.length) return 0;
    if (index >= units.length) return -Infinity;
    const key = `${at}:${index}:${gaps}`;
    if (seen.has(key)) return seen.get(key);
    // Skipped units cost a little, and only terms long enough to stay specific may skip.
    let best = at && gaps < 3 && term.length > 2 ? walk(at, index + 1, gaps + 1) - 0.08 : -Infinity;
    for (const sound of units[index].sounds) {
      let length = 0;
      while (length < sound.length && term[at + length] === sound[length]) {
        length++;
        const partial = length === sound.length ? 1 : length / sound.length * 0.5;
        best = Math.max(best, length / term.length * partial * 0.2 + walk(at + length, index + 1, gaps));
      }
    }
    seen.set(key, best);
    return best;
  };
  let best = 0;
  for (let start = 0; start < units.length; start++) best = Math.max(best, 0.7 + walk(0, start, 0) + (start ? 0 : 0.03));
  return best;
}

// Smallest edit distance (swapped neighbours count once) from the term to any run of sounds that starts at a unit.
function typos(term, units, limit) {
  let best = limit + 1;
  const first = Array.from({ length: term.length + 1 }, (_, i) => i);
  for (let start = 0; start < units.length; start++) {
    let row = first;
    for (let index = start; index < units.length && Math.min(...row) < best; index++) {
      const ends = units[index].sounds.map(sound => {
        let older, previous = row;
        for (let i = 0; i < sound.length; i++) {
          const next = [previous[0] + 1];
          for (let j = 1; j <= term.length; j++) {
            next[j] = Math.min(previous[j] + 1, next[j - 1] + 1, previous[j - 1] + (sound[i] === term[j - 1] ? 0 : 1));
            if (older && j > 1 && sound[i] === term[j - 2] && sound[i - 1] === term[j - 1]) next[j] = Math.min(next[j], older[j - 2] + 1);
          }
          older = previous;
          previous = next;
          best = Math.min(best, next[term.length]);
        }
        return previous;
      });
      if (ends.length) row = ends.reduce((a, b) => a.map((value, i) => Math.min(value, b[i])));
    }
  }
  return best;
}

function scoreWord(term, target) {
  const words = target.units.filter(unit => !unit.char).map(unit => unit.sounds[0]);
  if (words.includes(term)) return 1;
  if (words.some(word => word.startsWith(term))) return 0.95;
  if (target.text.includes(term)) return 0.85;
  if (/\p{N}/u.test(term)) return 0;
  const spelled = scoreSpelling(term, term.length > 1 ? target.units : target.units.slice(0, 1));
  if (spelled >= 0.6 || term.length < 4) return Math.max(0, spelled);
  const limit = term.length < 8 ? 1 : 2, distance = typos(term, target.units, limit);
  return Math.max(spelled, distance > limit ? 0 : 0.75 - distance * 0.1);
}

// items: { title, hints } in their usual order. Returns the matching ones, best first; equal scores keep that order.
export function searchTabs(query, items) {
  const text = normalize(query);
  if (!text) return items.slice();
  const terms = pieces(text);
  const entries = items.map(item => ({ item, title: parse(item.title), hints: (item.hints || []).map(parse) }));
  // Characters found in few names identify a session better than ones found everywhere.
  const weightOf = char => {
    const count = entries.filter(entry => entry.title.chars.has(char)).length;
    return count ? 0.4 + 0.6 * Math.log((entries.length + 1) / count) / Math.log(entries.length + 1) : 0.4;
  };
  const weights = new Map(terms.flatMap(term => HAN.test(term) ? [...term] : []).map(char => [char, weightOf(char)]));
  const scoreTerm = (term, target) => HAN.test(term) ? scoreHan(term, target, char => weights.get(char), terms.length === 1) : scoreWord(term, target);
  const size = term => HAN.test(term) ? [...term].length : Math.max(1, Math.min(4, term.length / 2));
  const total = terms.reduce((sum, term) => sum + size(term), 0);
  const scored = entries.map(({ item, title, hints }) => {
    // The query exactly as typed beats everything, more so the more of the name it covers.
    if (title.text.includes(text)) return { item, score: 1.1 + 0.1 * text.length / title.text.length };
    let score = 0;
    for (const term of terms) {
      const hint = Math.max(0, ...hints.map(target => scoreTerm(term, target)));
      score += size(term) * Math.max(scoreTerm(term, title), hint >= 0.8 ? hint * HINT_WEIGHT : 0);
    }
    return { item, score: total ? score / total : 0 };
  });
  const floor = Math.max(MIN_SCORE, KEEP_RATIO * Math.max(0, ...scored.map(entry => entry.score)));
  return scored.filter(entry => entry.score >= floor).sort((a, b) => b.score - a.score).map(entry => entry.item);
}
