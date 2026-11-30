// Phone-size check of the battle view: start zoom, pinch in/out, one-finger pan, tap snapping off the
// road, and tap-to-build through the petal menu (real touch events via CDP). Screenshots go to <outdir>.
// Usage (dev server running on :5173): node tools/phone-check.cjs <outdir> [width height deviceScaleFactor]
// Exit code 1 on failure. Uses the Playwright that is preinstalled in Claude Code cloud sessions.
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [,, out, vw = 844, vh = 390, dsf = 3] = process.argv;
  fs.mkdirSync(out, { recursive: true });
  const b = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-webgl', '--ignore-gpu-blocklist'] });
  const ctx = await b.newContext({ viewport: { width: +vw, height: +vh }, deviceScaleFactor: +dsf, hasTouch: true, isMobile: true });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push('PAGEERROR: ' + e.message + '\n' + e.stack));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await p.goto('http://localhost:5173/?level=0&debug');
  await p.waitForTimeout(5000);
  const cdp = await ctx.newCDPSession(p);
  let c;
  const state = () => p.evaluate(() => { const s = window.__scene, v = s.view.view; return { z: +s.view.z.toFixed(3), view: [v.x, v.y, v.width, v.height].map(n => Math.round(n)), cssScale: +s.view.cssScale.toFixed(3), menu: !!s.menu, menuAt: s.menuAt, towers: s.towers.length, info: s.info.visible ? s.infoTitle.text : null }; });
  // world -> CSS px on the page
  const css = (wx, wy) => p.evaluate(([wx, wy]) => { const s = window.__scene; const r = s.game.canvas.getBoundingClientRect(); const u = s.view.toScreen(wx, wy); return { x: r.left + u.x * r.width / 1280, y: r.top + u.y * r.height / 720 }; }, [wx, wy]);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((q, i) => ({ x: q.x, y: q.y, id: i })) });
  const log = (k, v) => console.log(k.padEnd(14), JSON.stringify(v));

  const first = await state();
  log('initial', first);
  if (first.cssScale < 0.75 && !(first.z > 1)) errs.push('a phone-size screen should start zoomed in');
  await p.screenshot({ path: `${out}/1-initial.png` });

  // pinch in (fingers apart -> zoom in) around the centre
  const cx = +vw / 2, cy = +vh / 2;
  await touch('touchStart', [{ x: cx - 40, y: cy }, { x: cx + 40, y: cy }]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [{ x: cx - 40 - i * 8, y: cy }, { x: cx + 40 + i * 8, y: cy }]); await p.waitForTimeout(16); }
  await touch('touchEnd', []);
  await p.waitForTimeout(200);
  log('pinch-in', await state());
  // pinch out back to the whole map
  await touch('touchStart', [{ x: cx - 200, y: cy }, { x: cx + 200, y: cy }]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [{ x: cx - 200 + i * 18, y: cy }, { x: cx + 200 - i * 18, y: cy }]); await p.waitForTimeout(16); }
  await touch('touchEnd', []);
  await p.waitForTimeout(300);
  log('pinch-out', await state());
  await p.screenshot({ path: `${out}/2-whole.png` });
  // zoom back in, then pan with one finger
  await touch('touchStart', [{ x: cx - 60, y: cy }, { x: cx + 60, y: cy }]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [{ x: cx - 60 - i * 10, y: cy }, { x: cx + 60 + i * 10, y: cy }]); await p.waitForTimeout(16); }
  await touch('touchEnd', []);
  log('zoom-in', await state());
  await touch('touchStart', [{ x: cx, y: cy }]);
  for (let i = 1; i <= 10; i++) { await touch('touchMove', [{ x: cx + i * 15, y: cy + i * 3 }]); await p.waitForTimeout(16); }
  await touch('touchEnd', []);
  await p.waitForTimeout(200);
  const afterPan = await state();
  log('pan', afterPan);
  if (afterPan.menu || afterPan.info) errs.push('pan opened a menu or info');

  // re-centre on the Moonwell and tap a free spot
  await p.evaluate(() => { const s = window.__scene; s.view.centerOn(s.endPt.x, s.endPt.y); });
  await p.waitForTimeout(200);
  const spot = await p.evaluate(() => { const s = window.__scene, v = s.view.view; for (let r = 90; r < 150; r += 6) for (let a = 0; a < 6.28; a += 0.2) { const x = s.endPt.x + Math.cos(a) * r, y = s.endPt.y + Math.sin(a) * r; if (!s.cantPlace(x, y) && v.contains(x, y) && x > v.x + 120 && x < v.right - 120 && y > v.y + 120 && y < v.bottom - 120) return { x, y }; } return null; });
  // snap: tap on the road right next to a legal spot
  const road = await p.evaluate(() => {
    const s = window.__scene, v = s.view.view;
    for (let r = 60; r < 150; r += 4) for (let a = 0; a < 6.28; a += 0.1) {
      const x = s.endPt.x + Math.cos(a) * r, y = s.endPt.y + Math.sin(a) * r;
      if (s.cantPlace(x, y, true) !== 'road' || !v.contains(x, y) || x < v.x + 120 || x > v.right - 120 || y < v.y + 120 || y > v.bottom - 120) continue;
      const reach = s.view.worldSpan(22);
      for (let k = 0; k < 12; k++) { const b = k / 12 * 6.28; if (!s.cantPlace(x + Math.cos(b) * reach * 0.7, y + Math.sin(b) * reach * 0.7, true)) return { x, y, reach }; }
    }
    return null;
  });
  log('road tap', road);
  if (road) {
    c = await css(road.x, road.y);
    await p.touchscreen.tap(c.x, c.y);
    await p.waitForTimeout(400);
    const st = await state();
    log('snapped', st);
    if (!st.menu) errs.push('snap did not open a menu');
    else log('snap dist', Math.hypot(st.menuAt.x - road.x, st.menuAt.y - road.y).toFixed(1));
    await p.screenshot({ path: `${out}/5-snap.png` });
    await p.evaluate(() => { window.__scene.closeMenu(); window.__scene.hideInfo(); });
  }
  log('spot', spot);
  c = await css(spot.x, spot.y);
  await p.touchscreen.tap(c.x, c.y);
  await p.waitForTimeout(400);
  log('tap', await state());
  await p.screenshot({ path: `${out}/3-menu.png` });
  // tap the fire petal twice (angle -135, radius 70 from the menu centre)
  const petal = await p.evaluate(() => { const m = window.__scene.menu.container, a = -135 * Math.PI / 180; const k = 70 * window.__scene.menu.scale; return { x: m.x + Math.cos(a) * k, y: m.y + Math.sin(a) * k }; });
  c = await css(petal.x, petal.y);
  await p.touchscreen.tap(c.x, c.y); await p.waitForTimeout(300);
  log('petal 1', await state());
  await p.touchscreen.tap(c.x, c.y); await p.waitForTimeout(500);
  const built = await state();
  log('petal 2', built);
  if (built.towers !== 1) errs.push('tap-to-build failed');
  await p.screenshot({ path: `${out}/4-built.png` });

  console.log(errs.join('\n') || 'no errors');
  await b.close();
  process.exit(errs.length ? 1 : 0);
})();
