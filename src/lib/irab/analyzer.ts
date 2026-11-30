/**
 * The web analyzer, screen for screen the app's (A1 compose with the
 * «إعراب | معمّق» switch, A3 analyzing, A4-A7 result with «الحركات», A9
 * error). Mounted by components/analyzer/Analyzer.astro on every
 * [data-analyzer] root.
 */
import { analyze, usageStatus, AnalyzeFailure, type IrabResult, type UsageStatus } from './api';
import { STRINGS, digits, ago, type Lang } from './strings';
import * as R from './render';
import * as I from './icons';
import { replaceWords } from './harakat';
import { teacherEnabled } from '../teacher/flag';
import { TEACHER } from '../teacher/strings';
import { getFingerprint, guestUsed, bumpGuestUsed, GUEST_TRIES } from './fingerprint';
import { maybeSignedIn, rememberSignedIn, forgetSignedIn } from '../session';
import { addHistory, getHistory, getHistoryItem } from '../history';
import { guardArabicOnly } from '../../scripts/arabic-only';

const MIN_WORDS = 2; // as the Worker's validateIrabInput and the app's sentence_too_short
const MAX_WORDS = 30;
const GUEST_CHARS = 200;
const MEMBER_CHARS = 1000;

type View = 'compose' | 'analyzing' | 'result' | 'error';
type Mode = 'standard' | 'deep';

interface Run { text: string; deep: boolean; asTyped: boolean }

