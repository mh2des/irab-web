/**
 * «الحركات»: one sheet for the whole sentence. The visitor taps the word the
 * analyzer did not vocalize the way they mean, then the letter (its last
 * vowelled one is already chosen), then the haraka. Several words can be set;
 * they go back as one analysis. The app's haraka_sheet.dart.
 */
import * as H from './harakat';
import { esc } from './render';
import * as I from './icons';
import type { Strings } from './strings';

const MARKS: [string, keyof Strings['harakaNames']][] = [
  [H.FATHA, 'fatha'], [H.DAMMA, 'damma'], [H.KASRA, 'kasra'], [H.SUKUN, 'sukun'],
  [H.FATHATAN, 'fathatan'], [H.DAMMATAN, 'dammatan'], [H.KASRATAN, 'kasratan'],
];

/**
 * Opens the sheet inside `root` (so the tools' tokens apply) and resolves
 * with the words that changed, by word number, or null when it was closed
 * without a change. `countsNote` tells an account with a daily allowance
 * that the new analysis is one of the day's.
 */
export function openHarakaSheet(root: HTMLElement, words: string[], s: Strings, countsNote: boolean): Promise<Map<number, string> | null> {
  return new Promise((resolve) => {
    const letters = words.map(H.split);
    const initial = letters.map(H.join);
    let word: number | null = null;
    let letter = 0;

    const dialog = document.createElement('dialog');
    dialog.className = 'az-sheet hk-sheet';
    dialog.setAttribute('aria-labelledby', 'hk-title');
    dialog.innerHTML = `
      <div class="az-sheet-body">
        <span class="az-sheet-handle" aria-hidden="true"></span>
        <button type="button" class="iu-icon-btn az-sheet-close" data-hk-close aria-label="${esc(s.close)}">${I.x}</button>
        <h2 class="t-title-l c-1" id="hk-title">${esc(s.harakaTitle)}</h2>
        <p class="t-body-s c-3">${esc(s.harakaSub)}</p>
        <div class="hk-scroll">
          <div class="hk-words" dir="rtl" lang="ar" data-hk-words></div>
          <div class="hk-panel" data-hk-panel hidden>
            <div class="hk-letters" dir="rtl" lang="ar" data-hk-letters></div>
            <div class="hk-marks" dir="rtl" lang="ar" data-hk-marks></div>
          </div>
        </div>
        ${countsNote ? `<p class="t-body-s c-3 hk-counts">${esc(s.harakaCounts)}</p>` : ''}
        <button type="button" class="iu-btn primary lg block hk-go" data-hk-go disabled>${esc(s.harakaReparse)}</button>
      </div>`;
    root.appendChild(dialog);

    const wordsEl = dialog.querySelector<HTMLElement>('[data-hk-words]')!;
    const panel = dialog.querySelector<HTMLElement>('[data-hk-panel]')!;
    const lettersEl = dialog.querySelector<HTMLElement>('[data-hk-letters]')!;
    const marksEl = dialog.querySelector<HTMLElement>('[data-hk-marks]')!;
    const go = dialog.querySelector<HTMLButtonElement>('[data-hk-go]')!;

    const changed = (i: number) => H.join(letters[i]) !== initial[i];
    const changes = () => {
      const out = new Map<number, string>();
      letters.forEach((l, i) => { if (changed(i)) out.set(i, H.join(l)); });
      return out;
    };
    const tile = (attrs: string, label: string, on: boolean, cls = '', name = '') =>
      `<button type="button" class="hk-tile t-word ${cls}${on ? ' is-on' : ''}" aria-pressed="${on}"${name ? ` aria-label="${esc(name)}"` : ''} ${attrs}>${esc(label)}</button>`;

    function render(focus?: string) {
      wordsEl.innerHTML = letters.map((l, i) => (l.length
        ? tile(`data-hk-word="${i}"`, H.join(l), i === word, changed(i) ? 'is-set' : '')
        : '')).join('');
      const cur = word === null ? null : letters[word];
      panel.hidden = !cur;
      if (cur) {
        const at = cur[letter];
        lettersEl.innerHTML = cur.map((l, i) => tile(`data-hk-letter="${i}"`, H.letterText(l), i === letter)).join('');
        // Each haraka is shown on the chosen letter itself: what the letter
        // will look like, and a seat the font draws well.
        marksEl.innerHTML = MARKS.map(([mark, key]) =>
          tile(`data-hk-mark="${key}"`, `${at.base}${mark}`, at.vowel === mark, '', s.harakaNames[key])).join('')
          + tile('data-hk-mark="shadda"', `${at.base}${H.SHADDA}`, at.shadda, '', s.harakaNames.shadda);
      }
      go.disabled = changes().size === 0;
      if (focus) dialog.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    }

    let done = false;
    function finish(result: Map<number, string> | null) {
      if (done) return;
      done = true;
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(result);
    }

    dialog.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t === dialog || t.closest('[data-hk-close]')) { finish(null); return; }
      if (t.closest('[data-hk-go]')) { const c = changes(); if (c.size) finish(c); return; }
      const w = t.closest<HTMLElement>('[data-hk-word]');
      if (w) {
        word = Number(w.dataset.hkWord);
        letter = H.defaultIndex(letters[word]);
        render(`[data-hk-word="${word}"]`);
        return;
      }
      if (word === null) return;
      const l = t.closest<HTMLElement>('[data-hk-letter]');
      if (l) { letter = Number(l.dataset.hkLetter); render(`[data-hk-letter="${letter}"]`); return; }
      const m = t.closest<HTMLElement>('[data-hk-mark]');
      if (!m) return;
      const key = m.dataset.hkMark!;
      if (key === 'shadda') {
        letters[word] = H.withShadda(letters[word], letter, !letters[word][letter].shadda);
      } else {
        const mark = MARKS.find(([, k]) => k === key)![0];
        // A second tap on the letter's own haraka takes it off.
        letters[word] = H.withVowel(letters[word], letter, letters[word][letter].vowel === mark ? null : mark);
        letter = Math.min(letter, letters[word].length - 1);
      }
      render(`[data-hk-mark="${key}"]`);
    });
    // Esc, or the browser closing it.
    dialog.addEventListener('close', () => finish(null));

    render();
    dialog.showModal();
  });
}
