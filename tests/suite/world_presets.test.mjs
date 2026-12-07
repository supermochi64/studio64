// Lighting presets of an area (issue #15): the World tab's Day / Sunset / Night / Pitch black buttons
// fill fog and light (and the sky of a custom level) in one undoable edit; the engine's renderer
// gets them (read back from the engine), each field can be tweaked afterwards, an undo brings the
// whole look back, they survive a reload, and Claude's set_environment takes a preset too.
// @tags world
import { suite } from '../lib/harness.mjs';

await suite('lighting presets', async (t) => {
  t.allowConsole(/no lighting preset/);
  const s = await t.open({ level: 9 });
  const page = s.page;
  await s.newLevel('flat', 'Preset test');
  await s.build();
  const engineEnv = () => s.eval(() => JSON.parse(studio64.engine.M.UTF8ToString(studio64.engine.M._studio_env_json())));
  const settings = () => s.eval(() => studio64.world.settings());
  const near = (a, b, d = 0.02) => Math.abs(a - b) <= d;
  const rgb = (hex) => [1, 2, 3].map((i) => parseInt(hex.slice(2 * i - 1, 2 * i + 1), 16) / 255);
  const sameRgb = (a, hex) => rgb(hex).every((v, i) => near(a[i], v, 0.01));
  const presets = await s.eval(async () => (await import('/js/worldflow.js')).ENV_PRESETS);
  t.eq('four presets', Object.keys(presets), ['day', 'sunset', 'night', 'pitch_black']);

  // the World tab
  await page.click('.lib-tab[data-lib=world]');
  await page.waitForSelector('.wd-presets [data-preset=night]', { timeout: 15000 });
  t.check('the buttons say what they are', (await page.locator('.wd-presets button').allTextContents()).join('|') === 'Day|Sunset|Night|Pitch black');
  const before = await engineEnv();
  t.check('a new level starts in daylight, no fog', !before.fog && !before.tint && near(before.ambient, 0.42), before);
  const nChanges = () => s.eval(() => studio64.changes.length);

  // Night
  let n0 = await nChanges();
  await page.click('.wd-presets [data-preset=night]');
  t.check('Night: one edit in the edit list', await s.until((n) => studio64.changes.length === n + 1, n0, 15000));
  let env = await engineEnv();
  t.check('Night: the renderer is dark and blue, no fog', !env.fog && env.tint === 1 && sameRgb(env.tintColor, presets.night.light.tint) && near(env.ambient, 0.2) && sameRgb(env.sunColor, presets.night.light.color), env);
  t.check('Night: the sun is lower (direction from yaw/pitch)', near(env.sunDir[1], Math.sin((40 * Math.PI) / 180)), env.sunDir);
  t.eq('Night: the purple sky', (await settings()).sky, presets.night.sky);
  t.check('Night: the fields show it (button marked)', await page.locator('.wd-presets [data-preset=night].primary').count() === 1);
  t.check('Night: the ambient slider shows 20%', (await page.locator('.wd-env [data-k="light.ambient"]').inputValue()) === '0.2');
  await s.shot('night');

  // Pitch black: heavy black fog
  n0 = await nChanges();
  await page.click('.wd-presets [data-preset=pitch_black]');
  t.check('Pitch black: one edit', await s.until((n) => studio64.changes.length === n + 1, n0, 15000));
  env = await engineEnv();
  t.check('Pitch black: black fog from 200 to 2600', env.fog === 1 && sameRgb(env.fogColor, '#000000') && near(env.fogNear, 200, 1) && near(env.fogFar, 2600, 1), env);
  t.check('Pitch black: almost no light', near(env.ambient, 0.1) && env.tint === 1, env);
  await s.shot('pitch_black');

  // undo: the whole Night look back in one step (fog off again in the engine, the sky too)
  await s.eval(() => document.activeElement?.blur?.());
  await page.keyboard.press('Control+KeyZ');
  t.check('Ctrl+Z: the settings are Night again', await s.until(() => studio64.world.settings().env?.light?.ambient === 0.2 && !studio64.world.settings().env?.fog?.on, null, 15000));
  env = await engineEnv();
  t.check('Ctrl+Z: the renderer has no fog and Night\'s light', !env.fog && near(env.ambient, 0.2), env);
  t.eq('Ctrl+Z: the sky is Night\'s', (await settings()).sky, presets.night.sky);

  // a field tweaked after a preset keeps the rest
  await page.click('.wd-presets [data-preset=sunset]');
  await s.until(() => studio64.world.settings().env?.light?.pitch === 14, null, 15000);
  const slider = page.locator('.wd-env [data-k="light.ambient"]');
  await slider.evaluate((el) => { el.value = '0.6'; el.dispatchEvent(new Event('input')); el.dispatchEvent(new Event('change')); });
  t.check('a tweak after Sunset: the ambient changes', await s.until(() => studio64.world.settings().env?.light?.ambient === 0.6, null, 15000));
  const st = await settings();
  env = await engineEnv();
  t.check('...Sunset\'s fog and low warm sun stay', st.env.fog.on && st.env.light.pitch === 14 && st.env.light.color === presets.sunset.light.color && env.fog === 1 && near(env.ambient, 0.6), { st: st.env, env });
  t.check('...and no preset is marked any more', await page.locator('.wd-presets button.primary').count() === 0);

  // after a reload
  await s.reload();
  await s.arrive(37, 150000).catch(() => {}); // (the app reopens the level it was in)
  await s.wait(1500);
  env = await engineEnv();
  t.check('after a reload: Sunset with the tweak in the engine', env.fog === 1 && near(env.ambient, 0.6) && sameRgb(env.sunColor, presets.sunset.light.color), env);

  // Claude's set_environment with a preset (+ a field on top): the same rpc the tool sends
  await s.eval(() => studio64.studio.handle('world_env', { preset: 'day', env: { weather: 'snow' }, summary: 'Lighting: day' }));
  env = await engineEnv();
  const st2 = await settings();
  t.check('set_environment preset day: the game\'s light, no fog, snow on top', !env.fog && !env.tint && near(env.ambient, 0.42) && st2.env.weather === 'snow' && st2.sky === 0, { env, st: st2.env });
  let bad = null;
  try { await s.eval(() => studio64.studio.handle('world_env', { preset: 'disco' })); } catch (e) { bad = e.message; }
  t.check('an unknown preset is refused with the list', /day, sunset, night, pitch_black/.test(bad || ''), bad);
});