export function mountAnalyzer(root: HTMLElement): void {
  if (root.dataset.mounted) return;
  root.dataset.mounted = '1';
  const lang: Lang = root.dataset.lang === 'en' ? 'en' : 'ar';
  const s = STRINGS[lang];
  const D = (n: number | string) => digits(n, lang);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
  const historyHref = root.dataset.history || '/history';
  const loginHref = root.dataset.login || '/login';
  const track = (e: string, p?: Record<string, string | number | boolean | null | undefined>) =>
    import('../analytics').then((m) => m.track(e, p)).catch(() => {});

  const views: Record<View, HTMLElement> = {
    compose: q('[data-view="compose"]'),
    analyzing: q('[data-view="analyzing"]'),
    result: q('[data-view="result"]'),
    error: q('[data-view="error"]'),
  };
  const form = q<HTMLFormElement>('[data-form]');
  const input = q<HTMLTextAreaElement>('[data-input]');
  const counter = q('[data-counter]');
  const minWords = q('[data-min-words]');
  const submit = q<HTMLButtonElement>('[data-submit]');
  const submitLabel = q('[data-submit-label]');
  const modeSwitch = q('[data-az-switch]');
  const standardNote = q('[data-standard-note]');
  const deepNote = q('[data-deep-note]');
  const plusChip = q('[data-plus-chip]');
  const bar = q('[data-bar]');
  const tipEl = q('[data-tip]');
  const micBtn = q<HTMLButtonElement>('[data-mic]');
  const micStatus = q('[data-mic-status]');
  const composerNote = q('[data-composer-note]');
  const recentEl = q('[data-recent]');
  const signin = q<HTMLDialogElement>('[data-signin]');
  const sticky = q('[data-sticky]');
  const quota = q('[data-quota]');
  const quotaPlus = q<HTMLAnchorElement>('[data-quota-plus]');

  const user = { signedIn: false, uid: null as string | null, idToken: null as string | null, premium: false, getToken: null as null | (() => Promise<string>) };
  let mode: Mode = 'standard';
  let busy = false;
  /** The result on screen, and its id in this browser's history (to reopen it). */
  let last: { run: Run; result: IrabResult; id?: string } | null = null;
  let lastRun: Run | null = null;
  let usage: UsageStatus | null = null;
  let usageAt = 0; // when usage was last read from the Worker

  // A refused character says why, and the notice stays long enough to read.
  const arabic = guardArabicOnly(input, { note: q('[data-arabic-only-note]'), linger: 4500 });

  // ── Views ────────────────────────────────────────────────────────────────
  // The result alone: while an analysis, its result or its error is on
  // screen, the page around the tool (its header, the text under it) steps
  // aside, and comes back with the composer. Only inside <main>: the site's
  // bar and footer stay. Inline display, so no class on the page can win.
  const focusRoot = root.closest('main');
  let asideEls: { el: HTMLElement; value: string; priority: string }[] = [];
  function setFocus(on: boolean) {
    if (!focusRoot) return;
    if (!on) {
      asideEls.forEach(({ el, value, priority }) => {
        if (value) el.style.setProperty('display', value, priority); else el.style.removeProperty('display');
      });
      asideEls = [];
      return;
    }
    if (asideEls.length) return;
    for (let node: HTMLElement = root; node !== focusRoot && node.parentElement; node = node.parentElement) {
      for (const el of Array.from(node.parentElement.children) as HTMLElement[]) {
        if (el === node || /^(SCRIPT|STYLE|TEMPLATE|DIALOG|LINK|META)$/.test(el.tagName) || el.matches('[data-pw-root]')) continue;
        asideEls.push({ el, value: el.style.getPropertyValue('display'), priority: el.style.getPropertyPriority('display') });
        el.style.setProperty('display', 'none', 'important');
      }
    }
  }
  function show(view: View, scroll = true) {
    (Object.keys(views) as View[]).forEach((k) => { views[k].hidden = k !== view; });
    sticky.hidden = true;
    setFocus(view !== 'compose');
    if (scroll) {
      const top = root.getBoundingClientRect().top + window.scrollY - 88;
      if (Math.abs(window.scrollY - top) > 40) window.scrollTo({ top, behavior: 'smooth' });
    }
  }

  // ── Composer (A1) ────────────────────────────────────────────────────────
  function words(): number { return R.wordCount(input.value); }
  function syncInput() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(Math.max(input.scrollHeight, 78), 190)}px`;
    const n = words();
    counter.textContent = s.counter(D(n), D(MAX_WORDS));
    counter.classList.toggle('c-error', n > MAX_WORDS);
    // One word is not a sentence: the button waits, and says why.
    minWords.hidden = n !== 1;
    form.classList.toggle('is-filled', input.value.trim().length > 0);
    submit.disabled = busy || n < MIN_WORDS || n > MAX_WORDS;
  }
  function setNote(text: string) {
    composerNote.textContent = text;
    composerNote.hidden = !text;
  }
  input.addEventListener('input', () => { setNote(''); syncInput(); });
  input.addEventListener('focus', () => form.classList.add('is-focused'));
  input.addEventListener('blur', () => form.classList.remove('is-focused'));
  input.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); form.requestSubmit(); }
  });
  submit.addEventListener('click', () => form.requestSubmit());
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    arabic.sanitize();
    const text = input.value.trim();
    if (!text || words() < MIN_WORDS || words() > MAX_WORDS) return; // ⌘/Ctrl+Enter skips the button
    void run({ text, deep: mode === 'deep', asTyped: false });
  });

  function setMode(m: Mode) {
    mode = m;
    submitLabel.textContent = m === 'deep' ? s.analyzeDeep : s.analyze;
    renderSwitch();
  }

  // ── «إعراب | معمّق» (A1) ─────────────────────────────────────────────────
  const premium = () => user.premium || usage?.premium === true;
  const deepSpent = () => user.signedIn && !premium() && usage?.deep === 0;
  /** Under «معمّق»: what it is, or the free deep tries an account has left. */
  function deepNoteText(): string {
    if (!user.signedIn || premium()) return s.modeDeepSub;
    return typeof usage?.deep === 'number' && usage.deep > 0 ? D(s.deepTries(usage.deep)) : s.modeDeepSub;
  }
  /** Under «إعراب»: today's allowance for a free account, or when it renews. */
  function standardNoteText(): string {
    // A guest's free tries are not counted out to them (owner, 2026-10-13).
    if (!user.signedIn || premium() || !usage?.standard) return s.modeStandardSub;
    const st = usage.standard;
    if (st.remaining > 0) return D(s.leftToday(String(st.remaining), String(st.limit)));
    const at = nextReset();
    const when = at.toDateString() === new Date().toDateString() ? s.renewsToday : s.renewsTomorrow;
    return s.modeRenews(when, D(new Intl.DateTimeFormat(lang, { hour: 'numeric', minute: '2-digit' }).format(at)));
  }
  function renderSwitch() {
    modeSwitch.querySelectorAll<HTMLButtonElement>('[data-mode-option]').forEach((b) => {
      const on = b.dataset.modeOption === mode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    });
    standardNote.textContent = standardNoteText();
    deepNote.textContent = deepNoteText();
    plusChip.hidden = premium();
  }
  // The one-time tip over the switch, for a visitor without Irab Plus. It
  // waits until a returning visitor's account is known, so a subscriber is
  // never shown it, and counts as seen the first time it shows.
  const TIP_SEEN = 'irab-deep-tip-seen';
  const authPending = () => !user.signedIn && maybeSignedIn();
  let tipShown = false;
  function maybeShowTip() {
    if (tipShown || authPending() || premium() || views.compose.hidden) return;
    try { if (localStorage.getItem(TIP_SEEN) === '1') return; localStorage.setItem(TIP_SEEN, '1'); } catch { return; }
    tipShown = true;
    tipEl.innerHTML = R.deepTipHtml(s);
    tipEl.hidden = false;
    track('deep_tip_shown', { source: 'web_tool' });
  }
  function closeTip(how: string) {
    if (tipEl.hidden) return;
    tipEl.hidden = true;
    tipEl.innerHTML = '';
    track('deep_tip_dismissed', { source: 'web_tool', how });
  }
  tipEl.addEventListener('click', () => closeTip('tip'));

  modeSwitch.addEventListener('click', async (e) => {
    const opt = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-mode-option]');
    if (!opt) return;
    closeTip('segment');
    const m = opt.dataset.modeOption as Mode;
    if (m === mode) return;
    track('mode_switch_tapped', { source: 'web_tool', mode: m, premium: premium(), guest: !user.signedIn });
    if (m === 'deep') {
      // Deep is Irab Plus. Without it (a guest, or an account with no free
      // deep try) the Plus sheet opens; a guest signs in when they choose a
      // plan. The sentence in the box is analysed in depth once Plus is on.
      await waitForAccount();
      const text = input.value.trim();
      const r = { text: R.wordCount(text) >= MIN_WORDS ? text : '', deep: true, asTyped: false };
      if (!user.signedIn || deepSpent()) { openPlus('deep', r); return; }
    }
    setMode(m);
  });

  // ── Today's allowance (A1) ───────────────────────────────────────────────
  // For a free account only: what is left today, or once it is used when
  // it renews, sits under «إعراب» in the switch; the way to no limit sits
  // under the button. Not for a guest, whose tries are not counted out
  // (owner, 2026-10-13), nor for Irab Plus.
  async function refreshUsage() {
    if (!user.signedIn || !user.getToken || premium()) return;
    const token = await user.getToken().catch(() => null);
    if (!token) return;
    usage = (await usageStatus(token)) ?? usage;
    usageAt = Date.now();
    renderQuota();
  }
  /** The Worker's daily reset: the next UTC midnight. */
  function nextReset(): Date {
    const at = new Date();
    at.setUTCHours(24, 0, 0, 0);
    return at;
  }
  let renewTimer = 0;
  /** What is left today (in the switch) and the way to no limit (under the button). */
  function renderQuota() {
    window.clearTimeout(renewTimer);
    renderSwitch();
    const st = user.signedIn && !premium() ? usage?.standard : null;
    quota.hidden = !st;
    if (!st) return;
    const spent = st.remaining <= 0;
    quotaPlus.textContent = spent ? s.quotaSpentCta : s.quotaPlus;
    // Still on the page when the day renews: read the new allowance then.
    if (spent) renewTimer = window.setTimeout(() => void refreshUsage(), nextReset().getTime() - Date.now() + 5000);
  }
  quotaPlus.addEventListener('click', (e) => {
    const left = usage?.standard?.remaining ?? null;
    track('quota_upgrade_clicked', { source: 'web_tool', remaining: left });
    // A used-up day opens the limit paywall in place; otherwise the pricing page.
    const paywall = (window as any).IrabPaywall;
    if (left === 0 && paywall) { e.preventDefault(); openPlus('limit', null); }
  });
  document.addEventListener('visibilitychange', () => {
    // Back on the tab: the day may have renewed, or the app used some.
    if (document.visibilityState === 'visible' && Date.now() - usageAt > 60_000) void refreshUsage();
  });

  // ── Doors: Irab Plus, and an account ─────────────────────────────────────
  // What the visitor asked for before a door, so it happens once they are
  // through: a sentence to analyse after signing in, or once Irab Plus is
  // on. Kept in this tab (sessionStorage), because signing in by email and
  // buying as a guest go through the sign-in page and back.
  const PENDING = 'irab-az-pending';
  const PENDING_TTL = 30 * 60 * 1000;
  interface Pending extends Run { needsPlus: boolean; resultId?: string; path: string; at: number }
  function savePending(r: Run, needsPlus: boolean) {
    const p: Pending = { text: r.text, deep: r.deep, asTyped: r.asTyped, needsPlus, resultId: last?.id, path: location.pathname, at: Date.now() };
    try { sessionStorage.setItem(PENDING, JSON.stringify(p)); } catch { /* typed again */ }
  }
  function peekPending(): Pending | null {
    try {
      const p = JSON.parse(sessionStorage.getItem(PENDING) || 'null') as Pending | null;
      if (p && p.path === location.pathname && Date.now() - p.at < PENDING_TTL && typeof p.text === 'string') return p;
      if (p) sessionStorage.removeItem(PENDING);
    } catch { /* none */ }
    return null;
  }
  function clearPending() {
    try { sessionStorage.removeItem(PENDING); } catch { /* none */ }
  }

  // Irab Plus: the sheet with the plans opens first. A guest signs in only
  // when they choose a plan (the sheet takes them to the sign-in page and
  // back into checkout), so their request is kept for that trip.
  let awaitingPlus: Run | null = null;
  // Whether the sheet on screen is the analyzer's: a purchase made from
  // another tool's sheet (the teacher's) is left to that tool and the reload.
  let plusOwned = false;
  function openPlus(reason: 'deep' | 'limit' | 'pdf', r: Run | null) {
    awaitingPlus = r;
    plusOwned = true;
    if (!user.signedIn) savePending(r ?? { text: '', deep: false, asTyped: false }, true);
    (window as any).IrabPaywall?.show({ reason });
  }

  // An account: Google or Apple in this sheet, without leaving the page, or
  // email on the sign-in page. The sign-in code loads as the sheet opens, so
  // a tap opens the provider's window at once (Safari allows it only from a tap).
  const siTitle = q('[data-si-title]');
  const siBody = q('[data-si-body]');
  const siProviders = q('[data-si-providers]');
  const siBusy = q('[data-si-busy]');
  const siMsg = q('[data-si-msg]');
  const siEmail = q<HTMLAnchorElement>('[data-si-email]');
  type AuthModule = typeof import('../auth');
  let authMod: AuthModule | null = null;
  let authLoading: Promise<AuthModule> | null = null;
  const loadAuth = () => (authLoading ??= import('../auth').then((m) => (authMod = m)));
  let siReason = '';
  function setSiBusy(on: boolean) {
    siProviders.classList.toggle('is-busy', on);
    siBusy.hidden = !on;
  }
  function openSignIn(reason: 'guest_limit' | 'as_typed', r: Run | null) {
    if (r) savePending(r, false);
    siReason = reason;
    siTitle.textContent = reason === 'as_typed' ? s.asTypedAccountTitle : s.guestTitle;
    siBody.textContent = reason === 'as_typed' ? s.asTypedAccountBody : s.guestBody;
    siEmail.href = `${loginHref}?mode=up&next=${encodeURIComponent(location.pathname + location.search)}`;
    siMsg.hidden = true;
    setSiBusy(false);
    void loadAuth().catch(() => { /* the email way still works */ });
    if (!signin.open) signin.showModal();
    track('signin_sheet_shown', { source: 'web_tool', reason });
  }
  signin.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t === signin || t.closest('[data-si-close]')) { signin.close(); return; }
    if (t.closest('[data-si-email]')) { track('signin_email_chosen', { source: 'web_tool', reason: siReason }); return; }
    const btn = t.closest<HTMLButtonElement>('[data-si-provider]');
    if (!btn || siProviders.classList.contains('is-busy')) return;
    const provider = btn.dataset.siProvider === 'apple' ? 'Apple' : 'Google';
    const go = (m: AuthModule) => (provider === 'Apple' ? m.signInApple() : m.signInGoogle());
    const attempt = authMod ? go(authMod) : loadAuth().then(go);
    siMsg.hidden = true;
    setSiBusy(true);
    track('signin_started', { source: 'web_tool', provider: provider.toLowerCase(), reason: siReason });
    attempt.then(() => {
      rememberSignedIn();
      track('signin_completed', { source: 'web_tool', provider: provider.toLowerCase(), reason: siReason });
      signin.close();
      // The account arrives through onAuth, which then runs the kept request.
      startAuth();
    }).catch((err: any) => {
      setSiBusy(false);
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return;
      console.error('[irab-auth]', code || err);
      siMsg.textContent = (authMod && code ? authMod.authError(code, lang, provider) : '') || s.siFailed;
      siMsg.hidden = false;
    });
  });

  // ── Analyzing (A3) ───────────────────────────────────────────────────────
  let stepTimers: number[] = [];
  function startSteps(text: string, deep: boolean) {
    views.analyzing.innerHTML = R.analyzingHtml(text, deep, s);
    const items = Array.from(views.analyzing.querySelectorAll<HTMLElement>('[data-step]'));
    const mark = (i: number, state: 'active' | 'done') => {
      const li = items[i];
      if (!li) return;
      li.dataset.state = state;
      li.querySelector('span:last-child')!.textContent = state === 'done' ? li.dataset.done! : li.dataset.doing!;
    };
    mark(0, 'active');
    const at = deep ? [1400, 3600, 9000] : [1100, 3000];
    at.forEach((ms, i) => stepTimers.push(window.setTimeout(() => { mark(i, 'done'); mark(i + 1, 'active'); }, ms)));
  }
  function stopSteps() { stepTimers.forEach(clearTimeout); stepTimers = []; }

  // ── Running an analysis ──────────────────────────────────────────────────
  async function run(r: Run) {
    if (busy) return;
    setNote('');
    if (authPending()) {
      // A returning visitor whose account is still loading is not a guest.
      busy = true;
      try { await waitForAccount(); } finally { busy = false; }
    }
    // What needs more than a guest has: deep is Irab Plus (the plans first),
    // «as typed» and more tries need a free account (sign-in, then it runs).
    if (!user.signedIn && r.deep) { openPlus('deep', r); return; }
    if (!user.signedIn && r.asTyped) { openSignIn('as_typed', r); return; }
    if (!user.signedIn && guestUsed() >= GUEST_TRIES) { openSignIn('guest_limit', r); return; }
    if (!user.signedIn && r.text.length > GUEST_CHARS) { show('compose', false); setNote(s.tooManyChars(GUEST_CHARS)); return; }
    clearPending();
    closeTip('analyze');
    busy = true;
    lastRun = r;
    syncInput();
    stopListening();
    startSteps(r.text, r.deep);
    show('analyzing');
    const started = performance.now();
    track('irab_requested', { source: 'web_tool', word_count: R.wordCount(r.text), signed_in: user.signedIn, depth: r.deep ? 'deep' : 'standard', as_typed: r.asTyped });
    try {
      const idToken = user.getToken ? await user.getToken().catch(() => user.idToken) : user.idToken;
      const { result } = await analyze(r.text, { idToken, fingerprint: getFingerprint, deep: r.deep, asTyped: r.asTyped });
      if (!user.signedIn) bumpGuestUsed(); // saved answers count too (Worker, 2026-10-26)
      if (usage && !premium()) {
        if (r.deep && typeof usage.deep === 'number') usage.deep = Math.max(0, usage.deep - 1);
        if (!r.deep && usage.standard) usage.standard.remaining = Math.max(0, usage.standard.remaining - 1);
        renderQuota();
      }
      track('irab_completed', { source: 'web_tool', word_count: result.words.length, latency_ms: Math.round(performance.now() - started), signed_in: user.signedIn, depth: r.deep ? 'deep' : 'standard' });
      let id: string | undefined;
      try {
        id = addHistory({
          kind: 'analyze', uid: user.uid || 'anon', sentence: r.text,
          vocalized: result.vocalizedSentence, meaning: result.meaning ?? undefined,
          wordCount: result.words.length, data: result,
        }).id;
      } catch { /* history is best-effort */ }
      renderResult(result, r, id);
    } catch (e) {
      const kind = e instanceof AnalyzeFailure ? e.reason.kind : 'failed';
      track('irab_failed', { source: 'web_tool', reason: kind });
      if (kind === 'guest_limit') { show('compose'); openSignIn('guest_limit', r); }
      else if (kind === 'account_required') { show('compose'); if (r.deep) openPlus('deep', r); else openSignIn('as_typed', r); }
      else if (kind === 'daily_limit') {
        // The Worker is the authority: the day is used (in this browser or network too).
        if (usage?.standard) { usage.standard.remaining = 0; renderQuota(); } else void refreshUsage();
        show('compose');
        openPlus('limit', r);
      }
      else if (kind === 'deep_locked') {
        if (usage) usage.deep = 0;
        show('compose');
        openPlus('deep', r);
      }
      else if (kind === 'email') { show('compose'); emailBlocked = r; }
      else if (kind === 'too_short') { show('compose'); setNote(s.tooShort); }
      else if (kind === 'too_long') { show('compose'); setNote(user.signedIn ? s.tooLong(MAX_WORDS) : s.tooManyChars(GUEST_CHARS)); }
      else if (kind === 'not_arabic') { show('compose'); setNote(s.arabicOnly); }
      else show('error');
    } finally {
      busy = false;
      stopSteps();
      syncInput();
      renderRecent();
    }
  }

  // ── Result (A4-A7) ───────────────────────────────────────────────────────
  const correctionEl = q('[data-correction]');
  const heroEl = q('[data-hero]');
  const jumpEl = q('[data-deep-jump-slot]');
  const cardsEl = q('[data-cards]');
  const noteEl = q('[data-note]');
  const deepEl = q('[data-deep]');

  function isCorrected(result: IrabResult): boolean {
    return !!(result.correctedSentence?.trim() && result.correctionNote?.trim()) && !result.asTyped;
  }
  function renderCorrection(result: IrabResult) {
    correctionEl.innerHTML = result.asTyped
      ? R.asTypedHtml(s)
      : isCorrected(result) ? R.correctionHtml(result, s) : '';
    correctionEl.hidden = !correctionEl.innerHTML.trim();
  }
  function renderResult(result: IrabResult, r: Run, id?: string) {
    last = { run: r, result, id };
    const corrected = isCorrected(result);
    renderCorrection(result);
    const caption = corrected ? s.afterCorrection : (R.isVocalized(result.words) ? s.withTashkeel : null);
    heroEl.innerHTML = R.heroHtml(result, s, caption);
    jumpEl.innerHTML = result.deep ? R.deepJumpHtml(s) : '';
    jumpEl.hidden = !result.deep;
    cardsEl.innerHTML = result.words.map((w, i) => R.wordCardHtml(w, i, s, teacherOn ? T.ask : null)).join('');
    renderTeacherSlot();
    const clar = result.additionalClarification?.trim();
    noteEl.innerHTML = clar ? R.clarificationHtml(clar, s) : '';
    noteEl.hidden = !clar;
    renderBelowCards(result);
    sticky.textContent = result.words.map((w) => w.word).join(' ');
    root.querySelectorAll<HTMLElement>('[data-pdf-crown]').forEach((c) => { c.hidden = premium(); });
    show('result');
    observeHero();
  }

  // Under the word cards: the deep sections on a deep answer; on a standard
  // one, for a visitor without Irab Plus, the card that says what deep would
  // add (the same place). ✕ hides it for a week.
  const TEASER_UNTIL = 'irab-deep-teaser-until';
  const TEASER_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
  function teaserSnoozed(): boolean {
    try { return Date.now() < Number(localStorage.getItem(TEASER_UNTIL) || 0); } catch { return false; }
  }
  const teaserProps = (reason: R.DeepTeaserReason) => ({ source: 'web_tool', reason, full: reason !== 'none', guest: !user.signedIn });
  let teaserLogged: IrabResult | null = null;
  function renderBelowCards(result: IrabResult) {
    if (result.deep) {
      deepEl.innerHTML = R.deepHtml(result.deep, s);
      deepEl.hidden = false;
      return;
    }
    const show = !authPending() && !premium() && !teaserSnoozed();
    const reason = show ? R.deepTeaserReason(result) : null;
    deepEl.innerHTML = reason ? R.deepTeaserHtml(reason, s) : '';
    deepEl.hidden = !reason;
    if (reason && teaserLogged !== result) { teaserLogged = result; track('deep_teaser_shown', teaserProps(reason)); }
  }
  /** The card's button: the door to deep, then the same sentence as a deep analysis. */
  let deepening = false;
  async function deepenFromTeaser(reason: R.DeepTeaserReason) {
    if (!last || deepening) return;
    track('deep_teaser_tapped', teaserProps(reason));
    const r = { text: last.run.text, deep: true, asTyped: false };
    if (!user.signedIn) { openPlus('deep', r); return; }
    deepening = true;
    try {
      // The allowance may still be on its way (a saved result opened first):
      // the paywall is for a confirmed "no deep left", so read it before deciding.
      if (!premium() && usage?.deep == null) await refreshUsage();
    } finally {
      deepening = false;
    }
    if (!last) return;
    if (deepSpent()) { openPlus('deep', r); return; }
    // Still unknown: the Worker decides, as it does for the switch.
    setMode('deep');
    void run(r);
  }

  // The sentence stays in view while the cards scroll (the app's top bar).
  let heroObserver: IntersectionObserver | null = null;
  function observeHero() {
    heroObserver?.disconnect();
    const target = heroEl.querySelector('.az-hero-words');
    if (!target || !('IntersectionObserver' in window)) return;
    heroObserver = new IntersectionObserver(([entry]) => {
      sticky.hidden = views.result.hidden || entry.isIntersecting || entry.boundingClientRect.top > 0;
    }, { rootMargin: '-72px 0px 0px 0px' });
    heroObserver.observe(target);
  }

  // ── «اسأل الأستاذ» (T1, T3, T10) ──────────────────────────────────────────
  const teacherOn = teacherEnabled();
  const T = TEACHER[lang];
  const teacherSlot = q<HTMLElement>('[data-teacher-slot]');
  const INTRO_SEEN = 'irab-teacher-intro-seen';
  function introSeen(): boolean {
    try { return localStorage.getItem(INTRO_SEEN) === '1'; } catch { return true; }
  }
  function renderTeacherSlot() {
    teacherSlot.hidden = !teacherOn;
    if (!teacherOn) return;
    teacherSlot.innerHTML = `
      <div class="az-report-row"><button type="button" class="tc-report" data-teacher-report>${I.messageQuestion}<span>${R.esc(T.reportError)}</span></button></div>
      <div class="tc-dock">
      ${introSeen() ? '' : `
        <div class="tc-intro" data-teacher-intro>
          <div class="tc-intro-head"><span class="tc-avatar">${I.graduationCap}</span><span class="t-body-strong c-1">${R.esc(T.ask)}</span></div>
          <p class="t-body-s c-2">${R.esc(T.introBody)}</p>
          <div class="tc-intro-acts">
            <button type="button" class="iu-btn teal" data-teacher-intro-try>${R.esc(T.introTry)}</button>
            <button type="button" class="iu-btn ghost" data-teacher-intro-later>${R.esc(T.introLater)}</button>
          </div>
        </div>`}
      <button type="button" class="tc-askbar" data-teacher-ask>
        <span class="tc-avatar">${I.graduationCap}</span><span>${R.esc(T.askPlaceholder)}</span><span class="tc-askbar-go">${I.arrowUp}</span>
      </button>
      </div>`;
  }
  function dismissIntro() {
    try { localStorage.setItem(INTRO_SEEN, '1'); } catch { /* shown again next time */ }
    teacherSlot.querySelector('[data-teacher-intro]')?.remove();
  }
  async function openTeacherFor(o: { focusWord?: number | null; pickReview?: boolean }) {
    if (!last) return;
    const result = last.result;
    // Whoever has opened the teacher has met it: no introduction again.
    dismissIntro();
    const { openTeacher } = await import('../teacher/teacher');
    openTeacher({
      lang,
      sentence: result.vocalizedSentence?.trim() || result.originalSentence,
      words: result.words.map((w) => ({ word: w.word, irab: w.irab, ...(w.case ? { case: w.case } : {}) })),
      corrected: isCorrected(result),
      focusWord: o.focusWord ?? null,
      pickReview: o.pickReview,
      getToken: async () => (user.getToken ? await user.getToken().catch(() => user.idToken) : user.idToken),
      loginHref: `${loginHref}${loginHref.includes('?') ? '&' : '?'}next=${encodeURIComponent(location.pathname)}`,
      onFix: (i, irab, kase) => {
        const w = result.words[i];
        if (!w) return;
        w.irab = irab;
        if (kase) w.case = kase;
        const card = cardsEl.querySelector<HTMLElement>(`#az-word-${i}`);
        if (card) card.outerHTML = R.wordCardHtml(w, i, s, T.ask);
      },
      track,
    });
    track('teacher_opened', { source: o.pickReview ? 'report' : o.focusWord != null ? 'word' : 'bar' });
  }

  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (teacherOn) {
      const ask = t.closest<HTMLElement>('[data-ask]');
      if (ask) { void openTeacherFor({ focusWord: Number(ask.dataset.ask) }); return; }
      if (t.closest('[data-teacher-ask]')) { void openTeacherFor({}); return; }
      if (t.closest('[data-teacher-report]')) { void openTeacherFor({ pickReview: true }); return; }
      if (t.closest('[data-teacher-intro-try]')) { dismissIntro(); void openTeacherFor({}); return; }
      if (t.closest('[data-teacher-intro-later]')) { dismissIntro(); return; }
    }
    const toggle = t.closest<HTMLButtonElement>('[data-details]');
    if (toggle) {
      const i = toggle.dataset.details!;
      const panel = root.querySelector<HTMLElement>(`#az-details-${i}`);
      if (!panel) return;
      const open = panel.hidden === true;
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      toggle.classList.toggle('is-open', open);
      toggle.querySelector('[data-label]')!.textContent = open ? s.detailsHide : s.details;
      return;
    }
    const word = t.closest<HTMLElement>('[data-word]');
    if (word) {
      const card = root.querySelector<HTMLElement>(`#az-word-${word.dataset.word}`);
      if (card) {
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('is-flash');
        void card.offsetWidth;
        card.classList.add('is-flash');
      }
      return;
    }
    if (t.closest('[data-edit]') || t.closest('[data-back]') || t.closest('[data-error-edit]')) {
      if (last) input.value = last.run.text;
      syncInput();
      show('compose');
      input.focus({ preventScroll: true });
      return;
    }
    if (t.closest('[data-az-harakat]') && last) { void fixHarakat(); return; }
    const teaser = t.closest<HTMLElement>('[data-teaser]');
    if (teaser && t.closest('[data-teaser-cta]')) { void deepenFromTeaser(teaser.dataset.teaser as R.DeepTeaserReason); return; }
    if (teaser && t.closest('[data-teaser-hide]')) {
      track('deep_teaser_dismissed', teaserProps(teaser.dataset.teaser as R.DeepTeaserReason));
      try { localStorage.setItem(TEASER_UNTIL, String(Date.now() + TEASER_SNOOZE_MS)); } catch { /* it comes back early */ }
      deepEl.innerHTML = '';
      deepEl.hidden = true;
      return;
    }
    if (t.closest('[data-as-typed]') && last) { void run({ text: last.run.text, deep: false, asTyped: true }); return; }
    if (t.closest('[data-parse-corrected]') && last) { void run({ text: last.run.text, deep: false, asTyped: false }); return; }
    if (t.closest('[data-deep-jump]')) { root.querySelector('#az-deep')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
    if (t.closest('[data-retry]') && lastRun) { void run(lastRun); return; }
    const recent = t.closest<HTMLElement>('[data-recent]');
    if (recent) {
      const item = getHistoryItem(recent.dataset.recent!);
      if (item?.data) { input.value = item.sentence; syncInput(); renderResult(item.data as IrabResult, { text: item.sentence, deep: false, asTyped: false }, item.id); }
    }
  });

  // ── «الحركات» ────────────────────────────────────────────────────────────
  // The visitor sets the harakat of the words the analyzer did not vocalize
  // the way they mean, and the sentence is parsed again on what they set.
  // An account is parsed as typed, like the app. A guest has no «as typed»
  // (it needs an account): the sentence goes back as an ordinary analysis,
  // where the analyzer still keeps every haraka that was written.
  let harakaOpen = false;
  async function fixHarakat() {
    if (!last || busy || harakaOpen) return;
    const { run: from, result } = last;
    harakaOpen = true;
    track('irab_result_action', { source: 'web_tool', action: 'haraka_opened' });
    try {
      const { openHarakaSheet } = await import('./haraka-sheet');
      const cardWords = result.words.map((w) => w.word);
      const set = await openHarakaSheet(root, cardWords, s, user.signedIn && !premium());
      if (!set || !set.size) return;
      track('irab_result_action', { source: 'web_tool', action: 'haraka_changed', words: set.size });
      const text = replaceWords(from.text, set, cardWords);
      input.value = text;
      syncInput();
      void run({ text, deep: false, asTyped: user.signedIn });
    } finally {
      harakaOpen = false;
    }
  }

  // ── Copy, share, PDF (A8) ────────────────────────────────────────────────
  async function busyButton(btn: HTMLButtonElement, task: () => Promise<void>) {
    if (btn.dataset.busy === '1') return;
    const label = btn.querySelector<HTMLElement>('[data-label]');
    const restore = label?.textContent ?? '';
    btn.dataset.busy = '1';
    btn.setAttribute('aria-busy', 'true');
    if (label) label.textContent = s.preparing;
    await new Promise((ok) => window.setTimeout(ok, 60));
    try { await task(); } catch (err) {
      console.warn('[irab-export]', err);
      if (label) { label.textContent = s.exportFailed; await new Promise((ok) => window.setTimeout(ok, 2000)); }
    } finally {
      btn.dataset.busy = '0';
      btn.removeAttribute('aria-busy');
      if (label) label.textContent = restore;
    }
  }
  root.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
    if (!last) return;
    try {
      await navigator.clipboard.writeText(R.copyText(last.result));
      const label = btn.querySelector<HTMLElement>('[data-label]');
      btn.classList.add('is-done');
      if (label) { const old = label.textContent; label.textContent = s.copied; window.setTimeout(() => { label.textContent = old; btn.classList.remove('is-done'); }, 1600); }
      else window.setTimeout(() => btn.classList.remove('is-done'), 1600);
    } catch { /* clipboard blocked */ }
  }));
  root.querySelectorAll<HTMLButtonElement>('[data-share]').forEach((btn) => btn.addEventListener('click', () => {
    if (!last) return;
    track('irab_shared', { source: 'web_tool', kind: 'card' });
    void busyButton(btn, async () => (await import('./export')).shareCard(last!.result, s, lang, user.premium));
  }));
  root.querySelectorAll<HTMLButtonElement>('[data-pdf]').forEach((btn) => btn.addEventListener('click', () => {
    if (!last) return;
    // PDF export is an Irab Plus feature, as in the app and on /pricing.
    if (!premium()) { openPlus('pdf', null); return; }
    track('irab_shared', { source: 'web_tool', kind: 'pdf' });
    void busyButton(btn, async () => (await import('./export')).downloadReport(last!.result, s, lang));
  }));

  // ── Recent (A1) ──────────────────────────────────────────────────────────
  function renderRecent() {
    let items: R.RecentItem[] = [];
    try {
      const all = [...getHistory('anon', 'analyze'), ...(user.uid ? getHistory(user.uid, 'analyze') : [])]
        .sort((a, b) => b.ts - a.ts);
      const seen = new Set<string>();
      items = all.filter((it) => it.data && !seen.has(it.sentence) && seen.add(it.sentence)).slice(0, 3)
        .map((it) => ({ id: it.id, sentence: it.sentence, ts: it.ts }));
    } catch { items = []; }
    recentEl.innerHTML = R.recentHtml(items, s, lang, historyHref, (ts) => ago(ts, s));
    recentEl.hidden = items.length === 0;
  }

  // ── Voice input ──────────────────────────────────────────────────────────
  // Web Speech API, Arabic even on the English page. Stops by itself after a
  // pause, like the app's microphone (SilenceWatch: 1.8 s after words, 6 s
  // before any).
  const SpeechRec: any = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
  let rec: any = null;
  let listening = false;
  let silence = 0;
  function micState(on: boolean, msg = '') {
    listening = on;
    micBtn.classList.toggle('is-live', on);
    micBtn.setAttribute('aria-pressed', String(on));
    micStatus.textContent = msg;
    micStatus.classList.toggle('c-error', !on && !!msg);
    micStatus.hidden = !msg;
  }
  function stopListening() {
    window.clearTimeout(silence);
    if (rec) { try { rec.stop(); } catch { /* stopped */ } }
    if (listening) micState(false);
  }
  if (SpeechRec) {
    bar.hidden = false;
    micBtn.hidden = false;
    micBtn.addEventListener('click', () => {
      if (listening) { stopListening(); return; }
      rec = new SpeechRec();
      rec.lang = 'ar-SA';
      rec.continuous = !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
      rec.interimResults = true;
      const base = input.value.trim();
      const arm = (ms: number) => { window.clearTimeout(silence); silence = window.setTimeout(stopListening, ms); };
      rec.onstart = () => { micState(true, `${s.listening} ${s.tapMicToStop}`); arm(6000); };
      rec.onresult = (e: any) => {
        const parts: string[] = [];
        for (let i = 0; i < e.results.length; i++) parts.push(e.results[i][0].transcript);
        const spoken = parts.join(' ').replace(/\s+/g, ' ').trim();
        input.value = [base, spoken].filter(Boolean).join(' ').slice(0, user.signedIn ? MEMBER_CHARS : GUEST_CHARS);
        arabic.sanitize();
        syncInput();
        arm(1800);
      };
      rec.onerror = (e: any) => {
        const code = e?.error;
        if (code === 'aborted') return;
        const msg = code === 'not-allowed' || code === 'service-not-allowed' ? s.micDenied
          : code === 'no-speech' ? s.micNoSpeech
          : code === 'audio-capture' ? s.micNoMic
          : code === 'network' ? s.micNetwork
          : code === 'language-not-supported' ? s.micNoLang : s.micError;
        window.clearTimeout(silence);
        micState(false, msg);
      };
      rec.onend = () => { window.clearTimeout(silence); if (listening) micState(false); };
      try { rec.start(); } catch { micState(false, s.micError); }
    });
    window.addEventListener('pagehide', stopListening);
  }

  // ── Start ────────────────────────────────────────────────────────────────
  setMode('standard');
  input.maxLength = GUEST_CHARS;
  syncInput();
  renderRecent();
  try {
    const params = new URLSearchParams(location.search);
    const h = params.get('h');
    const item = h ? getHistoryItem(h) : null;
    if (item && item.kind === 'analyze' && item.data) {
      input.value = item.sentence;
      syncInput();
      renderResult(item.data as IrabResult, { text: item.sentence, deep: false, asTyped: false }, item.id);
    } else {
      const prefill = params.get('s');
      if (prefill) { input.value = prefill.slice(0, MEMBER_CHARS); arabic.sanitize(); syncInput(); }
    }
  } catch { /* ignore */ }

  // ── The account ──────────────────────────────────────────────────────────
  // Firebase loads only when this browser has signed in before, or when the
  // visitor signs in from the sheet. authReady settles on the first answer.
  let authStarted = false;
  let authSettle!: () => void;
  const authReady = new Promise<void>((ok) => { authSettle = ok; });
  if (!maybeSignedIn()) authSettle();
  function waitForAccount(): Promise<unknown> {
    if (!authPending()) return Promise.resolve();
    return Promise.race([authReady, new Promise((ok) => window.setTimeout(ok, 5000))]);
  }
  function refreshAccountUi() {
    renderQuota();
    root.querySelectorAll<HTMLElement>('[data-pdf-crown]').forEach((c) => { c.hidden = premium(); });
    if (premium()) closeTip('plus');
    if (last) { renderCorrection(last.result); renderBelowCards(last.result); }
    renderRecent();
    maybeShowTip();
  }
  function startAuth() {
    if (authStarted) return;
    authStarted = true;
    (async () => {
      try {
        const [{ onAuth }, { fetchMe }] = await Promise.all([import('../auth'), import('../entitlement')]);
        // Each answer from Firebase supersedes the last: a signed-in answer
        // still awaiting its token or entitlement stops if a newer one came.
        let authGen = 0;
        onAuth(async (u) => {
          const gen = ++authGen;
          const stale = () => gen !== authGen;
          if (!u) {
            // Signed in on this browser before, not now: a guest again. The
            // marks go too (signed in, Irab Plus), so no page treats this
            // visitor as a member.
            Object.assign(user, { signedIn: false, uid: null, idToken: null, premium: false, getToken: null });
            usage = null;
            if (maybeSignedIn()) forgetSignedIn();
            input.maxLength = GUEST_CHARS;
            authSettle();
            refreshAccountUi();
            return;
          }
          user.signedIn = true;
          user.uid = u.uid;
          user.getToken = () => u.getIdToken();
          let token: string | null = null;
          try { token = await u.getIdToken(); } catch { /* retried per request */ }
          if (stale()) return;
          user.idToken = token;
          let me: Awaited<ReturnType<typeof fetchMe>> = null;
          try { me = await fetchMe(u); } catch { /* free */ }
          if (stale()) return;
          user.premium = me?.premium === true;
          input.maxLength = MEMBER_CHARS;
          if (signin.open) signin.close();
          authSettle();
          refreshAccountUi();
          void refreshUsage();
          resumePending();
        });
      } catch { authSettle(); /* the guest path already works */ }
    })();
  }

  /** Back through a door (signed in, or Plus already on): what was asked for. */
  function resumePending() {
    const p = peekPending();
    if (!p) return;
    if (p.needsPlus && !premium()) {
      // Waiting for checkout (the Plus sheet reopens it after sign-in).
      awaitingPlus = { text: p.text, deep: p.deep, asTyped: p.asTyped };
      plusOwned = true;
      return;
    }
    clearPending();
    if (p.deep) setMode('deep');
    if (R.wordCount(p.text) < MIN_WORDS) return;
    input.value = p.text;
    syncInput();
    void run({ text: p.text, deep: p.deep, asTyped: p.asTyped });
  }

  // Irab Plus has just been bought on this page: show it everywhere, then do
  // what the visitor asked for before the sheet. Handled here, so the sheet
  // does not reload the page (components/Paywall.astro).
  window.addEventListener('irab:plus-activated', (e) => {
    if (!plusOwned) return;
    e.preventDefault();
    plusOwned = false;
    user.premium = true;
    if (usage) usage.premium = true;
    const kept = peekPending();
    const r = awaitingPlus ?? (kept?.needsPlus ? { text: kept.text, deep: kept.deep, asTyped: kept.asTyped } : null);
    awaitingPlus = null;
    clearPending();
    (window as any).IrabPaywall?.hide();
    refreshAccountUi();
    if (!r) return;
    if (r.deep) setMode('deep');
    if (R.wordCount(r.text) < MIN_WORDS) return;
    input.value = r.text;
    syncInput();
    void run(r);
  });
  // The sheet closed without a purchase: nothing is kept for Plus any more.
  window.addEventListener('irab:paywall-closed', () => {
    plusOwned = false;
    awaitingPlus = null;
    if (peekPending()?.needsPlus) clearPending();
  });
  // The email confirmed in the sheet's email view: the analysis it stopped goes again.
  let emailBlocked: Run | null = null;
  window.addEventListener('irab:email-confirmed', (e) => {
    const r = emailBlocked;
    emailBlocked = null;
    if (!r) return;
    e.preventDefault();
    (window as any).IrabPaywall?.hide();
    void run(r);
  });

  // Back from the sign-in page (or a reload) with a request kept: the sentence
  // is in the box, and the result it came from is on screen again, at once.
  const kept = peekPending();
  if (kept) {
    if (kept.text) { input.value = kept.text; arabic.sanitize(); syncInput(); }
    const item = kept.resultId && !last ? getHistoryItem(kept.resultId) : null;
    if (item?.data) renderResult(item.data as IrabResult, { text: item.sentence, deep: false, asTyped: false }, item.id);
  }
  maybeShowTip();
  if (maybeSignedIn()) startAuth();
}

