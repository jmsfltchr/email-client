import { app, BrowserWindow, ipcMain, shell, dialog, safeStorage, powerMonitor, nativeTheme, session, nativeImage, webContents, screen } from 'electron';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { authorize, refresh } from './oauth.mjs';
import { Gmail } from './gmail.mjs';
import { AccountSync } from './sync.mjs';
import { buildRaw, toFull } from '../core/mime.mjs';
import { fetchContactPhotos, fetchOrgIcon } from './contacts.mjs';
import { Notion } from './notion.mjs';
import { parseDatabaseId, describeSchema, missingProperties, pageToRow, rowToProperties, platformOf } from '../core/notion.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEMO = process.argv.includes('--demo');
const NO_PANE_GROW = process.argv.includes('--no-pane-grow'); // keep the window size fixed (used by tests)
const POLL_MS = 60000;
const COLORS = ['#3b6fd4', '#c2571a', '#2f8f6b', '#8a4fc7', '#b8365c', '#5f6b7a'];

let win = null;
let config = { oauth: null, accounts: [], notion: null }; // accounts: {email, label, color, name, refreshEnc}; notion: {tokenEnc, dataSourceId, title, url}
const syncs = new Map(); // email -> AccountSync
const tokens = new Map(); // email -> {access_token, expires_at}
const fullCache = new Map(); // `${email}:${id}` -> toFull() result (small LRU)
const saveTimers = new Map();

// ------------------------------------------------------------ persistence

const dataPath = (name) => path.join(app.getPath('userData'), name);

function readJson(name, fallback) {
  try { return JSON.parse(fs.readFileSync(dataPath(name), 'utf8')); } catch { return fallback; }
}

