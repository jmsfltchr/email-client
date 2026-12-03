// Side panes (the reader, the browser beside it, the Testers browser) are added by making the
// window wider, so the columns already on screen keep their size. When the display has no room
// for that, the layout falls back to sharing the existing width ("squeezed").

import { useEffect } from './util.mjs';
import { S, notify } from './store.mjs';

export const READER_W = 620;
export const WEB_W = 760;
export const CHAT_W = 760;

let applied = 0; // extra width the window currently has
let seq = 0;
let sharing = false; // panes were opened without room to widen: stay in that mode until they are all closed

/** The extra widths this state would like, most generous first. */
function wanted(s, reading) {
  if (s.view === 'settings') return [0];
  if (reading) return s.web ? [READER_W + WEB_W, READER_W] : [READER_W];
  if (s.view === 'testers' && s.testers.browser && !s.testers.wide) return [CHAT_W];
  return [0];
}

/** Remember how wide the existing columns are, so they can be held at that width. */
function freeze() {
  const root = document.documentElement;
  const main = document.querySelector('.app > main:not(.off)');
  if (main) root.style.setProperty('--main-w', `${Math.round(main.getBoundingClientRect().width)}px`);
  const people = document.querySelector('.testers:not(.off) .t-people');
  if (people) root.style.setProperty('--people-w', `${Math.round(people.getBoundingClientRect().width)}px`);
}

export const isReading = (s) => s.ready && !!s.open && s.accounts.length > 0 && s.view !== 'settings';

/**
 * The layout for the current state. Safe to call from any view while it renders, in any order:
 * the first caller to see that panes are about to open records the existing column widths.
 *   roomy:  the window is (being) widened by everything the panes need: existing columns keep their width
 *   moving: the window is changing size right now: hold every column at a fixed width until it has
 */
export function paneLayout(s = S) {
  const want = wanted(s, isReading(s));
  if (!want[0]) sharing = false;
  const grant = sharing ? 0 : want.find((w) => w <= s.room) ?? 0;
  // Space that turns up later (the window was moved or resized) does not rearrange an open view.
  if (want[0] && !grant && !applied) sharing = true;
  if (grant !== applied && applied === 0 && !document.documentElement.classList.contains('panes-held')) {
    freeze(); // the DOM still shows the layout from before this change
    document.documentElement.classList.add('panes-held');
  }
  return { grant, roomy: grant > 0 && grant === want[0], moving: grant !== applied };
}

/** For the app shell: the layout, plus asking the window to take the width it calls for. */
export function usePaneLayout(s) {
  const layout = paneLayout(s);
  const { grant } = layout;
  useEffect(() => {
    if (grant === applied) return;
    const mine = ++seq;
    // The window belongs to the real app shell even when the mailbox is the demo one.
    Promise.resolve(window.mailApi?.setPaneExtra?.(grant)).catch(() => null).then(() => {
      if (mine !== seq) return;
      applied = grant;
      if (!grant) document.documentElement.classList.remove('panes-held');
      notify();
    });
  }, [grant]);
  return layout;
}
