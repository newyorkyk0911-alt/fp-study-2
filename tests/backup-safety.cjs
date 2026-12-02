const { chromium, webkit, devices } = require('playwright');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { readFileSync } = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const previousRelease = execFileSync('git', ['show', '7ec8fc8:index.html'], { cwd: root });
const currentRelease = readFileSync(path.join(root, 'index.html'));
let release = previousRelease;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(release);
});

async function upload(page, payload) {
  await page.locator('#backupFile').setInputFiles({
    name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(payload)),
  });
  await page.waitForFunction(() => !document.querySelector('#restore').disabled);
}

async function download(page, locator) {
  const pending = page.waitForEvent('download');
  await page.locator(locator).click();
  const file = await pending;
  return { name: file.suggestedFilename(), payload: JSON.parse(readFileSync(await file.path(), 'utf8')) };
}

(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/fp-study-2/`;
  try {
    for (const [name, engine] of Object.entries({ chromium, webkit }).filter(([name]) => !process.env.TEST_BROWSER || process.env.TEST_BROWSER === name)) {
      const browser = await engine.launch(name === 'chromium' && process.env.CHROMIUM_PATH
        ? { executablePath: process.env.CHROMIUM_PATH } : {});
      try {
        release = previousRelease;
        const context = await browser.newContext({ ...devices['iPhone 13'], defaultBrowserType: undefined });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(url);
        await page.getByRole('button', { name: '10問演習を始める' }).click();
        for (let i = 0; i < 10; i++) {
          await page.locator('.choice').first().click();
          await page.locator('#submit').click();
          await page.locator('#next').click();
        }
        await page.locator('#navStats').click();
        const legacy = await download(page, 'button[onclick="exportData()"]');
        assert.equal(legacy.payload.answers.length, 10);
        assert.equal(legacy.payload.sessions.length, 1);
        const legacyData = await page.evaluate(() => localStorage.getItem('fp-study-2-v1'));

        release = currentRelease;
        await page.reload();
        assert.equal(await page.locator('#total').textContent(), '10');
        assert.equal(await page.evaluate(() => localStorage.getItem(KEY)), legacyData);
        assert.deepEqual(await page.evaluate(() => data.answers), legacy.payload.answers);
        assert.deepEqual(await page.evaluate(() => data.sessions), legacy.payload.sessions);
        await page.locator('#navStats').click();

        const blank = { app: 'fp-study-2', version: 3, data: { answers: [], sessions: [], wrong: [], cycleSeen: [] } };
        await upload(page, blank);
        assert.match(await page.locator('#backupPreview').textContent(), /このファイル：解答 0件.*現在の表示：解答 10件/);
        page.once('dialog', dialog => dialog.dismiss());
        await page.locator('#restore').click();
        assert.equal(await page.evaluate(() => localStorage.getItem(KEY)), legacyData);
        assert.equal(await page.evaluate(() => localStorage.getItem(PREVIOUS_KEY)), null);

        await page.evaluate(() => {
          const setItem = Storage.prototype.setItem;
          Storage.prototype.setItem = function (key, value) {
            if (key === PREVIOUS_KEY) throw new DOMException('test quota', 'QuotaExceededError');
            return setItem.call(this, key, value);
          };
          window.resetSetItem = () => { Storage.prototype.setItem = setItem; };
        });
        page.once('dialog', dialog => dialog.accept());
        await page.locator('#restore').click();
        assert.match(await page.locator('#backupPreview').textContent(), /控えを保存できなかったため、復元を中止/);
        assert.equal(await page.evaluate(() => localStorage.getItem(KEY)), legacyData);
        await page.evaluate(() => window.resetSetItem());

        page.once('dialog', dialog => dialog.accept());
        await page.locator('#restore').click();
        assert.match(await page.locator('#backupPreview').textContent(), /控えをこの端末に保存/);
        assert.equal(await page.evaluate(() => data.answers.length), 0);
        await page.reload();
        await page.locator('#navStats').click();
        assert.match(await page.locator('#previousBackupStatus').textContent(), /解答 10件・演習 1件/);
        const saved = await download(page, '#downloadPrevious');
        assert.equal(saved.name, 'fp-study-2-before-restore.json');
        assert.deepEqual(saved.payload.data.answers, legacy.payload.answers);
        assert.deepEqual(saved.payload.data.sessions, legacy.payload.sessions);
        await upload(page, saved.payload);
        page.once('dialog', dialog => dialog.accept());
        await page.locator('#restore').click();
        await page.reload();
        assert.equal(await page.locator('#total').textContent(), '10');
        assert.deepEqual(await page.evaluate(() => data.answers), legacy.payload.answers);
        assert.deepEqual(await page.evaluate(() => data.sessions), legacy.payload.sessions);
        assert.deepEqual(errors, []);
        console.log(name + ': PASS (actual v0.2 upgrade, cancel, quota protection, snapshot export/restore, reload)');
        await context.close();
      } finally {
        await browser.close();
      }
    }
  } finally {
    server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