function writeJson(name, value) {
  const file = dataPath(name);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

const mailFile = (email) => `mail-${email.replace(/[^a-z0-9@._-]/gi, '_')}.json`;

function enc(s) {
  if (safeStorage.isEncryptionAvailable()) return { v: safeStorage.encryptString(s).toString('base64') };
  return { plain: s }; // no OS keychain available; file is still mode 0600
}

function dec(o) {
  if (!o) return '';
  if (o.plain !== undefined) return o.plain;
  return safeStorage.decryptString(Buffer.from(o.v, 'base64'));
}

const saveConfig = () => writeJson('config.json', config);
const oauthClient = () => (config.oauth ? { clientId: config.oauth.clientId, clientSecret: dec(config.oauth.secretEnc) } : null);
const publicAccounts = () => config.accounts.map(({ email, label, color, name }) => ({ email, label, color, name }));
const emit = (event) => { if (win && !win.isDestroyed()) win.webContents.send('event', event); };

function scheduleSave(email, delay = 8000) {
  if (saveTimers.has(email)) return;
  saveTimers.set(email, setTimeout(() => flushSave(email), delay));
}

function flushSave(email) {
  clearTimeout(saveTimers.get(email));
  saveTimers.delete(email);
  const s = syncs.get(email);
  if (s) writeJson(mailFile(email), s.snapshot());
}

// ------------------------------------------------------------ accounts

// Sender images. Photos: {email: {at, photos:{addr:url}, denied}}. Icons: {root: {at, d: dataUrl|null}}.
let photoCache = {};
let iconCache = {};
const iconPending = new Map();
let iconActive = 0;
const iconQueue = [];
let iconSaveTimer = null;
const DAY_MS = 86400000;

const allPhotos = () => Object.assign({}, ...config.accounts.map((a) => photoCache[a.email]?.photos || {}));
const photosDenied = () => config.accounts.filter((a) => photoCache[a.email]?.denied).map((a) => a.email);

async function refreshPhotos(email, force = false) {
  const cached = photoCache[email];
  if (!force && cached && Date.now() - cached.at < DAY_MS) return;
  const sync = syncs.get(email);
  if (!sync) return;
  const r = await fetchContactPhotos(sync.gmail).catch(() => null);
  if (!r || (r.error && !r.denied && !Object.keys(r.photos).length)) return; // transient failure: keep what we have
  photoCache[email] = { at: Date.now(), photos: r.photos, denied: r.denied };
  writeJson('photos.json', photoCache);
  emit({ type: 'photos', photos: allPhotos(), denied: photosDenied() });
}

function runIconQueue() {
  while (iconActive < 4 && iconQueue.length) {
    const job = iconQueue.shift();
    iconActive++;
    job().finally(() => { iconActive--; runIconQueue(); });
  }
}

function orgIcon(root) {
  root = String(root || '').toLowerCase();
  const hit = iconCache[root];
  if (hit && Date.now() - hit.at < (hit.d ? 30 : 7) * DAY_MS) return hit.d;
  if (iconPending.has(root)) return iconPending.get(root);
  const p = new Promise((resolve) => {
    iconQueue.push(async () => {
      try {
        const d = await fetchOrgIcon(root);
        iconCache[root] = { at: Date.now(), d };
        clearTimeout(iconSaveTimer);
        iconSaveTimer = setTimeout(() => writeJson('icons.json', iconCache), 3000);
        resolve(d);
      } catch {
        resolve(null); // offline: try again next session, do not cache
      }
    });
    runIconQueue();
  });
  iconPending.set(root, p);
  return p;
}

async function accessToken(email) {
  const cached = tokens.get(email);
  if (cached && cached.expires_at - Date.now() > 60000) return cached.access_token;
  const acct = config.accounts.find((a) => a.email === email);
  if (!acct) throw new Error(`Unknown account ${email}`);
  const tok = await refresh(oauthClient(), dec(acct.refreshEnc));
  tokens.set(email, tok);
  return tok.access_token;
}

function startSync(email) {
  const state = readJson('state.json', null);
  const sync = new AccountSync({
    email,
    gmail: new Gmail(() => accessToken(email)),
    saved: readJson(mailFile(email), null),
    save: () => scheduleSave(email),
    emit,
    syncMonths: () => readJson('state.json', state)?.settings?.syncMonths ?? 12,
  });
  syncs.set(email, sync);
  sync.tick();
  refreshPhotos(email);
  return sync;
}

function requireSync(email) {
  const s = syncs.get(email);
  if (!s) throw new Error(`Account ${email} is not connected`);
  return s;
}

async function getFull(email, id) {
  const key = `${email}:${id}`;
  if (fullCache.has(key)) return fullCache.get(key);
  const full = toFull(await requireSync(email).gmail.getFull(id));
  fullCache.set(key, full);
  if (fullCache.size > 60) fullCache.delete(fullCache.keys().next().value);
  return full;
}

async function attachmentBytes(email, msgId, att) {
  if (att.attId) return requireSync(email).gmail.getAttachment(msgId, att.attId);
  return Buffer.from(att.data || '', 'base64url');
}

// ------------------------------------------------------------ Notion (the Testers tab)

let notionSchema = null;
const notionStatus = () => (config.notion ? { connected: true, title: config.notion.title, url: config.notion.url } : { connected: false });

function notionClient() {
  if (!config.notion) throw new Error('Connect a Notion database first.');
  return new Notion(dec(config.notion.tokenEnc));
}

async function notionSchemaNow(client) {
  if (!notionSchema) notionSchema = describeSchema((await client.dataSource(config.notion.dataSourceId)).properties);
  return notionSchema;
}

// ------------------------------------------------------------ IPC

const handlers = {
  bootstrap() {
    const messages = [];
    for (const s of syncs.values()) for (const m of s.messages.values()) messages.push(m);
    return { demo: DEMO, accounts: publicAccounts(), hasOAuthClient: !!config.oauth, state: readJson('state.json', null), messages, photos: allPhotos(), photosDenied: photosDenied(), room: paneRoom(), unread: Object.fromEntries([...syncs].map(([email, s]) => [email, [...s.unread]])) };
  },

  saveState(state) { writeJson('state.json', state); },

  setOAuthClient({ clientId, clientSecret }) {
    if (!/\.apps\.googleusercontent\.com$/.test(clientId || '')) throw new Error('That does not look like a Google OAuth client ID (it should end in .apps.googleusercontent.com).');
    config.oauth = { clientId: clientId.trim(), secretEnc: enc((clientSecret || '').trim()) };
    saveConfig();
    return true;
  },

  async addAccount({ label } = {}) {
    if (!config.oauth) throw new Error('Add your Google OAuth client in Settings first.');
    const tok = await authorize(oauthClient(), (url) => shell.openExternal(url));
    const profile = await new Gmail(async () => tok.access_token).profile();
    const email = profile.emailAddress.toLowerCase();
    tokens.set(email, tok);
    const existing = config.accounts.find((a) => a.email === email);
    if (existing) existing.refreshEnc = enc(tok.refresh_token);
    else config.accounts.push({ email, label: label || (config.accounts.length ? 'Personal' : 'Work'), color: COLORS[config.accounts.length % COLORS.length], name: '', refreshEnc: enc(tok.refresh_token) });
    saveConfig();
    syncs.get(email)?.stop();
    delete photoCache[email]; // new sign-in may carry new permissions
    startSync(email);
    emit({ type: 'accounts', accounts: publicAccounts() });
    win?.focus();
    return email;
  },

  removeAccount(email) {
    syncs.get(email)?.stop();
    const removed = [...(syncs.get(email)?.messages.keys() || [])].map((id) => `${email}:${id}`);
    syncs.delete(email);
    tokens.delete(email);
    clearTimeout(saveTimers.get(email));
    saveTimers.delete(email);
    config.accounts = config.accounts.filter((a) => a.email !== email);
    saveConfig();
    delete photoCache[email];
    writeJson('photos.json', photoCache);
    fs.rmSync(dataPath(mailFile(email)), { force: true });
    emit({ type: 'messages', added: [], removed });
    emit({ type: 'accounts', accounts: publicAccounts() });
  },

  updateAccount(email, patch) {
    const a = config.accounts.find((x) => x.email === email);
    if (!a) return;
    for (const k of ['label', 'color', 'name']) if (typeof patch[k] === 'string') a[k] = patch[k];
    saveConfig();
    emit({ type: 'accounts', accounts: publicAccounts() });
  },

  async getMessage(email, id) {
    const full = await getFull(email, id);
    let html = full.html;
    // Inline images referenced by cid: become data URIs (bounded).
    let budget = 30;
    for (const img of full.inline) {
      const spellings = [`cid:${img.cid}`, `cid:${encodeURIComponent(img.cid)}`].filter((s, i, all) => html.includes(s) && all.indexOf(s) === i);
      if (!spellings.length || img.size > 5e6 || budget-- <= 0) continue;
      const bytes = await attachmentBytes(email, id, img).catch(() => null);
      if (!bytes) continue;
      for (const s of spellings) html = html.split(s).join(`data:${img.mime};base64,${bytes.toString('base64')}`);
    }
    const strip = ({ filename, mime, size }, index) => ({ index, filename, mime, size });
    return { ...full, html, inline: undefined, attachments: full.attachments.map(strip) };
  },

  async saveAttachment(email, msgId, index) {
    const full = await getFull(email, msgId);
    const att = full.attachments[index];
    if (!att) throw new Error('Attachment not found');
    const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), path.basename(att.filename)) });
    if (canceled || !filePath) return null;
    fs.writeFileSync(filePath, await attachmentBytes(email, msgId, att));
    shell.showItemInFolder(filePath);
    return filePath;
  },

  async send(draft) {
    const sync = requireSync(draft.acct);
    const acct = config.accounts.find((a) => a.email === draft.acct);
    const attachments = [];
    for (const a of draft.attachments || []) {
      if (a.fwd) {
        const src = (await getFull(draft.acct, a.fwd.msgId)).attachments[a.fwd.index];
        if (src) attachments.push({ filename: src.filename, mime: src.mime, data: await attachmentBytes(draft.acct, a.fwd.msgId, src) });
      } else {
        attachments.push({ filename: a.filename, mime: a.mime, data: Buffer.from(a.dataB64, 'base64') });
      }
    }
    const raw = buildRaw({ ...draft, from: { name: acct.name, addr: acct.email }, attachments });
    const sent = await sync.gmail.send(raw, draft.threadId);
    const meta = await sync.fetchOne(sent.id).catch(() => null);
    if (meta) { emit({ type: 'messages', added: [meta], removed: [] }); scheduleSave(draft.acct, 500); }
    return { id: sent.id, threadId: sent.threadId };
  },

  /** Full-text search on Gmail's side. Returns message keys; unknown messages are fetched and emitted. */
  async searchRemote({ accts, q }) {
    const keys = [];
    for (const email of accts) {
      const sync = syncs.get(email);
      if (!sync) continue;
      const ids = [];
      for await (const id of sync.gmail.listIds(`${q} -in:drafts -in:chats`, { max: 200, urgent: true })) ids.push(id);
      const missing = ids.filter((id) => !sync.messages.has(id));
      if (missing.length) await sync.fetchMany(missing, 'search', true);
      for (const id of ids) if (sync.messages.has(id)) keys.push(`${email}:${id}`);
    }
    return keys;
  },

  /** RFC 8058 one-click unsubscribe: a POST the sender has promised needs no further interaction. */
  async unsubscribePost(url) {
    if (!/^https:\/\//i.test(url || '')) throw new Error('Unsubscribe address is not a secure web address.');
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`The sender's server answered ${res.status}.`);
    return true;
  },

  notionStatus,

  /** Connect (or re-point) the Testers tab. An empty key keeps the one already stored. */
  async notionConnect({ token, database } = {}) {
    const secret = (token || '').trim() || (config.notion ? dec(config.notion.tokenEnc) : '');
    if (!secret) throw new Error('Paste your Notion API key.');
    const id = parseDatabaseId(database);
    if (!id) throw new Error('That does not look like a Notion database link. Copy it with "Copy link" on the database page.');
    const client = new Notion(secret);
    const target = await client.resolve(id);
    const missing = missingProperties((await client.dataSource(target.dataSourceId)).properties);
    if (Object.keys(missing).length) await client.addProperties(target.dataSourceId, missing);
    config.notion = { tokenEnc: enc(secret), ...target };
    notionSchema = null;
    saveConfig();
    return notionStatus();
  },

  notionDisconnect() {
    config.notion = null;
    notionSchema = null;
    saveConfig();
    return notionStatus();
  },

  async notionLoad() {
    const client = notionClient();
    notionSchema = null;
    const schema = await notionSchemaNow(client);
    const pages = await client.queryAll(config.notion.dataSourceId);
    return { schema, rows: pages.map((p) => pageToRow(p, schema)) };
  },

  async notionCreate(patch) {
    const client = notionClient();
    const schema = await notionSchemaNow(client);
    return pageToRow(await client.createPage(config.notion.dataSourceId, rowToProperties(schema, patch)), schema);
  },

  async notionUpdate(id, patch) {
    const client = notionClient();
    const schema = await notionSchemaNow(client);
    return pageToRow(await client.updatePage(id, { properties: rowToProperties(schema, patch) }), schema);
  },

  /** Move a person to Notion's trash, or bring them back. */
  async notionTrash(id, trashed = true) {
    await notionClient().updatePage(id, { in_trash: !!trashed });
    return true;
  },

  syncNow() { for (const s of syncs.values()) { s.tick(); refreshPhotos(s.email); } },

  orgIcon,

  openExternal(url) {
    if (/^(https?:|mailto:)/i.test(url)) shell.openExternal(url);
  },

  paneRoom,
  setPaneExtra,

  focusWindow() {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  },
};

