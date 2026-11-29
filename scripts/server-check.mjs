// Starts the real server on a spare port with an empty data folder, and checks what it does:
// nothing readable without the PIN, wrong PINs punished, saves kept. Then drives the page in a
// browser through the lock screen.
// Usage: npm run build && [BROWSER=firefox] node scripts/server-check.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, statSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { launch, browserName } from './launch.mjs';

const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const PAGE = { 'X-Yearly-Planner': '1' };
const JSONH = { ...PAGE, 'Content-Type': 'application/json' };
const results = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer(dir) {
  const child = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YP_DIR: dir }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  return { child, log: () => out, stop: () => new Promise((r) => { child.once('exit', r); child.kill(); }) };
}
async function waitUp() {
  for (let i = 0; i < 60; i++) { try { await fetch(BASE + '/'); return; } catch { await sleep(100); } }
  throw new Error('server did not start');
}
const cookieOf = (r) => (r.headers.get('set-cookie') || '').split(';')[0];
const pinTry = (pin, cookie) => fetch(BASE + '/api/pin', { method: 'POST', headers: { ...JSONH, ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({ pin }) });
/** A request under a host name the server does not own, as a hostile web page elsewhere would make. */
const withHost = (host) => new Promise((resolve) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/plan', headers: { ...PAGE, Host: host } }, (res) => { res.resume(); resolve(res.statusCode); });
  req.end();
});

// ───────────── part 1: the server by itself ─────────────
const dir1 = mkdtempSync(path.join(tmpdir(), 'yp-check-'));
let srv = startServer(dir1);
await waitUp();

let r = await fetch(BASE + '/api/plan', { headers: PAGE });
let j = await r.json();
results.readNeedsPin = r.status === 401 && !('plan' in j) && j.pin === false && j.local === true;
results.needsPageHeader = (await fetch(BASE + '/api/plan')).status === 403;
results.refusesForeignHost = (await withHost('evil.example.com')) === 421;
results.pageShellIsOpen = (await fetch(BASE + '/')).status === 200 && (await (await fetch(BASE + '/')).text()).includes('yearly-planner-server');
results.noOtherFiles = (await fetch(BASE + '/server.js')).status === 404 && (await fetch(BASE + '/data/plan.json')).status === 404 && (await fetch(BASE + '/assets/../server.js')).status === 404;

r = await fetch(BASE + '/api/pin', { method: 'POST', headers: JSONH, body: JSON.stringify({ set: '123' }) });
results.shortPinRefused = r.status === 400;
await sleep(2100);
r = await fetch(BASE + '/api/pin', { method: 'POST', headers: JSONH, body: JSON.stringify({ set: '246813' }) });
const cookie = cookieOf(r);
results.pinSet = r.status === 200 && cookie.startsWith('yp_session=') && /HttpOnly/i.test(r.headers.get('set-cookie')) && /SameSite=Strict/i.test(r.headers.get('set-cookie'));

r = await fetch(BASE + '/api/plan', { headers: { ...PAGE, Cookie: cookie } });
j = await r.json();
results.signedInReads = r.status === 200 && j.plan === null && j.version === '';

const plan = { version: 1, goals: [{ id: 'g1', title: 'Learn radars', notes: '', start: 24324, end: 24324, snap: 1, y: 0, parent: null, tag: null, done: false }], bigGoals: [], deps: [], markers: [], tags: [], items: [] };
r = await fetch(BASE + '/api/plan', { method: 'PUT', headers: { ...JSONH, Cookie: cookie, 'X-Version': '' }, body: JSON.stringify(plan) });
j = await r.json();
const v1 = j.version;
results.saves = r.status === 200 && !!v1 && JSON.parse(readFileSync(path.join(dir1, 'plan.json'), 'utf8')).goals[0].title === 'Learn radars';
r = await fetch(BASE + '/api/plan', { method: 'PUT', headers: { ...JSONH, Cookie: cookie, 'X-Version': 'stale' }, body: JSON.stringify(plan) });
results.staleSaveRefused = r.status === 409;
r = await fetch(BASE + '/api/plan', { method: 'PUT', headers: { ...JSONH, 'X-Version': v1 }, body: JSON.stringify(plan) });
results.saveNeedsPin = r.status === 401;
r = await fetch(BASE + '/api/plan', { method: 'PUT', headers: { ...JSONH, Cookie: cookie, 'X-Version': v1 }, body: JSON.stringify({ hello: 'world' }) });
results.junkRefused = r.status === 400;
r = await fetch(BASE + '/api/plan', { headers: { ...PAGE, Cookie: 'yp_session=made-up-token' } });
results.madeUpSessionRefused = r.status === 401;

const authFile = readFileSync(path.join(dir1, '.auth.json'), 'utf8');
results.pinNotStored = !authFile.includes('246813') && (statSync(path.join(dir1, '.auth.json')).mode & 0o777) === 0o600 && (statSync(path.join(dir1, 'plan.json')).mode & 0o777) === 0o600;

