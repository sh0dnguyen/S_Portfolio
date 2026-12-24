/**
 * Terminal-style text scramble on hover / focus (refs: TRACE, AIBK).
 * Every [data-scramble] label (plain text) is split into one span per letter, so the letters
 * can lean into italic one after another (CSS: global.css) and the scramble can swap them in
 * place: a short run of 1-3 glyphs sweeps left to right in ~300 ms; the rest stays readable.
 * Screen readers get the whole word from a visually hidden copy; the letters are aria-hidden.
 */
const GLYPHS = '_-/:.';
const DURATION = 300;
const RUN_MAX = 3; // glyphs scrambled at once (fewer on short words)
const SWAP = 60; // ms between glyph changes
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

function split(el: HTMLElement) {
  if (el.dataset.text !== undefined || el.children.length > 0) return;
  const text = el.textContent ?? '';
  el.dataset.text = text;
  const sr = document.createElement('span');
  sr.className = 'sr-only';
  sr.textContent = text;
  const letters = document.createElement('span');
  letters.className = 'sc-letters';
  letters.setAttribute('aria-hidden', 'true');
  // Group non-space characters into words so narrow columns wrap between words, never mid-word.
  let word: HTMLSpanElement | null = null;
  [...text].forEach((ch, i) => {
    const s = document.createElement('span');
    s.className = 'sc-ch';
    s.style.setProperty('--i', String(i));
    s.textContent = ch;
    if (ch === ' ') {
      word = null;
      letters.append(s);
    } else {
      if (!word) {
        word = document.createElement('span');
        word.className = 'sc-word';
        letters.append(word);
      }
      word.append(s);
    }
  });
  el.replaceChildren(sr, letters);
}

function scramble(el: HTMLElement) {
  if (el.dataset.scrambling || reduce) return;
  const text = [...(el.dataset.text ?? '')];
  const chars = [...el.querySelectorAll<HTMLElement>('.sc-ch')];
  if (chars.length !== text.length) return;
  el.dataset.scrambling = '1';
  const run = Math.min(RUN_MAX, Math.max(1, Math.round(text.length / 3)));
  const start = performance.now();
  let lastSwap = -SWAP;
  const step = (now: number) => {
    const p = Math.min((now - start) / DURATION, 1);
    if (now - lastSwap >= SWAP || p >= 1) {
      lastSwap = now;
      const head = Math.floor(p * (text.length + run));
      chars.forEach((c, i) => {
        const inRun = i < head && i >= head - run && text[i] !== ' ';
        const next = inRun ? GLYPHS[(Math.random() * GLYPHS.length) | 0]! : text[i]!;
        if (c.textContent !== next) c.textContent = next;
      });
    }
    if (p < 1) requestAnimationFrame(step);
    else delete el.dataset.scrambling;
  };
  requestAnimationFrame(step);
}

document.querySelectorAll<HTMLElement>('[data-scramble]').forEach(split);

const on = (e: Event) => {
  const el = (e.target as Element | null)?.closest?.<HTMLElement>('[data-scramble]');
  if (el) scramble(el);
};
document.addEventListener('pointerover', on);
document.addEventListener('focusin', on);