// ------------------------------------------------------------ app

const APP_ICON = path.join(__dirname, '../assets/icon.png');
const WEB_PARTITION = 'persist:stillmail-web';
const CHAT_PARTITION = 'persist:stillmail-chat'; // messaging sign-ins, kept apart from pages opened from email
const isWebUrl = (url) => /^https?:\/\//i.test(url);

function setupWebPane() {
  // Pages in the pane get no device or notification permissions.
  session.fromPartition(WEB_PARTITION).setPermissionRequestHandler((_wc, permission, done) => done(permission === 'fullscreen'));
  // Messaging sites: clipboard for copying messages, nothing else. They are told this is plain Chrome,
  // because several of them (and Google sign-in) turn away browsers that announce themselves as embedded.
  const chat = session.fromPartition(CHAT_PARTITION);
  chat.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'fullscreen' || permission === 'clipboard-sanitized-write'));
  chat.setUserAgent(app.userAgentFallback.replace(/\s(Electron|stillmail|Stillmail)\/\S+/gi, ''));
  app.on('web-contents-created', (_e, contents) => {
    if (contents.getType() !== 'webview') return;
    // Links that want a new window load in the pane itself; nothing but web pages may load there.
    // In a conversation, a link to somewhere else goes to the default browser so the chat stays put.
    contents.setWindowOpenHandler(({ url }) => {
      if (!isWebUrl(url)) return { action: 'deny' };
      if (contents.session === chat && platformOf(url) !== platformOf(contents.getURL())) shell.openExternal(url);
      else contents.loadURL(url);
      return { action: 'deny' };
    });
    contents.on('will-navigate', (e, url) => { if (!isWebUrl(url)) e.preventDefault(); });
  });
}