// wrong PINs: two are simply wrong, the third starts a five-minute wait, and after that even the right PIN is not looked at
await sleep(2100);
const a1 = await pinTry('000000'); const j1 = await a1.json();
const tooFast = await pinTry('000001');
await sleep(2100);
const a2 = await pinTry('000002'); const j2 = await a2.json();
await sleep(2100);
const a3 = await pinTry('000003'); const j3 = await a3.json();
const a4 = await pinTry('246813'); const j4 = await a4.json();
results.wrongTries = { first: [a1.status, j1.left], tooFast: tooFast.status, second: [a2.status, j2.left], third: [a3.status, j3.wait], rightPinDuringWait: [a4.status, j4.wait] };
results.bruteForcePunished = a1.status === 401 && j1.left === 2 && tooFast.status === 429 && a2.status === 401 && j2.left === 1 && a3.status === 429 && j3.wait > 290 && j3.wait <= 300 && a4.status === 429 && j4.wait > 280;

// the wait survives a restart, and a signed-in device is not thrown out by someone else's guessing
await srv.stop();
srv = startServer(dir1);
await waitUp();
const afterRestart = await pinTry('246813');
results.waitSurvivesRestart = afterRestart.status === 429;
r = await fetch(BASE + '/api/plan', { headers: { ...PAGE, Cookie: cookie } });
results.sessionSurvives = r.status === 200 && (await r.json()).plan.goals.length === 1;
r = await fetch(BASE + '/api/signout', { method: 'POST', headers: { ...JSONH, Cookie: cookie }, body: '{}' });
r = await fetch(BASE + '/api/plan', { headers: { ...PAGE, Cookie: cookie } });
results.signOutLocks = r.status === 401;
await srv.stop();
rmSync(dir1, { recursive: true, force: true });

// ───────────── part 2: the page, through the lock screen ─────────────
const dir2 = mkdtempSync(path.join(tmpdir(), 'yp-check-'));
srv = startServer(dir2);
await waitUp();
const browser = await launch();
const errors = [];
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(BASE + '/');
await page.waitForSelector('.lock-card');
results.lockScreenFirst = (await page.textContent('.lock-card h1')) === 'Choose a PIN' && (await page.evaluate(() => window.__planner.store.doc.goals.length)) === 0;
await page.screenshot({ path: process.argv[2] ? `${process.argv[2]}/lock-choose.png` : path.join(dir2, 'lock.png') });
await page.fill('.lock-card input[aria-label="PIN"]', '135790');
await page.fill('.lock-card input[aria-label="PIN again"]', '135791');
await page.click('.lock-card button');
results.mismatchCaught = (await page.textContent('.lock-card .error')).includes('not the same');
await page.fill('.lock-card input[aria-label="PIN again"]', '135790');
await page.click('.lock-card button');
await page.waitForSelector('.lock-card', { state: 'detached' });
results.unlocked = true;

// add a goal; it lands in the server's file, not in the browser
const y = await page.evaluate(() => window.__planner.cam.wy(60));
await page.mouse.click(640, y);
await page.keyboard.type('Kept on the server');
await page.keyboard.press('Enter');
await sleep(1200);
const onDisk = existsSync(path.join(dir2, 'plan.json')) ? JSON.parse(readFileSync(path.join(dir2, 'plan.json'), 'utf8')) : null;
const inBrowser = await page.evaluate(() => new Promise((resolve) => {
  const req = indexedDB.open('yearly-planner');
  req.onsuccess = () => { const db = req.result; if (!db.objectStoreNames.contains('kv')) return resolve(null); const g = db.transaction('kv').objectStore('kv').get('doc'); g.onsuccess = () => resolve(g.result ?? null); g.onerror = () => resolve(null); };
  req.onupgradeneeded = () => {}; req.onerror = () => resolve(null);
}));
results.savedToServer = onDisk?.goals?.[0]?.title === 'Kept on the server' && inBrowser === null;

// the same device comes back without being asked; another device gets the lock and sees nothing
await page.reload();
await page.waitForFunction(() => window.__planner?.store.doc.goals.length === 1);
results.sameDeviceStaysIn = !(await page.$('.lock-card'));
const other = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
await other.goto(BASE + '/');
await other.waitForSelector('.lock-card');
results.otherDeviceLocked = (await other.textContent('.lock-card h1')) === 'Enter your PIN' && (await other.evaluate(() => window.__planner.store.doc.goals.length)) === 0;
await other.fill('.lock-card input[aria-label="PIN"]', '111111');
await other.click('.lock-card button');
await other.waitForFunction(() => document.querySelector('.lock-card .error')?.textContent.includes('Wrong PIN'));
results.wrongPinMessage = await other.textContent('.lock-card .error');
if (process.argv[2]) await other.screenshot({ path: `${process.argv[2]}/lock-wrong.png` });
// keys do nothing behind the lock (B would otherwise add a big goal)
await other.keyboard.press('Escape');
await other.mouse.click(20, 20);
await other.keyboard.press('b');
results.keysBlockedBehindLock = (await other.evaluate(() => window.__planner.store.doc.bigGoals.length)) === 0;
await sleep(2100);
await other.fill('.lock-card input[aria-label="PIN"]', '135790');
await other.click('.lock-card button');
await other.waitForFunction(() => window.__planner.store.doc.goals.length === 1);
results.otherDeviceOpensWithPin = !(await other.$('.lock-card'));

