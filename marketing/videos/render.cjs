// Usage: node render.cjs <video.html> <out.mp4> [fps] [--still t1,t2,...]
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { chromium } = require(path.resolve(__dirname, '../../node_modules/@playwright/test'));

const [html, out, fpsArg, stillFlag, stillList] = process.argv.slice(2);
const fps = parseInt(fpsArg || '30', 10);

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(path.resolve(html)).href + '?capture');
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((i) => (i.complete ? 0 : new Promise((r) => { i.onload = i.onerror = r; }))));
  });
  const stage = await page.$('.stage');

  if (stillFlag === '--still') {
    for (const t of stillList.split(',').map(Number)) {
      await page.evaluate((t) => window.render(t), t);
      await stage.screenshot({ path: `${out}-${String(t).replace('.', '_')}.png` });
    }
    await browser.close();
    return;
  }

  const duration = await page.evaluate(() => window.DURATION || 60);
  const frames = Math.round(duration * fps);
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', String(fps), '-i', '-',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'medium', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  const started = Date.now();
  for (let f = 0; f < frames; f++) {
    await page.evaluate((t) => window.render(t), f / fps);
    const buf = await stage.screenshot({ type: 'jpeg', quality: 94 });
    if (!ff.stdin.write(buf)) await new Promise((r) => ff.stdin.once('drain', r));
    if (f % 300 === 0) console.log(`${path.basename(out)}: frame ${f}/${frames} (${((Date.now() - started) / 1000).toFixed(0)}s)`);
  }
  ff.stdin.end();
  await new Promise((r) => ff.on('close', r));
  await browser.close();
  console.log(`${out} done in ${((Date.now() - started) / 1000).toFixed(0)}s`);
})();
