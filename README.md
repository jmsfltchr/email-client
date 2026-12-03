# Stillmail

A calm desktop Gmail client. The default is to do nothing: there is no unread count and nothing to clear. People you correspond with come first, notification mail is grouped by topic, and only out-of-the-ordinary mail asks for attention.

![Home](docs/home.png)

## Try it

```bash
npm install
```

```bash
npm run demo
```

`npm run demo` opens the app on a fictional two-account mailbox, so you can try everything without connecting Gmail. `npm start` runs it for real.

## Connecting Gmail

Stillmail talks to Gmail directly from your machine with your own Google OAuth client. No server sits in between.

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Gmail API**.
2. Also enable the **People API** (used only for contact photos). Configure the OAuth consent screen. Add the scopes `gmail.readonly`, `gmail.send`, `contacts.readonly` and `contacts.other.readonly`, and add each of your Gmail addresses as a test user (for a Workspace account you can choose *Internal* instead).
3. Create credentials → **OAuth client ID** → application type **Desktop app**.
4. Start Stillmail, paste the client ID and secret, then **Connect a Gmail account** once per account. Each account gets a tag (Work, Personal, …) you can rename and recolour in Settings.

While the consent screen is in *Testing*, Google expires sign-ins after 7 days. Publishing the app (it can stay unverified for personal use) removes that limit.

Stillmail requests read-only access to mail and contacts, plus permission to send. It never archives, labels, marks as read or deletes anything in Gmail. All of its own state (who is important, topic order, dismissals) is stored locally.

## Connecting Notion

The Testers tab reads and writes one Notion database directly on Notion's servers, using an API key that you create in Notion and give access to that database.

1. In Notion's developer settings (`notion.so/developers`), create an **API key** for Stillmail that can read, update and insert content, and copy it.
2. Make sure the key can reach the database. If Notion asks which pages the key may use, choose the database; otherwise open the database as a full page and add the key under **••• → Connections**.
3. In Stillmail, open **Testers**, paste the API key and the database's link (**••• → Copy link**), and press **Connect**.

Stillmail adds a text column called **Conversation links** (one link per line, readable and clickable in Notion too) and, if the database has no multi-select column yet, a **Tags** column. Everything else is left as it is. The API key is stored encrypted with the operating system's keychain. *Remove* moves a person to Notion's trash, where it can be restored.

## How it works

**People.** Every conversation with a person, newest first, whoever wrote last: mail from people, your replies, and mail you start (including notes to yourself). A conversation where you wrote last is shown lighter with "You:". *Dismiss* removes a conversation until something new arrives in it. A sender is a **Person** if you have ever written to them. Automatic replies (such as a vacation responder) do not count, and a mass sender (list headers or a no-reply style address) only counts once you have written to it at least twice and at least once for every ten emails it has sent.

**Machines.** An address that has sent you several emails (3 by default) and never had a reply is a **Machine**: a notification channel. So is anything with bulk-mail headers or a no-reply style address. You can override any address in the reader or in Settings.

**Topics.** Within a channel, subjects are reduced to a pattern (ids, dates and amounts are collapsed) and grouped, so `Your order #123 has shipped` and `Your order #456 has shipped` are one topic. Shared `[tags]`, single varying words, and common prefixes are also grouped. A sender whose subject changes with every issue, such as a newsletter, is treated as a single topic named after the address alone; this is detected automatically, and *One topic for this sender* forces it for any address. When that is not enough, *Define topic by pattern…* lets you group with a regular expression. Topics are shown as `Org › channel › topic` with the time of the latest email, over the period chosen at the top of the panel. Topics are listed by their most recent email, newest first.

**Attention.** A notification email is escalated when:

- its topic is new or rare for an established channel, or returns after 90+ days,
- its subject or preview contains an alarm word (overdue, expired, revoked, failed, suspended, unusual activity, … editable in Settings),
- it comes from an unfamiliar sender that is neither important nor a channel,
- or you flag it yourself.

Dismiss an item, or choose *Never flag topic* if a topic is always noise. Channels that send a different subject every time (newsletters, marketing) are not flagged for novelty.

