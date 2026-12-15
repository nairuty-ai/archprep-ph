/* js/app/posters.js — the moving posters on the home page.
 *
 * The row holds a second copy of the posters, so it always moves forward and
 * never rewinds: past the first copy it drops back one copy's width, which
 * looks identical. People can swipe or use the arrows any time; the row then
 * waits before moving on by itself. It also waits for a mouse over it,
 * keyboard focus, Pause, a hidden tab or the row being off screen, and never
 * moves by itself with reduced motion.
 */

const STEP_MS = 4500;   // rest between moves
const MOVE_MS = 800;    // one move
const REST_MS = 6000;   // rest after someone touched it

const ease = (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);

export function startPosters() {
  const box = document.getElementById('posters');
  const track = document.getElementById('poster-track');
  const pause = document.getElementById('poster-pause');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const originals = [...track.children].filter((p) => !p.hidden);
  if (originals.length < 2) return;

  // The copy is for the eye only: hidden from screen readers and the Tab key.
  // With few posters one copy is not wide enough to fill the row.
  const fill = Array(originals.length < 4 ? 2 : 1).fill(originals).flat();
  for (const p of fill) {
    const copy = p.cloneNode(true);
    copy.setAttribute('aria-hidden', 'true');
    copy.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    copy.querySelectorAll('a').forEach((a) => { a.tabIndex = -1; });
    track.append(copy);
  }
  const copies = [...track.children].filter((p) => !p.hidden).slice(originals.length);
  const gap = (a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left;
  const step = () => gap(originals[0], originals[1]);
  const loop = () => gap(originals[0], copies[0]);

  let frame = 0;
  let pos = 0;           // scrollLeft rounds to whole pixels; this does not
  let nextAt = performance.now() + STEP_MS;
  let paused = false;
  let hover = false;
  let touching = false;
  let onScreen = true;

  const set = (x) => { pos = x; track.scrollLeft = x; };
  const wrap = () => {
    const w = loop();
    if (track.scrollLeft >= w - 1) set(Math.max(0, track.scrollLeft - w));
  };

  function stop() { cancelAnimationFrame(frame); frame = 0; }

  /** Move to the next (1) or previous (-1) whole poster. */
  function move(dir) {
    stop();
    const s = step();
    const w = loop();
    let from = track.scrollLeft;
    if (dir < 0 && from < s / 2) { from += w; set(from); } // room to go back
    else if (dir > 0 && from >= w - 1) { from -= w; set(from); }
    const to = Math.max(0, (Math.round(from / s) + dir) * s);
    if (still.matches) { set(to); wrap(); return; }
    const t0 = performance.now();
    const tick = (now) => {
      const t = Math.min(Math.max(now - t0, 0) / MOVE_MS, 1);
      set(from + (to - from) * ease(t));
      if (t < 1) frame = requestAnimationFrame(tick);
      else { frame = 0; wrap(); nextAt = Math.max(nextAt, performance.now() + STEP_MS); }
    };
    frame = requestAnimationFrame(tick);
  }

  const rest = () => { nextAt = performance.now() + REST_MS; };
  const keyboardInside = () => track.matches(':focus-visible') || !!track.querySelector(':focus-visible');

  setInterval(() => {
    if (frame || paused || still.matches || document.hidden || !onScreen || hover || touching) return;
    if (performance.now() < nextAt || keyboardInside()) return;
    move(1);
  }, 250);

  // Only a real mouse counts as hovering; a tap must not stop the row for good.
  track.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') hover = true; });
  track.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hover = false; });
  track.addEventListener('touchstart', () => { stop(); touching = true; }, { passive: true });
  for (const type of ['touchend', 'touchcancel']) {
    track.addEventListener(type, () => { touching = false; rest(); }, { passive: true });
  }
  track.addEventListener('wheel', () => { stop(); rest(); }, { passive: true });
  // A swipe or wheel scroll: loop once it has settled.
  let settle = 0;
  track.addEventListener('scroll', () => {
    if (frame || Math.abs(track.scrollLeft - pos) < 2) return;
    rest();
    clearTimeout(settle);
    settle = setTimeout(() => { if (!frame && !touching) wrap(); }, 160);
  }, { passive: true });
  // Keep a whole poster at the left edge when the width changes.
  addEventListener('resize', () => { stop(); set(Math.round(track.scrollLeft / step()) * step()); wrap(); });

  for (const [id, dir] of [['poster-prev', -1], ['poster-next', 1]]) {
    document.getElementById(id).addEventListener('click', () => { move(dir); rest(); });
  }
  pause.hidden = still.matches;
  pause.addEventListener('click', () => {
    paused = !paused;
    if (paused) { stop(); move(0); } else nextAt = performance.now() + 600;
    pause.setAttribute('aria-pressed', String(paused));
    pause.textContent = paused ? 'Play' : 'Pause';
  });
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => { onScreen = e.isIntersecting; }, { threshold: 0.2 }).observe(box);
  }
}