// two devices: the second one to save an old version is told, and gets the newest
await page.evaluate(() => { const p = window.__planner; p.store.update((d) => { d.goals[0].title = 'Changed on device one'; }); });
await sleep(1200);
await other.evaluate(() => { const p = window.__planner; p.store.update((d) => { d.goals[0].title = 'Changed on device two'; }); });
await other.waitForFunction(() => window.__planner.store.doc.goals[0].title === 'Changed on device one', null, { timeout: 5000 });
results.conflictKeepsNewest = JSON.parse(readFileSync(path.join(dir2, 'plan.json'), 'utf8')).goals[0].title === 'Changed on device one';

// locking this device from the command list
await page.keyboard.press('Meta+k');
await page.keyboard.type('lock this');
await page.keyboard.press('Enter');
await page.waitForSelector('.lock-card');
results.lockCommand = (await page.textContent('.lock-card h1')) === 'Enter your PIN';

await srv.stop();
rmSync(dir2, { recursive: true, force: true });

// ───────────── part 3: a plan already in the browser moves to a new server ─────────────
const dir3 = mkdtempSync(path.join(tmpdir(), 'yp-check-'));
srv = startServer(dir3);
await waitUp();
const mover = await (await browser.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
mover.on('pageerror', (e) => errors.push(String(e)));
await mover.goto(BASE + '/');
await mover.waitForSelector('.lock-card');
// what the planner left in this browser before it had a server
await mover.evaluate(() => new Promise((resolve, reject) => {
  const old = { version: 1, goals: [{ id: 'old1', title: 'From before the server', notes: 'kept', start: 24330, end: 24332, snap: 1, y: 40, parent: null, tag: null, done: true }], bigGoals: [], deps: [], markers: [{ id: 'm1', month: 24331, title: 'A marker' }], tags: [], items: [{ id: 'i1', kind: 'note', month: 24330.5, y: -200, text: 'A note', color: 2, size: 150 }] };
  const req = indexedDB.open('yearly-planner', 1);
  req.onupgradeneeded = () => req.result.createObjectStore('kv');
  req.onsuccess = () => { const tx = req.result.transaction('kv', 'readwrite'); tx.objectStore('kv').put(old, 'doc'); tx.oncomplete = () => { req.result.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  req.onerror = () => reject(req.error);
}));
await mover.fill('.lock-card input[aria-label="PIN"]', '975310');
await mover.fill('.lock-card input[aria-label="PIN again"]', '975310');
await mover.click('.lock-card button');
await mover.waitForFunction(() => window.__planner.store.doc.goals.length === 1, null, { timeout: 8000 });
await sleep(600);
const movedFile = existsSync(path.join(dir3, 'plan.json')) ? JSON.parse(readFileSync(path.join(dir3, 'plan.json'), 'utf8')) : null;
const leftBehind = await mover.evaluate(() => new Promise((resolve) => {
  const req = indexedDB.open('yearly-planner');
  req.onsuccess = () => { const g = req.result.transaction('kv').objectStore('kv').get('doc'); g.onsuccess = () => resolve(g.result ?? null); g.onerror = () => resolve('error'); };
  req.onerror = () => resolve('error');
}));
results.browserPlanMovesToServer = movedFile?.goals?.[0]?.title === 'From before the server' && movedFile.goals[0].done === true && movedFile.markers.length === 1 && movedFile.items[0].text === 'A note' && leftBehind === null;
await mover.reload();
await mover.waitForFunction(() => window.__planner?.store.doc.goals.length === 1);
results.movedPlanComesBack = (await mover.evaluate(() => window.__planner.store.doc.goals[0].title)) === 'From before the server';

await browser.close();
await srv.stop();
rmSync(dir3, { recursive: true, force: true });

const failed = Object.entries(results).filter(([, v]) => v === false).map(([k]) => k);
console.log(JSON.stringify({ browser: browserName, checks: Object.keys(results).length, failed, wrongTries: results.wrongTries, wrongPinMessage: results.wrongPinMessage, errors }, null, 2));
process.exit(failed.length || errors.length ? 1 : 0);
