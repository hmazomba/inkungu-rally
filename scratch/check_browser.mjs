import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage();

const failedRequests = [];
const envRequests = [];
page.on('response', (res) => {
  const url = res.url();
  if (url.includes('/environments/') || url.includes('gravel_rally_tree_pack')) {
    envRequests.push({ url, status: res.status() });
    if (res.status() >= 400) failedRequests.push({ url, status: res.status() });
  }
});

const consoleLogs = [];
page.on('console', (msg) => {
  const text = msg.text();
  if (msg.type() === 'error' || text.includes('AssetWorldAssembler') || text.includes('RallyGraphicsVerification') || text.includes('EnvironmentAssetLibrary')) {
    consoleLogs.push(`[${msg.type()}] ${text}`);
  }
});

await page.goto('http://localhost:3000', { waitUntil: 'domcontentloaded', timeout: 30000 });
await page.waitForTimeout(8000);

console.log(JSON.stringify({
  envRequestCount: envRequests.length,
  failedRequests,
  consoleLogs: consoleLogs.slice(0, 20),
}, null, 2));

await browser.close();
