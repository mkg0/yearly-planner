// Times each part of a frame. Usage: [BROWSER=firefox] node scripts/profile.mjs [goalCount]
import { launch, browserName } from './launch.mjs';

const count = Number(process.argv[2] ?? 200);
const browser = await launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 860 }, deviceScaleFactor: 2 });
await page.goto(`http://127.0.0.1:5174/?stress=${count}`);
await page.waitForFunction(() => window.__planner?.store.doc.goals.length > 0);
await page.waitForTimeout(500);

const result = await page.evaluate(async () => {
  const { cam, renderer } = window.__planner;
  const parts = ['drawCanvasDots', 'drawMainRow', 'drawBars', 'drawMarkerLines', 'drawDeps', 'drawGoals', 'drawOverlays', 'drawMarkerFlags', 'drawStrip'];
  const totals = {};
  for (const name of parts) {
    const orig = renderer[name].bind(renderer);
    totals[name] = 0;
    renderer[name] = (...args) => {
      const t = performance.now();
      const r = orig(...args);
      totals[name] += performance.now() - t;
      return r;
    };
  }
  const rows = [];
  for (const ppm of [130, 20, 5]) {
    for (const k of parts) totals[k] = 0;
    cam.stop();
    cam.ppm = ppm;
    cam.y = -60;
    let whole = 0;
    const N = 60;
    for (let i = 0; i < N; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      cam.panBy(-7, 0);
      const t = performance.now();
      renderer.draw();
      whole += performance.now() - t;
    }
    const row = { ppm, total: +(whole / N).toFixed(2) };
    let sum = 0;
    for (const k of parts) {
      row[k.replace('draw', '')] = +(totals[k] / N).toFixed(2);
      sum += totals[k] / N;
    }
    row.rest = +(whole / N - sum).toFixed(2);
    rows.push(row);
  }
  return rows;
});
console.log(browserName, count, 'goals');
console.table(result);
await browser.close();