// Some messaging sites (Discord for one) keep the sign-in token out of storage while the page is open and
// write it back as the page unloads. A webview torn down with its window never unloads, so the sign-in
// would be gone on the next start. Before the window goes, each conversation is navigated away so it
// unloads like a closed tab, then the partition's storage is written to disk.
let chatsSettled = null; // promise once under way; cleared when a new window opens
function settleChats() {
  chatsSettled ??= (async () => {
    const chat = session.fromPartition(CHAT_PARTITION);
    const pages = webContents.getAllWebContents().filter((c) => !c.isDestroyed() && c.getType() === 'webview' && c.session === chat);
    for (const c of pages) c.on('will-prevent-unload', (e) => e.preventDefault()); // "leave site?" must not hold up quitting
    await Promise.race([
      Promise.all(pages.map((c) => c.loadURL('about:blank').catch(() => {}))),
      new Promise((done) => setTimeout(done, 2000)),
    ]);
    await chat.flushStorageData();
    await chat.cookies.flushStore().catch(() => {});
  })();
  return chatsSettled;
}
let chatsDone = false;

// Side panes widen the window instead of squeezing what is already on screen.
// base: the window's width and left edge without panes; extra: what the panes currently add.
const panes = { extra: 0, base: null, quietUntil: 0, timer: null };

