// Column layout.
//
// Side panes (the reader, the browser beside it, the Testers browser) are added by making the
// window wider, so the columns already on screen keep their size. When the display has no room
// for that, the layout falls back to sharing the existing width ("squeezed").
//
// Every divider between columns can be dragged. A column's width is remembered and used the
// next time it opens.

import { html, useEffect, cx } from './util.mjs';
import { S, notify, saveSoon } from './store.mjs';
import { clampWidth, DEFAULT_WIDTHS } from '../core/classify.mjs';

let applied = 0; // extra width the window currently has for panes
let appliedStep = 0; // which of the wanted steps that is (0 = everything asked for)
let seq = 0;
let sharing = false; // panes were opened without room to widen: stay in that mode until they are all closed
let heldFor = null; // the transition the current column measurements were taken for
let dragging = false;
let last = { grant: 0, roomy: false, moving: false };

/** Publish the remembered widths to CSS (--side-w, --reader-w, ...). */
export function applyWidths() {
  const root = document.documentElement;
  for (const [k, v] of Object.entries(S.user.widths)) root.style.setProperty(`--${k}-w`, `${v}px`);
}

/** The extra widths this state would like, most generous first. */
function wanted(s) {
  const w = s.user.widths;
  if (s.view === 'settings') return [0];
  if (isReading(s)) return s.web ? [w.reader + w.web, w.reader] : [w.reader];
  if (s.view === 'testers' && s.testers.browser && !s.testers.wide) return [w.chat];
  return [0];
}

/** Remember how wide the flexible columns are, so they can be held there while the window changes size. */
function freeze() {
  const root = document.documentElement;
  const main = document.querySelector('.app > main:not(.off)');
  if (main && main.offsetWidth) root.style.setProperty('--main-w', `${Math.round(main.getBoundingClientRect().width)}px`);
  const people = document.querySelector('.testers:not(.off) .t-people');
  if (people && people.offsetWidth) root.style.setProperty('--people-w', `${Math.round(people.getBoundingClientRect().width)}px`);
}

export const isReading = (s) => s.ready && !!s.open && s.accounts.length > 0 && s.view !== 'settings';

/**
 * The layout for the current state. Safe to call from any view while it renders, in any order:
 * the first caller to see that the window is about to change size records the column widths.
 *   roomy:  the window is (being) widened by everything the panes need: existing columns keep their width
 *   moving: the window is changing size right now: hold every column at a fixed width until it has
 */
export function paneLayout(s = S) {
  if (dragging) return last; // a divider is being dragged: nothing else moves
  const want = wanted(s);
  if (!want[0]) sharing = false;
  const step = sharing ? -1 : want.findIndex((w) => w <= s.room);
  const grant = step < 0 ? 0 : want[step];
  // Space that turns up later (the window was moved or resized) does not rearrange an open view.
  if (want[0] && !grant && !applied) sharing = true;
  if (grant !== applied && heldFor !== grant) {
    freeze(); // the DOM still shows the layout from before this change
    heldFor = grant;
  }
  last = { grant, step: Math.max(0, step), roomy: grant > 0 && step === 0, moving: grant !== applied };
  return last;
}

/** For the app shell: the layout, plus asking the window to take the width it calls for. */
export function usePaneLayout(s) {
  if (s.ready && !dragging) applyWidths();
  const layout = paneLayout(s);
  const { grant, step } = layout;
  useEffect(() => {
    if (grant === applied || dragging) return;
    const mine = ++seq;
    // The window belongs to the real app shell even when the mailbox is the demo one.
    Promise.resolve(window.mailApi?.setPaneExtra?.(grant)).catch(() => null).then(() => {
      if (mine !== seq) return;
      applied = grant;
      appliedStep = step;
      heldFor = null;
      notify();
    });
  }, [grant]);
  return layout;
}

// ------------------------------------------------------------ dragging dividers

const visibleWidth = (selectors) => {
  for (const sel of selectors) {
    const w = document.querySelector(sel)?.getBoundingClientRect().width;
    if (w) return w;
  }
  return 0;
};

/** After a drag: the window has not moved, so tell it how much of its width is now panes. */
function settle() {
  dragging = false;
  document.body.classList.remove('resizing');
  saveSoon();
  if (applied) {
    const now = wanted(S)[appliedStep] ?? applied;
    if (now !== applied) {
      S.room += now - applied; // the part of the window that is not panes changed by the same amount
      applied = now;
      window.mailApi?.setPaneExtra?.(now, { keepWindow: true });
    }
  }
  notify();
}

/**
 * A draggable divider on one edge of a column.
 *   k      the width it sets (side, reader, web, chat, detail, notes)
 *   edge   which edge of that column it sits on
 *   gives  the neighbour that gives up or takes the width: another remembered width (e.g. 'reader'
 *          for the divider between reader and browser), or CSS selectors for the flexible column
 */
export function Splitter({ k, edge = 'left', gives }) {
  const begin = (e) => {
    if (e.button !== 0 || dragging) return;
    e.preventDefault();
    const handle = e.currentTarget;
    // Double-click resets. (Detected here: the layer used while dragging would swallow a real dblclick.)
    const again = e.timeStamp - (handle._downAt || -1e9) < 400;
    handle._downAt = e.timeStamp;
    if (again) { reset(); return; }
    handle.classList.add('on');
    paneLayout(); // make sure `last` is current before it is frozen
    dragging = true;
    document.body.classList.add('resizing');
    // Embedded web pages take mouse events for themselves, so for the length of the drag a
    // transparent layer covers the window and the drag is tracked on that.
    const shield = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'drag-shield' }));
    const paired = typeof gives === 'string';
    const start = {
      x: e.clientX,
      w: handle.parentElement.getBoundingClientRect().width, // what is on screen, which in a shared layout can be less than remembered
      other: paired ? visibleWidth([`.${gives === 'reader' ? 'app > .reader' : gives}`]) || S.user.widths[gives] : visibleWidth(gives || []),
    };
    const move = (ev) => {
      if (ev.type === 'pointermove' && ev.buttons === 0) { end(); return; } // released somewhere we did not see
      const d = (ev.clientX - start.x) * (edge === 'left' ? -1 : 1);
      let w = clampWidth(k, start.w + d);
      if (paired) {
        const o = clampWidth(gives, start.other - (w - start.w));
        w = clampWidth(k, start.w + (start.other - o)); // the pair's total stays the same
        S.user.widths = { ...S.user.widths, [k]: Math.round(w), [gives]: Math.round(start.other - (w - start.w)) };
      } else {
        if (start.other) w = Math.min(w, start.w + Math.max(0, start.other - 280)); // leave the flexible column usable
        S.user.widths = { ...S.user.widths, [k]: Math.round(w) };
      }
      applyWidths();
    };
    // However the drag stops (release, cancel, or a release we missed) it must end cleanly.
    function end(ev) {
      if (ev?.type === 'pointerup') move(ev); // the release point counts, even if the last move never arrived
      handle.classList.remove('on');
      shield.remove();
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', end, true);
      window.removeEventListener('pointercancel', end, true);
      settle();
    }
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', end, true);
  };
  function reset() {
    paneLayout();
    dragging = true;
    S.user.widths = { ...S.user.widths, [k]: DEFAULT_WIDTHS[k] };
    applyWidths();
    settle();
  }
  return html`<div class=${cx('splitter', edge)} role="separator" aria-orientation="vertical" title="Drag to resize · double-click to reset" onPointerDown=${begin}></div>`;
}