**Faces and colours.** People are circles and organisations are rounded squares. A person shows their contact photo when your Google contacts have one, otherwise their initials. A notification channel shows its organisation's site icon at full size with no backing tile, otherwise its initial on a coloured square. The organisation's name is underlined in its brand colour, picked automatically as the dominant colour of the icon that is not near white, near black or grey; a monochrome logo gets a white underline (and a dark logo on a transparent background is inverted so it shows on the dark theme). An organisation with no icon gets a colour assigned from a fixed palette, which never changes. People at a company share its colour, while people on public mailboxes (gmail.com and similar) each get their own. Icons are fetched from Google's favicon service and cached; photos and icons can be turned off in Settings.

**Unread dot.** Rows in People and Attention show a blue dot while Gmail still has the message unread and you have not opened it here. Reading it on your phone or in Gmail clears the dot within a minute; opening it in Stillmail clears it here only, because Stillmail never changes anything in Gmail. There is still no unread count.

**Bump.** Any row in People, Attention or Notifications can be bumped (row button, reader button, or `b`). It jumps to the top, and its bump date replaces its received date for ordering and fading, so it stays on the list while untouched rows slip away. Bump again to keep it there; newer mail on a bumped topic simply takes over. A bumped row shows its age as a purple pill (the age is still the real one).

**Moved up.** A green ↑ marks a row that has risen because new mail arrived since you last looked at the app. The marks stay while you are looking, and through a quick switch to another window; they clear for a row when you open it, and for all rows the next time you come back after being away for five minutes or more. It can appear alongside the yellow flag dot and the blue unread dot.

**Time tabs.** People, Attention and Notifications each have their own 24h / 3d / 7d / 30d / 90d tabs, remembered separately. People and Attention use the bump date where there is one, and anything you flagged yourself stays in Attention whatever the tab. People has one more tab, *All*, and when older conversations exist a *Show older* link at the bottom that moves its tabs to the next longer period.

**Panes widen the window.** Opening an email, opening a link beside it, or opening the browser in Testers adds a column by making the window wider to the right, so the columns already on screen keep their size; closing it narrows the window back. Near the right edge of the display the window slides left as far as needed and slides back afterwards. If the display has no room (or the window is maximised or full screen), the panes share the existing width instead, as before.

**Resizable columns.** Every divider between columns can be dragged: sidebar, list, reader and browser in the mail views, and the people list, detail panel, notifications and browser in Testers. The divider follows the mouse and the two columns either side trade width; the window itself does not move. Each column's width is saved and used from then on, including the next time that pane opens and after a restart, as are the window's own size and position. Double-click a divider to put that column back to its default width.

**Links.** Clicking a link in an email opens the page in a browser pane to the right of the message, with back, forward, reload and *Open in default browser*. The address box shows the site and page title; point at it to see the full address, and click to copy it. ⌘-click (Ctrl-click on Windows and Linux) sends a link straight to your default browser instead. The pane is an isolated web page with its own cookies; it has no access to your mail and no camera, microphone, location or notification permissions. `mailto:` links start a new message.

**Reading.** A Light / Dark switch at the top of the reader sets how message bodies are shown, and is remembered. Earlier messages quoted inside a reply are folded behind a ••• button so each message shows only what is new; forwards are left open. Opening a conversation lands on the latest unread message (or the one you clicked), with any other unread messages opened too; when three or more already-seen messages precede it they are tucked into a single "N earlier messages" line. ⌘F (Ctrl+F) finds text across the open conversation, with Enter and Shift+Enter to step through matches.

**Images.** Pictures attached inside a message always show. Pictures fetched from the web load automatically in mail from people you correspond with and from senders you allow with *Always from …*; for other senders they are held back (they are how senders track opens) until you click *Show images*. Settings has a switch to load them everywhere.

**Dismissing a topic.** Hover a topic in Notifications and click *Dismiss* to hide it until a new email arrives on that topic; when it comes back it shows only what is new. *Show dismissed* at the bottom of the section lists the hidden topics, greyed out, each with *Restore*.

**Unsubscribe.** When a message offers a way to unsubscribe, an *Unsubscribe* action appears under it and always asks for confirmation first, saying exactly what it will do. It uses the sender's one-click unsubscribe request when offered, otherwise sends the unsubscribe email the sender asks for, otherwise opens their unsubscribe page in the browser pane for you to finish.

**Fading.** Mail is at full strength for 7 days, dimmed until 30 days, then leaves the home view and lives on in Search. Both cutoffs are settings.

**Filters.** Account tags and the org / channel / topic tree in the sidebar are multi-select and filter every view.