/** How much wider the window could get on its display (it may slide left to fit). */
function paneRoom() {
  if (!win || win.isDestroyed() || NO_PANE_GROW || win.isMaximized() || win.isFullScreen()) return 0;
  const b = win.getBounds();
  return Math.max(0, screen.getDisplayMatching(b).workArea.width - (panes.base?.width ?? b.width));
}

function setPaneExtra(px, { keepWindow = false } = {}) {
  if (!win || win.isDestroyed()) return { granted: 0 };
  if (keepWindow) {
    // A divider was dragged: the window is as it should be, only the share of it that is panes changed.
    const b = win.getBounds();
    const extra = Math.max(0, Math.min(Math.round(Number(px) || 0), b.width - win.getMinimumSize()[0]));
    panes.extra = extra;
    panes.base = extra ? { width: b.width - extra, x: panes.base?.x ?? b.x } : null;
    rememberWindow();
    emit({ type: 'room', room: paneRoom() });
    return { granted: extra };
  }
  const extra = Math.min(Math.max(0, Math.round(Number(px) || 0)), paneRoom());
  if (win.isMaximized() || win.isFullScreen()) { panes.extra = 0; panes.base = null; return { granted: 0 }; }
  if (extra === panes.extra) return { granted: extra };
  const b = win.getBounds();
  if (!panes.base) panes.base = { width: b.width, x: b.x };
  const area = screen.getDisplayMatching(b).workArea;
  const width = panes.base.width + extra;
  // Grow to the right; slide left only as far as needed to stay on the display, and slide back on closing.
  const x = Math.max(area.x, Math.min(panes.base.x, area.x + area.width - width));
  panes.quietUntil = Date.now() + 600;
  win.setBounds({ x, y: b.y, width, height: b.height });
  panes.extra = extra;
  if (!extra) panes.base = null;
  return { granted: extra };
}

/** Save the window's own size and place (without any pane widening) for the next launch. */
function rememberWindow() {
  if (!win || win.isDestroyed() || win.isMaximized() || win.isFullScreen() || win.isMinimized()) return;
  const b = win.getBounds();
  try { writeJson('window.json', { ...b, width: panes.base?.width ?? b.width, x: panes.base?.x ?? b.x }); } catch { /* not worth failing over */ }
}

