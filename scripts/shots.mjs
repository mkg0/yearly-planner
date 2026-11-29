// Drives the app in a real browser and saves screenshots for review.
// Usage: [BROWSER=firefox] node scripts/shots.mjs <outDir>
import { launch, browserName } from './launch.mjs';
import { mkdirSync } from 'node:fs';

const out = process.argv[2] ?? 'shots';
mkdirSync(out, { recursive: true });
const URL = 'http://127.0.0.1:5174/';

const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

await page.goto(URL);
await page.waitForFunction(() => window.__planner);
await page.waitForTimeout(400);
const shot = async (name) => {
  await page.waitForTimeout(250);
  await page.screenshot({ path: `${out}/${name}.png` });
};

await shot('01-empty');

// load the example and fit it
await page.evaluate(async () => {
  const { exampleDoc } = await import('/src/model/example.ts');
  const p = window.__planner;
  p.store.update((d) => Object.assign(d, exampleDoc()));
  p.controller.zoomToFit();
});
await page.waitForTimeout(1100);
await shot('02-example-fit');

// zoom levels
const setView = (ppm, month, y = -170) =>
  page.evaluate(([ppm, month, y]) => {
    const { cam, frame } = window.__planner;
    cam.stop();
    cam.ppm = ppm;
    cam.x = month - cam.width / 2 / ppm;
    cam.y = y;
    frame();
  }, [ppm, month, y]);

await setView(150, 2027 * 12 + 4);
await shot('03-months');
await setView(60, 2027 * 12 + 10);
await shot('04-months-small');
await setView(20, 2028 * 12 + 6);
await shot('05-quarters');
await setView(5, 2032 * 12);
await shot('06-years');

console.log(JSON.stringify({ errors }, null, 2));
await browser.close();
