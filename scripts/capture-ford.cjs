// Local, isolated Playwright evidence capture. Never connects to the owner's port 3000.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const fs = require('node:fs');
(async () => {
  const out = process.argv[2];
  if (!out) throw new Error('Pass evidence output directory');
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto('http://localhost:3014/?fordAudit', { waitUntil: 'domcontentloaded', timeout: 180000 });
  await page.waitForFunction(() => !!window.__fordAudit, { timeout: 120000 });
  await page.waitForTimeout(20000);
  const results = [];
  for (const [name, distance, speed] of [['approach',158,6],['entry',169,6],['center',178,24],['exit',198,24],['stationary',178,0],['reverse',178,-6],['dust',70,24]]) {
    const result = await page.evaluate(([d,s]) => window.__fordAudit.capture(d,s), [distance,speed]);
    results.push({name,...result});
    await page.locator('canvas').first().screenshot({ path: `${out}/${name}.png` });
  }
  fs.writeFileSync(`${out}/runtime.json`, JSON.stringify({results,errors},null,2));
  await browser.close();
})().catch(e => { console.error(e); process.exitCode = 1; });
