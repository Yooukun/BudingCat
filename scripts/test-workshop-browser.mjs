import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';

const playwright = process.env.BUDINGCAT_PLAYWRIGHT;
const reviewDir = process.env.BUDINGCAT_REVIEW_DIR;
const fixture = process.env.BUDINGCAT_WORKSHOP_FIXTURE;
const browserPath = process.env.BUDINGCAT_CHROMIUM;

test('workshop tail drag keeps the canvas still, updates the live rig, and survives export and reimport', {
  skip: playwright ? false : 'Set BUDINGCAT_PLAYWRIGHT to a Playwright installation to run the Chromium test',
  timeout: 240_000,
}, async (t) => {
  const { chromium } = createRequire(import.meta.url)(playwright);
  const vite = await createServer({ server: { host: '127.0.0.1', port: 0, ws: false } });
  t.after(() => vite.close());
  await vite.listen();
  const url = vite.resolvedUrls.local[0];
  const browser = await chromium.launch({
    executablePath: browserPath,
    args: ['--use-angle=swiftshader', '--enable-webgl', '--enable-unsafe-swiftshader'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1220, height: 780 }, deviceScaleFactor: 2 });
  page.setDefaultTimeout(25_000);
  await page.addInitScript(() => {
    const prototype = CanvasRenderingContext2D.prototype;
    const { fillText, clearRect, arc } = prototype;
    window.tailControls = {};
    let circle;
    prototype.clearRect = function (...args) {
      if (this.canvas.id === 'edit-canvas') { window.tailControls = {}; window.limbControl = undefined; }
      return clearRect.apply(this, args);
    };
    prototype.arc = function (x, y, ...args) {
      if (this.canvas.id === 'edit-canvas') {
        circle = new DOMPoint(x, y).matrixTransform(this.getTransform());
        if (this.fillStyle === '#b75e2e' && !window.limbControl) {
          const box = this.canvas.getBoundingClientRect();
          window.limbControl = { x: box.x + box.width * circle.x / this.canvas.width,
            y: box.y + box.height * circle.y / this.canvas.height };
        }
      }
      return arc.call(this, x, y, ...args);
    };
    prototype.fillText = function (label, ...args) {
      if (this.canvas.id === 'edit-canvas' && ['尾尖', '尾中', '尾根', '上弯', '下弯'].includes(label)) {
        const box = this.canvas.getBoundingClientRect();
        window.tailControls[label] = { x: box.x + box.width * circle.x / this.canvas.width,
          y: box.y + box.height * circle.y / this.canvas.height };
      }
      return fillText.call(this, label, ...args);
    };
  });
  await page.goto(url + 'workshop.html');
  await page.evaluate(async () => {
    const { WorkshopPreview } = await import('/src/workshop/preview.ts');
    const adjust = WorkshopPreview.prototype.adjustTail;
    window.rigChanges = 0;
    WorkshopPreview.prototype.adjustTail = function (id, tail) {
      const result = adjust.call(this, id, tail);
      if (this.engine.buding?.id === id) window.rigChanges++;
      return result;
    };
  });
  const source = fixture ?? {
    name: 'calico.png', mimeType: 'image/png',
    buffer: Buffer.from(await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 420; canvas.height = 440;
      const ctx = canvas.getContext('2d');
      const oval = (x, y, rx, ry, color) => {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2); ctx.fill();
      };
      oval(210, 225, 95, 125, '#b78a70');
      oval(322, 268, 23, 74, '#a86e53');
      oval(344, 207, 45, 15, '#f6e6ce');
      return canvas.toDataURL().split(',')[1];
    }), 'base64'),
  };
  const enterTailEditor = async () => {
    await page.locator('[data-step="2"]').click();
    await page.locator('#part').selectOption('tail');
    await page.waitForFunction(() => Boolean(window.tailControls['尾尖']));
  };
  const archiveReady = () => page.waitForFunction(() => !document.querySelector('#export-skin').disabled);
  await page.locator('#source-file').setInputFiles(source);
  await archiveReady();
  await enterTailEditor();
  await page.locator('#auto-split').click();
  await archiveReady();
  await page.locator('[data-demo="tail"], [data-pose="tail"]').or(page.getByRole('button', { name: /^尾巴拍键$/ })).first().click();
  const coordinates = name => page.evaluate(label => window.tailControls[label], name);
  const bounds = () => page.locator('#edit-canvas').evaluate(canvas => {
    const { x, y, width, height } = canvas.getBoundingClientRect();
    return { x, y, width, height };
  });
  const initial = await bounds();
  const measure = async () => assert.deepEqual(await bounds(), initial, 'canvas rect changes by 0px');
  const capture = name => reviewDir && page.screenshot({ path: join(reviewDir, name + '.png') });
  await page.mouse.move(1120, 700);
  await capture('three-before');

  const drag = async (name, dx, dy) => {
    const point = await coordinates(name);
    const count = await page.evaluate(() => window.rigChanges);
    await page.mouse.move(point.x, point.y);
    await page.waitForFunction(label => document.querySelector('#tool-tip').textContent.startsWith(label + '：'), name);
    await measure();
    await page.mouse.down();
    await measure();
    for (let i = 1; i <= 4; i++) {
      await page.mouse.move(point.x + dx * i / 4, point.y + dy * i / 4);
      await measure();
    }
    await page.waitForFunction(previous => window.rigChanges > previous, count);
    const midDrag = await coordinates(name);
    assert.ok(Math.hypot(midDrag.x - point.x, midDrag.y - point.y) > 10);
    await page.mouse.up();
    await archiveReady();
    await measure();
    assert.deepEqual(await coordinates(name), midDrag);
    return midDrag;
  };
  const shoulder = await page.evaluate(() => window.limbControl);
  await page.mouse.move(shoulder.x, shoulder.y);
  await page.waitForFunction(() => document.querySelector('#tool-tip').textContent.includes('左肩'));
  await measure();
  await page.mouse.down();
  await page.mouse.move(shoulder.x + 5, shoulder.y - 3);
  await measure();
  await page.mouse.up();
  await archiveReady();
  await measure();
  await page.getByRole('button', { name: /^撤销/ }).click();
  await archiveReady();

  await drag('尾尖', -26, -18);
  await drag('尾中', 25, 0);
  await drag('尾根', -14, 11);
  await page.mouse.move(1120, 700);
  await capture('three-after');
  await page.locator('#precise-tail').check();
  await page.waitForFunction(() => Object.keys(window.tailControls).length === 5);
  const fixed = await coordinates('尾根');
  const bend = await drag('上弯', 16, -3);
  assert.deepEqual(await coordinates('尾根'), fixed);
  await page.mouse.move(1120, 700);
  await capture('five-after');

  await page.locator('[data-step="4"]').click();
  const result = page.waitForEvent('download');
  await page.locator('#export-skin').click();
  const download = await result;
  const zip = await readFile(await download.path());
  if (reviewDir) await download.saveAs(join(reviewDir, 'edited.budingcat'));
  await page.locator('#source-file').setInputFiles({ name: 'edited.budingcat', mimeType: 'application/zip', buffer: zip });
  await archiveReady();
  await enterTailEditor();
  assert.deepEqual(await coordinates('上弯'), bend, 'a reopened skin keeps the exported curve');
  await drag('下弯', -14, 3);
});
