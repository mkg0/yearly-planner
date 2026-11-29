#!/usr/bin/env node
// Yearly Planner, served with a place to save: this small server hands out the built page (dist/)
// and keeps the plan in one file, plan.json. Plain Node, no packages.
//
//   npm run build && node server.js     serves on port 5173, to this computer and the home network
//   PORT=9000 node server.js            another port
//   HOST=127.0.0.1 node server.js       this computer only
//   YP_DIR=/some/folder node server.js  keep plan.json, its backups and the PIN in another folder
//
// Nothing of the plan is given out without the PIN, not even for reading: until a device has given
// it, the server sends only the empty page with its lock screen. The PIN is set once, from this
// computer, and a device that has given it stays signed in for 30 days.
// Wrong PINs are punished hard; the rules are in server/lockout.js.
// To set a new PIN, stop the server, delete .auth.json and start it again.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { MIN_GAP_MS, afterTry, fresh, triesLeft, waitLeft } from './server/lockout.js';
import { planIn } from './server/plan.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DIST = path.join(ROOT, 'dist');                                  // the built page
const DIR = path.resolve(process.env.YP_DIR || path.join(ROOT, 'data')); // where the plan is kept
const PLAN = path.join(DIR, 'plan.json'), AUTH = path.join(DIR, '.auth.json'), BACKUPS = path.join(DIR, 'backups');
// 5173 is the address the planner was first used at in the browser, before there was a server.
// Keeping it means a plan saved in that browser is found, and moved here, on the first visit.
const PORT = +process.env.PORT || 5173, HOST = process.env.HOST || '0.0.0.0';

// ---- what is handed out: the built page's own files and nothing else ----
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
const HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; " +
    "img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

// ---- the PIN, and the devices that have given it ----
// Kept in .auth.json: the PIN as a salted scrypt hash, never the PIN itself; a hash of each
// device's token with the day it runs out; and the count of wrong tries.
const PIN_MIN = 6, PIN_MAX = 64;
const SESSION_DAYS = 30, SESSION_MAX = 20;
const WRONG_PAUSE_MS = 800;                 // every wrong answer is held back this long before it is sent
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

let auth = { pin: null, sessions: [], fails: { local: fresh(), remote: fresh() } };
try {
  const kept = JSON.parse(fs.readFileSync(AUTH, 'utf8'));
  auth = { ...auth, ...kept, fails: { local: { ...fresh(), ...kept.fails?.local }, remote: { ...fresh(), ...kept.fails?.remote } } };
} catch {}
const saveAuth = () => writeFile(AUTH, JSON.stringify(auth, null, 2), 0o600);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const hashPin = (pin, salt) => new Promise((ok, no) => crypto.scrypt(String(pin), Buffer.from(salt, 'hex'), 32, SCRYPT, (e, key) => (e ? no(e) : ok(key))));
async function pinFits(pin) {
  const key = await hashPin(pin, auth.pin.salt), want = Buffer.from(auth.pin.hash, 'hex');
  return key.length === want.length && crypto.timingSafeEqual(key, want);
}
const okPin = pin => typeof pin === 'string' && pin.length >= PIN_MIN && pin.length <= PIN_MAX && /^\d+$/.test(pin);
const sleep = ms => new Promise(ok => setTimeout(ok, ms));

// Wrong tries are counted apart for this computer and for everything else, so a device on the
// network that guesses cannot lock out the person sitting at the computer.
const side = req => (isLocal(req) ? 'local' : 'remote');
const lastTry = { local: 0, remote: 0 };    // when each side last had a try looked at
/** What a device that is not signed in is told about signing in: never anything about the plan. */
const gate = req => {
  const who = side(req);
  return { pin: !!auth.pin, local: isLocal(req), wait: waitLeft(auth.fails[who], Date.now()), locked: who === 'remote' && auth.fails.remote.locked };
};

function cookieOf(req, name) {
  for (const part of String(req.headers.cookie || '').split(';')) { const [k, ...v] = part.trim().split('='); if (k === name) return v.join('='); }
  return '';
}
function sessionOf(req) {
  const token = cookieOf(req, 'yp_session');
  if (!token || !auth.pin) return null;
  const h = sha(token), now = Date.now();
  return auth.sessions.find(s => s.until > now && s.hash.length === h.length && crypto.timingSafeEqual(Buffer.from(s.hash), Buffer.from(h))) || null;
}
const signedIn = req => !!sessionOf(req);
function signIn(res) {
  const token = crypto.randomBytes(32).toString('base64url'), now = Date.now();
  auth.sessions = auth.sessions.filter(s => s.until > now).slice(-(SESSION_MAX - 1));
  auth.sessions.push({ hash: sha(token), until: now + SESSION_DAYS * 864e5 });
  saveAuth();
  res.setHeader('Set-Cookie', `yp_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 86400}`);
}