function savedWindow() {
  const b = readJson('window.json', null);
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return {};
  const area = screen.getDisplayMatching(b).workArea;
  const width = Math.min(Math.max(b.width, 980), area.width);
  const height = Math.min(Math.max(b.height, 600), area.height);
  // keep it fully on a display that still exists
  return { width, height, x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)), y: Math.max(area.y, Math.min(b.y, area.y + area.height - height)) };
}

function watchPaneRoom() {
  const changed = () => {
    if (Date.now() > panes.quietUntil && panes.base && win && !win.isDestroyed()) {
      // The user moved or resized the window while panes are open: that is the new starting point.
      const b = win.getBounds();
      panes.base = { width: Math.max(win.getMinimumSize()[0], b.width - panes.extra), x: b.x };
    }
    clearTimeout(panes.timer);
    panes.timer = setTimeout(() => { emit({ type: 'room', room: paneRoom() }); rememberWindow(); }, 150);
  };
  for (const name of ['resize', 'move', 'maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen']) win.on(name, changed);
  Object.assign(panes, { extra: 0, base: null });
}

function createWindow() {
  chatsSettled = null;
  chatsDone = false;
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    ...savedWindow(),
    minWidth: 980,
    minHeight: 600,
    title: 'Stillmail',
    icon: APP_ICON, // window and taskbar icon on Windows and Linux
    backgroundColor: '#16171a',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, spellcheck: true, webviewTag: true },
  });
  win.loadFile(path.join(__dirname, '../renderer/index.html'));
  // The UI never navigates; anything else goes to the system browser.
  // The in-app browser pane is a <webview>: an ordinary sandboxed web page with no access to the app.
  win.webContents.on('will-attach-webview', (e, prefs, params) => {
    delete prefs.preload;
    delete prefs.preloadURL;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    if (params.partition === CHAT_PARTITION) {
      // Messaging pages get one script of ours, which hands their notifications to the Testers tab,
      // and they keep running at full speed while another tab is in front so that messages still arrive.
      prefs.preload = path.join(__dirname, 'chat-preload.cjs');
      prefs.backgroundThrottling = false;
    }
    if (![WEB_PARTITION, CHAT_PARTITION].includes(params.partition) || (params.src && !isWebUrl(params.src))) e.preventDefault();
  });
  win.webContents.setWindowOpenHandler(({ url }) => { handlers.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return; // reloading the app itself is fine
    e.preventDefault();
    handlers.openExternal(url);
  });
  win.on('close', (e) => {
    if (chatsDone) return;
    e.preventDefault();
    settleChats().finally(() => { chatsDone = true; win?.close(); });
  });
  watchPaneRoom();
  win.on('closed', () => { win = null; });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => handlers.focusWindow());
  app.whenReady().then(() => {
    // Run from source (npm start) the Dock would show Electron's icon; a packaged app has its own.
    if (process.platform === 'darwin' && !app.isPackaged) app.dock?.setIcon(nativeImage.createFromPath(APP_ICON));
    setupWebPane();
    nativeTheme.themeSource = 'dark'; // native menus, dialogs and form controls match the UI
    config = { ...config, ...readJson('config.json', config) };
    photoCache = readJson('photos.json', {});
    iconCache = readJson('icons.json', {});
    for (const [name, fn] of Object.entries(handlers)) {
      ipcMain.handle(name, async (_e, ...args) => fn(...args));
    }
    if (!DEMO) for (const a of config.accounts) startSync(a.email);
    createWindow();
    setInterval(() => handlers.syncNow(), POLL_MS);
    powerMonitor.on('resume', () => handlers.syncNow());
    app.on('activate', () => { if (!win) createWindow(); else handlers.focusWindow(); });
  });
  app.on('before-quit', (e) => {
    for (const email of syncs.keys()) flushSave(email);
    if (!win || chatsDone) return;
    e.preventDefault(); // quit again once the conversations have unloaded
    settleChats().finally(() => { chatsDone = true; app.quit(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
}
