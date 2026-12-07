// A hack from scratch on the empty platform (issue #15): the home screen's "From scratch" offers
// "Empty platform" (with its picture) as the first level's landscape, and the new hack boots into
// that level (start and hub) without a star select screen, Mario standing on its one platform.
// The template is in the New level picker too.
// @tags projects
// @timeout 600
import fs from 'node:fs';
import { suite, api, URL_BASE, OUT, ROOT } from '../lib/harness.mjs';

await suite('scratch on the empty platform', async (t) => {
  const browser = await t.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const dir = `${OUT}/${t.slug}`;
  fs.mkdirSync(dir, { recursive: true });

  t.check('the template has its picture', fs.existsSync(`${ROOT}/web/thumbs/templates/void.jpg`));
  await page.goto(`${URL_BASE}/?home`);
  await page.waitForSelector('.tpl-card', { timeout: 60000 });
  await page.click('.tpl-card:has-text("From scratch")');
  await page.waitForSelector('.hub-tpl[data-id=void]');
  const card = page.locator('.hub-tpl[data-id=void]');
  t.check('"From scratch" offers the empty platform', (await card.textContent()).includes('Empty platform'));
  t.check('...with its picture', /void\.jpg/.test(await card.locator('span').getAttribute('style') || ''));
  await page.fill('#hk-name', `Empty ${Date.now().toString(36)}`);
  await card.click();
  await page.screenshot({ path: `${dir}/picker.png` });
  await page.click('#hk-ok');
  await page.waitForURL(/\?p=/, { timeout: 60000 });
  const id = new URL(page.url()).searchParams.get('p');

  // boot: watch for the star select screen the whole way in
  let sawIntro = false;
  const t0 = Date.now();
  let ready = false;
  while (Date.now() - t0 < 180000) {
    const st = await page.evaluate(() => {
      const e = window.studio64?.engine;
      if (!e?.ready || !window.studio64.levelsUI) return null;
      let m = null;
      try { m = e.state().mario; } catch { /* booting */ }
      return { intro: !!e.inIntro, level: e.level, studio: e.studioLevel, mario: !!m, loading: !document.querySelector('#loading')?.hidden };
    }).catch(() => null);
    if (st?.intro) sawIntro = true;
    if (st && !st.loading && st.level === st.studio && st.mario) { ready = true; break; }
    await page.waitForTimeout(150);
  }
  t.must('the hack boots into its own level', ready);
  // a few seconds more: no star select comes up, Mario lands and stands
  for (let i = 0; i < 20; i++) { if (await page.evaluate(() => studio64.engine.inIntro)) sawIntro = true; await page.waitForTimeout(150); }
  t.check('no star select screen', !sawIntro);
  const info = await page.evaluate(() => {
    const lv = studio64.levels[0];
    const a = studio64.world.area();
    const m = studio64.engine.state().mario;
    return { levels: studio64.levels.length, template: lv?.template, key: studio64.engine.areaKey(), id: lv?.id, flow: studio64.worldFlow.flow(),
      blocks: (a.objects || []).filter((r) => r.block).map((r) => ({ name: r.name, x: r.x, y: r.y, z: r.z, sx: r.block.sx, sy: r.block.sy, sz: r.block.sz })),
      others: (a.objects || []).filter((r) => !r.block).length, terrain: !!a.terrain, m: { x: m.x, y: m.y, z: m.z, action: m.action } };
  });
  t.eq('one level, from the empty platform template', [info.levels, info.template, info.key], [1, 'void', `c:${info.id}`]);
  t.eq('it is the start and the hub', [info.flow.start?.custom, info.flow.hub?.custom], [info.id, info.id]);
  t.check('one platform block, nothing else', info.blocks.length === 1 && info.blocks[0].name === 'Platform' && info.others === 0, info);
  const p = info.blocks[0];
  t.check('Mario stands on the platform', Math.abs(info.m.x - p.x) < p.sx / 2 && Math.abs(info.m.z - p.z) < p.sz / 2 && Math.abs(info.m.y - (p.y + p.sy)) < 30, info);
  await page.screenshot({ path: `${dir}/boot.png` });
  // played like a player (Play from start): no star select either
  let introAgain = false;
  await page.evaluate(() => { window._sawIntro = false; studio64.engine.on('intro', (on) => { if (on) window._sawIntro = true; }); studio64.storyRuntime.playFromStart(); });
  for (let i = 0; i < 40; i++) { if (await page.evaluate(() => studio64.engine.inIntro || window._sawIntro)) introAgain = true; await page.waitForTimeout(150); }
  const again = await page.evaluate(() => ({ key: studio64.engine.areaKey(), m: studio64.engine.state().mario }));
  t.check('Play from start: the platform level, no star select', !introAgain && again.key === `c:${info.id}` && Math.abs(again.m.y) < 30, again);
  t.eq('no page errors', errors, []);

  // the New level picker has it too
  await page.keyboard.press('Control+k');
  await page.waitForSelector('#launcher:not([hidden])');
  await page.click('#launcher-body .lvl-card.new');
  await page.waitForSelector('#nl-name');
  t.check('the New level picker offers the empty platform', await page.locator('#launcher-body .lvl-card', { hasText: 'Empty platform' }).count() === 1);
  await page.keyboard.press('Escape');
  await ctx.close();
  await api(`/api/projects/${id}`, null, 'DELETE').catch(() => {});
});
