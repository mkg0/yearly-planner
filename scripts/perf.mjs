// Measures how long frames take with a very large plan.
// Usage: node scripts/perf.mjs [goalCount]
import { launch, browserName } from './launch.mjs';

const count = Number(process.argv[2] ?? 2000);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
await page.goto(`http://127.0.0.1:5174/?stress=${count}`);
await page.waitForFunction(() => window.__planner?.store.doc.goals.length > 0);
await page.waitForTimeout(500);

const run = (label, ppm, script) => page.evaluate(async ([label, ppm, script]) => {
  const { cam, renderer, store } = window.__planner;
  cam.stop();
  cam.ppm = ppm;
  cam.y = -60;
  const draws = [];
  const gaps = [];
  let last = performance.now();
  for (let i = 0; i < 180; i++) {
    await new Promise((r) => requestAnimationFrame(r));
    if (script === 'pan') cam.panBy(-9, i % 60 < 30 ? -3 : 3);
    else cam.zoomAt(700, 400, i % 120 < 60 ? 0.975 : 1 / 0.975);
    renderer.draw();
    draws.push(renderer.lastFrameMs);
    const now = performance.now();
    gaps.push(now - last);
    last = now;
  }
  const sorted = (a) => [...a].sort((x, y) => x - y);
  const pct = (a, p) => sorted(a)[Math.floor(a.length * p)];
  const avg = (a) => a.reduce((s, v) => s + v, 0) / a.length;
  return {
    label,
    goals: store.doc.goals.length,
    deps: store.doc.deps.length,
    drawMsAvg: +avg(draws).toFixed(2),
    drawMsP95: +pct(draws, 0.95).toFixed(2),
    drawMsMax: +Math.max(...draws).toFixed(2),
    frameGapP95: +pct(gaps.slice(5), 0.95).toFixed(1),
  };
}, [label, ppm, script]);

const out = [];
out.push(await run('pan, months view', 130, 'pan'));
out.push(await run('zoom, months view', 130, 'zoom'));
out.push(await run('pan, quarters view', 20, 'pan'));
out.push(await run('zoom, years view (everything visible)', 5, 'zoom'));
console.log(browserName);
console.table(out);
await browser.close();