// ---- who is asking ----
const isLocal = req => { const a = req.socket.remoteAddress || ''; return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; };
// The names this server answers to: its own addresses. A request under another name (a web page
// elsewhere that points its own name at this computer) is turned away.
function hostOk(req) {
  const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const mine = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase(), os.hostname().toLowerCase().replace(/\.local$/, '') + '.local']);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) mine.add(a.address.toLowerCase());
  return mine.has(host);
}
// Every question to /api has to come from the page itself: same origin, with the page's own
// header, and as JSON when it carries something.
function fromPage(req) {
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== req.headers.host) return false; } catch { return false; } }
  if (req.headers['x-yearly-planner'] !== '1') return false;
  return req.method === 'GET' || String(req.headers['content-type'] || '').startsWith('application/json');
}

// ---- the saved plan ----
function writeFile(file, body, mode = 0o644) {   // whole or not at all: written beside the file, then put in its place
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, body, { mode });
  fs.renameSync(tmp, file);
}
function readPlan() { try { return JSON.parse(fs.readFileSync(PLAN, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
// Which state of the file a page has: a save is only taken from a page that has the newest one,
// so a change made somewhere else (another device, or the file edited by hand) is not written over.
const versionOf = () => { try { return crypto.createHash('sha1').update(fs.readFileSync(PLAN)).digest('hex').slice(0, 16); } catch { return ''; } };
// Before the first change of a day, the file as it was goes into backups/. The last 30 are kept.
function backup() {
  if (!fs.existsSync(PLAN)) return;
  const day = new Date().toISOString().slice(0, 10), to = path.join(BACKUPS, `plan-${day}.json`);
  if (fs.existsSync(to)) return;
  fs.mkdirSync(BACKUPS, { recursive: true });
  fs.copyFileSync(PLAN, to);
  const old = fs.readdirSync(BACKUPS).filter(f => /^plan-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(0, -30);
  for (const f of old) fs.unlinkSync(path.join(BACKUPS, f));
}

// ---- answering ----
function send(res, status, body, headers = {}) {
  const json = typeof body === 'object' && !Buffer.isBuffer(body);
  const data = json ? JSON.stringify(body) : body;
  res.writeHead(status, { ...HEADERS, 'Content-Type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  res.end(data);
}
function bodyOf(req, max = 4 * 1024 * 1024) {
  return new Promise((ok, no) => {
    let size = 0; const parts = [];
    req.on('data', c => { size += c.length; if (size > max) { parts.length = 0; no(Object.assign(new Error('too large'), { status: 413 })); } else if (size <= max) parts.push(c); });   // the rest is let through unread, so the answer can still be sent
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parts).toString('utf8') || 'null')); } catch { no(Object.assign(new Error('not JSON'), { status: 400 })); } });
    req.on('error', no);
  });
}

async function pin(req, res) {
  const who = side(req), now = Date.now();
  // turned away without a look: locked out, still waiting, or coming too fast
  if (who === 'remote' && auth.fails.remote.locked) return send(res, 423, { error: 'locked' });
  const wait = waitLeft(auth.fails[who], now);
  if (wait) return send(res, 429, { error: 'wait', wait }, { 'Retry-After': String(wait) });
  if (now - lastTry[who] < MIN_GAP_MS) return send(res, 429, { error: 'slow', wait: Math.ceil(MIN_GAP_MS / 1000) }, { 'Retry-After': String(Math.ceil(MIN_GAP_MS / 1000)) });
  const body = await bodyOf(req, 4096) || {};

  if (!auth.pin) {   // the first PIN: only from this computer
    if (!isLocal(req)) return send(res, 403, { error: 'unset' });
    if (!okPin(body.set)) return send(res, 400, { error: 'short', min: PIN_MIN });
    const salt = crypto.randomBytes(16).toString('hex');
    auth.pin = { salt, hash: (await hashPin(body.set, salt)).toString('hex') };
    auth.sessions = [];
    auth.fails = { local: fresh(), remote: fresh() };
    signIn(res);
    return send(res, 200, { ok: true });
  }

  // The try is counted before it is checked, and the count is on disk before the answer is
  // worked out: tries sent side by side, or a server stopped mid-way, gain nothing.
  lastTry[who] = now;
  auth.fails[who] = afterTry(auth.fails[who], now, who === 'remote');
  saveAuth();
  const right = typeof body.pin === 'string' && body.pin.length <= PIN_MAX && (await pinFits(body.pin));
  if (!right) {
    await sleep(WRONG_PAUSE_MS);
    const f = auth.fails[who], left = waitLeft(f, Date.now());
    if (who === 'remote' && f.locked) return send(res, 423, { error: 'locked' });
    return send(res, left ? 429 : 401, { error: left ? 'wait' : 'wrong', left: triesLeft(f), wait: left }, left ? { 'Retry-After': String(left) } : {});
  }
  auth.fails[who] = fresh();
  if (who === 'local') auth.fails.remote = fresh();   // the right PIN at this computer also reopens the network
  signIn(res);
  return send(res, 200, { ok: true });
}

async function api(req, res, url) {
  if (!fromPage(req)) return send(res, 403, { error: 'not from the page' });

  if (url === '/api/pin' && req.method === 'POST') return pin(req, res);

  if (url === '/api/signout' && req.method === 'POST') {
    const mine = sessionOf(req);
    if (mine) { auth.sessions = auth.sessions.filter(s => s !== mine); saveAuth(); }
    return send(res, 200, { ok: true }, { 'Set-Cookie': 'yp_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0' });
  }

  // From here on, nothing without the PIN: not reading, not saving.
  if (!signedIn(req)) return send(res, 401, { error: 'pin', app: 'yearly-planner', ...gate(req) });

  if (url === '/api/plan' && req.method === 'GET') {
    let plan = null, broken = false;
    try { plan = readPlan(); } catch { broken = true; }
    return send(res, 200, { app: 'yearly-planner', plan, broken, version: versionOf() });
  }
  if (url === '/api/plan' && req.method === 'PUT') {
    let plan;
    try { plan = planIn(await bodyOf(req)); } catch (e) { return send(res, e.status || 400, { error: 'does not fit', why: e.message }); }
    if (String(req.headers['x-version'] || '') !== versionOf()) return send(res, 409, { error: 'changed' });
    backup();
    writeFile(PLAN, JSON.stringify(plan, null, 2) + '\n', 0o600);
    return send(res, 200, { ok: true, version: versionOf() });
  }
  return send(res, 404, { error: 'no such thing' });
}

// The page is told that it is served from here by a mark in its head, so that it keeps the plan
// on the server instead of in the browser.
const MARK = '<meta name="yearly-planner-server" content="1">';
function file(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Only reading here.');
  if (url === '/favicon.ico') { res.writeHead(204, HEADERS); return res.end(); }
  const name = url === '/' ? 'index.html' : url.slice(1);
  const asset = /^assets\/[A-Za-z0-9_.-]+$/.test(name) && !name.includes('..');
  if (name !== 'index.html' && !asset) return send(res, 404, 'Not found.');
  fs.readFile(path.join(DIST, name), (err, data) => {
    if (err) return send(res, 404, 'Not found.');
    if (name === 'index.html') data = Buffer.from(data.toString('utf8').replace('<head>', `<head>\n    ${MARK}`));
    // built files carry a fingerprint in their name, so a browser may keep them; the page itself is always fetched anew
    const cache = asset ? { 'Cache-Control': 'private, max-age=31536000, immutable' } : {};
    res.writeHead(200, { ...HEADERS, ...cache, 'Content-Type': TYPES[path.extname(name).toLowerCase()] || 'application/octet-stream' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

if (!fs.existsSync(path.join(DIST, 'index.html'))) {
  console.error('The page has not been built yet. Run:  npm run build');
  process.exit(1);
}

const server = http.createServer((req, res) => {
  let url;
  try { url = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(res, 400, 'Bad address.'); }
  if (!hostOk(req)) return send(res, 421, 'This server does not answer to that name.');
  if (url.startsWith('/api/')) return api(req, res, url).catch(e => { if (!res.headersSent) send(res, e.status || 500, { error: e.status ? e.message : 'server' }, { Connection: 'close' }); if (!e.status) console.error(e); });
  file(req, res, url);
});
server.requestTimeout = 15000; server.headersTimeout = 10000;

server.listen(PORT, HOST, () => {
  const lan = Object.values(os.networkInterfaces()).flat().filter(a => a && a.family === 'IPv4' && !a.internal).map(a => a.address);
  console.log(`Yearly Planner is on  http://localhost:${PORT}`);
  if (HOST !== '127.0.0.1' && HOST !== 'localhost') for (const a of lan) console.log(`  on the home network:  http://${a}:${PORT}`);
  console.log(`The plan is kept in ${PLAN}`);
  console.log(auth.pin ? 'A PIN is set: nothing is shown or saved without it.' : 'No PIN is set yet: open the page on this computer to choose one.');
});