**Search.** Narrow by sender first: pick one or more domains, then exact addresses, then type text. Counts update as you go. Quick search covers subjects and previews of synced mail instantly; press Enter to run the same query against full message text on Gmail.

**Testers.** A separate tab for keeping track of the people you talk to during a test programme, whichever app the conversation is in. The list lives in one Notion database (see *Connecting Notion* below): each row is a person, the database's own columns (multi-select, select, status, checkbox, date, number, text) are shown and editable as tags and notes, and each person can have any number of conversation links. Paste a link and the platform is recognised from its address: Instagram, Discord, Slack, Teams and LinkedIn open in a browser pane beside the list, anything else opens there as a plain web page, and an email address shows the latest mail with that person in the reader (or starts a new message). Each platform keeps its own pane, so switching between a Slack and a Discord conversation does not reload either, and panes stay open while you visit other tabs. It works the other way round too: *Open browser* shows the browser with a tab for each of the five services (nothing loads until you click one), and as you move between conversations there the details follow, showing the person that conversation is linked to. If it is linked to nobody, you are offered to add its person as a new tester (the name is guessed from the page title) or to search for someone already listed and link it to them. Desktop notifications raised by the pages in the browser are collected in a pane on the right, newest first, as a list of people to answer; they are kept between sessions. Clicking one archives it to a collapsed tray and clicks the notification inside its page, so the site opens the conversation and the details follow as above. If that page has been reloaded or closed since, the conversation is found by the person's name instead, or the service's inbox is shown. Once a database is connected, the five service tabs are loaded behind the scenes when Stillmail starts, so messages arrive without visiting the tab; a tab you close with ✕ stays closed at the next start until you open it again. Each service's own desktop notification setting must be on. LinkedIn may not raise a notification from the page at all, so when the unread count in its page title goes up a stand-in entry is added instead; it cannot say who wrote and opens the LinkedIn inbox. A dot on the Testers tab shows that someone is waiting, and Stillmail's own desktop notifications (if enabled in Settings) announce them when you are elsewhere. The panes use their own browser profile: you sign in to each service once, and those sign-ins are kept apart from the pane that opens links found in email. ⌘-click (Ctrl-click) a link to use your default browser instead.

**Desktop notifications** fire only for mail from people and escalated mail.

## Keyboard

| Key | Action |
| --- | --- |
| `c` | Compose |
| `/` | Search |
| `g` | Focus (home) |
| `t` | Testers |
| `,` | Settings |
| `r` / `a` / `f` | Reply / reply all / forward the open conversation |
| `b` | Bump the open conversation (or its topic) to the top of its list |
| `e` | Dismiss the open conversation from its list, and close |
| `⌘F` / `Ctrl+F` | Find in the open conversation (otherwise go to Search) |
| `Esc` | Close reader or dialog |
| `Ctrl/⌘ + Enter` | Send |

## Development

```bash
npm test
```

```bash
npm run e2e
```

`npm test` runs unit tests for classification, MIME building and sync. `npm run e2e` drives the real Electron app in demo mode and needs [Playwright](https://playwright.dev/) installed (`npm i -D playwright`); on a headless Linux box wrap it in `xvfb-run -a`. `npm run e2e:panes` checks the window-widening behaviour and needs a display at least 2920px wide (`xvfb-run -a -s "-screen 0 3400x1200x24"`).

```
src/core      pure logic: sender classification, topic clustering, attention rules, MIME
src/main      Electron main process: OAuth, Gmail REST client, sync, persistence, IPC
src/renderer  UI (Preact + htm, no build step) and the demo mailbox
```

`npm run dist` packages an installer with electron-builder. The app icon lives in `assets/icon.svg`; `npm run icons` regenerates the platform files in `build/` and `src/assets/` from it (needs Playwright).

## Known limits

- The first sync fetches metadata for 12 months of received mail (configurable) and all sent mail; it runs at about 30 messages a second to stay inside Gmail's per-minute quota, so a large mailbox takes a while (roughly half an hour for 50,000 messages). The app is usable while it runs.
- Composing is plain text. Drafts are not saved to Gmail.
- Notifications need the app to be running; closing the window quits it on Windows and Linux.
- Organisation names come from the sender's registrable domain, using a built-in list of common two-level suffixes rather than the full Public Suffix List.
