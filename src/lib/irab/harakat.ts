/**
 * «الحركات»: the harakat of a word, letter by letter, and the sentence that
 * goes back to the analyzer once the visitor has set them. The app's
 * lib/features/irab/utils/harakat_editing.dart, kept in step with it.
 *
 * The analyzer keeps every haraka that was written, so the edited words
 * travel inside the sentence as typed and the other words stay as they were.
 */

export const FATHA = 'َ';
export const DAMMA = 'ُ';
export const KASRA = 'ِ';
export const SUKUN = 'ْ';
export const FATHATAN = 'ً';
export const DAMMATAN = 'ٌ';
export const KASRATAN = 'ٍ';
export const SHADDA = 'ّ';

export const VOWELS = [FATHA, DAMMA, KASRA, SUKUN, FATHATAN, DAMMATAN, KASRATAN];

const ALIF = 'ا';
const MAQSURA = 'ى';
const TA_MARBUTA = 'ة';
const HAMZA = 'ء';
const HAMZA_ON_ALIF = 'أ';
const TATWEEL = 'ـ';

/** Harakat, shadda, sukun, and the dagger alif and its neighbours. */
const MARK = /[ً-ٰٕ]/;
const MARKS = /[ً-ٰٕ]/g;
const TOKEN = /[\p{L}\p{M}\p{N}]+/gu;

/** One letter of a word with the marks written on it. */
export interface Letter {
  base: string;
  /** A short vowel, a sukun or a tanween (one of VOWELS), or null. */
  vowel: string | null;
  shadda: boolean;
  /** Other marks kept as written (the dagger alif of «هٰذا»). */
  extra: string;
}

export const letterText = (l: Letter): string => `${l.base}${l.shadda ? SHADDA : ''}${l.vowel ?? ''}${l.extra}`;

/**
 * A word as letters. Tanween fath sits on the letter before its alif
 * («كتابًا»), however it was written («كتاباً»), so changing that letter's
 * vowel is one tap.
 */
export function split(word: string): Letter[] {
  const out: Letter[] = [];
  for (const c of word) {
    if (c === TATWEEL) continue;
    if (!MARK.test(c)) { out.push({ base: c, vowel: null, shadda: false, extra: '' }); continue; }
    const last = out[out.length - 1];
    if (!last) continue;
    if (VOWELS.includes(c)) last.vowel = c;
    else if (c === SHADDA) last.shadda = true;
    else last.extra += c;
  }
  if (out.length >= 2) {
    const seat = out[out.length - 1];
    const before = out[out.length - 2];
    if ((seat.base === ALIF || seat.base === MAQSURA) && seat.vowel === FATHATAN
      && (before.vowel === null || before.vowel === FATHA)) {
      before.vowel = FATHATAN;
      seat.vowel = null;
    }
  }
  return out;
}

export const join = (letters: Letter[]): string => letters.map(letterText).join('');

/**
 * The letter a learner most often wants to change: the last one that
 * carries a vowel (the case ending), else the last letter.
 */
export function defaultIndex(letters: Letter[]): number {
  for (let i = letters.length - 1; i >= 0; i--) if (letters[i].vowel !== null) return i;
  return Math.max(0, letters.length - 1);
}

/**
 * The letters with `vowel` on the one at `index` (null removes it).
 *
 * Tanween fath brings its alif and loses it with the tanween: «كتابٌ» to
 * «كتابًا» and back. No alif after ة, after a hamza that follows an alif
 * («ماءً»), after a hamza seated on an alif («ملجأً»), or on a word that
 * already ends in an alif or ى.
 */
export function withVowel(letters: Letter[], index: number, vowel: string | null): Letter[] {
  const out = letters.map((l) => ({ ...l }));
  if (index < 0 || index >= out.length) return out;
  const letter = out[index];
  const last = out[out.length - 1];
  const hadSeat = letter.vowel === FATHATAN && index === out.length - 2
    && last.base === ALIF && last.vowel === null && !last.shadda;
  letter.vowel = vowel;
  if (hadSeat && vowel !== FATHATAN) out.pop();
  if (vowel === FATHATAN && index === out.length - 1) {
    const afterAlif = index > 0 && out[index - 1].base === ALIF;
    const needsSeat = letter.base !== TA_MARBUTA && letter.base !== ALIF && letter.base !== MAQSURA
      && letter.base !== HAMZA_ON_ALIF && !(letter.base === HAMZA && afterAlif);
    if (needsSeat) out.push({ base: ALIF, vowel: null, shadda: false, extra: '' });
  }
  return out;
}

export function withShadda(letters: Letter[], index: number, on: boolean): Letter[] {
  const out = letters.map((l) => ({ ...l }));
  if (index >= 0 && index < out.length) out[index].shadda = on;
  return out;
}

/** The words of a sentence as the analyzer counts them, one card each. */
export const tokens = (sentence: string): string[] => sentence.match(TOKEN) ?? [];

/**
 * The sentence with the words in `words` (by word number) replaced,
 * everything else (the other words, the punctuation) as it was written.
 *
 * When the sentence does not have `cardWords.length` words (the analyzer
 * corrected it into a different count), the cards' own words are used,
 * without their harakat so that only `words` read as set by the visitor.
 */
export function replaceWords(sentence: string, words: Map<number, string>, cardWords: string[]): string {
  const matches = [...sentence.matchAll(TOKEN)];
  if (matches.length === cardWords.length) {
    let out = '';
    let at = 0;
    matches.forEach((m, i) => {
      const word = words.get(i);
      if (word === undefined) return;
      out += sentence.slice(at, m.index) + word;
      at = m.index! + m[0].length;
    });
    return out + sentence.slice(at);
  }
  return cardWords.map((w, i) => words.get(i) ?? w.replace(MARKS, '')).join(' ');
}
