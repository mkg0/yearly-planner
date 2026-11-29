// Picks the browser for the check scripts: BROWSER=firefox or chrome (default).
import { chromium, firefox } from 'playwright-core';

export const browserName = process.env.BROWSER === 'firefox' ? 'firefox' : 'chrome';

export function launch() {
  return browserName === 'firefox'
    ? firefox.launch({ headless: true })
    : chromium.launch({ channel: 'chrome', headless: true });
}
