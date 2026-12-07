// The game's objects' lighting (issue #15): the Assets → Lighting tab's presets, Shadows slider and
// "Light from" change the light groups of the objects in the area (Bob-ombs, Goombas...), never
// Mario's; Game puts back exactly the game's bytes; the area's sun turns with the camera and takes
// the sun's colour; a level change doesn't apply it twice; Claude's tool; saved and reloaded; the
// ROM's info block.
// @tags assets
// @timeout 900
import { suite, URL_BASE } from '../lib/harness.mjs';
import { harshness } from '../../web/js/mario_look.js';
import { OBJECT_LIGHT_PRESETS, objectLightBytes, objectLightTable } from '../../web/js/object_light.js';

// models with lights in Bob-omb Battlefield (black Bob-omb, Goomba, star, Bob-omb buddy, bubbly tree)
const MODELS = [0xBC, 0xC0, 0x7A, 0xC3, 0x17];

await suite('Object lighting', async (t) => {
  const s = await t.open({ level: 9 });
  const page = s.page;
  await page.waitForFunction(() => window.studio64?.assets?.loaded && studio64.engine.state().mario, null, { timeout: 60000 });
  const M = (fn, ...a) => s.eval(([f, args]) => studio64.engine.M[f](...args), [fn, a]);
  // a light group of a model as it is now (k < 24) and the game's own (24 + k)
  const group = (model, g = 0) => s.eval(([m, gi]) => Array.from({ length: 24 }, (_, k) => studio64.engine.M._studio_object_light_byte(m, gi, k)), [model, g]);
  const orig = (model, g = 0) => s.eval(([m, gi]) => Array.from({ length: 24 }, (_, k) => studio64.engine.M._studio_object_light_byte(m, gi, 24 + k)), [model, g]);
  const marioGroups = () => s.eval(() => Array.from({ length: 7 }, (_, p) => Array.from({ length: 48 }, (__, k) => studio64.engine.M._studio_mario_light_byte(p, k))));
  const marioIsGame = async () => (await marioGroups()).every((g) => JSON.stringify(g.slice(0, 24)) === JSON.stringify(g.slice(24)));
  const saved = () => fetch(`${URL_BASE}/api/projects/${s.projectId}/play.json`).then((r) => r.json());
  const frames = (n = 3) => s.eval((k) => new Promise((res) => { let i = 0; const f = () => (++i >= k ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }), n);
  const s8 = (v) => (v << 24) >> 24;

  // ---- the game's look by default ----------------------------------------------------------------
  t.eq('by default no object light group is touched', await M('_studio_object_light_count', 1), 0);
  t.check('by default Mario is the game\'s', await marioIsGame());
  // the models here that have light groups, with their vanilla bytes (read before anything was changed)
  const vanilla = {};
  for (const m of MODELS) {
    const groups = [];
    for (let g = 0; g < 8; g++) {
      const b = await group(m, g);
      if (b[0] < 0) break;
      groups.push(b);
    }
    if (groups.length) vanilla[m] = groups;
  }
  const models = Object.keys(vanilla).map(Number);
  t.log(`models with light groups: ${models.map((m) => `0x${m.toString(16)} (${vanilla[m].length})`).join(', ')}`);
  t.must('Bob-omb Battlefield has objects with light groups', models.length >= 2, vanilla);
  const bob = 0xBC;
  t.must('the black Bob-omb has a light group', !!vanilla[bob]);
  const allVanilla = async () => {
    for (const m of models) for (let g = 0; g < vanilla[m].length; g++) if (JSON.stringify(await group(m, g)) !== JSON.stringify(vanilla[m][g])) return `0x${m.toString(16)} group ${g}`;
    return true;
  };

  // ---- the Lighting tab: Beta ----------------------------------------------------------------
  await s.eval(() => studio64.assetsUI.open('lighting'));
  await page.waitForSelector('[data-objlight=beta]');
  await s.shot('1_lighting_tab');
  await page.click('[data-objlight=beta]');
  await frames(4);
  const beta = objectLightTable(OBJECT_LIGHT_PRESETS.beta.light);
  t.check('Beta: object light groups are changed', (await M('_studio_object_light_count', 1)) > 0, await M('_studio_object_light_count', 1));
  const b0 = vanilla[bob][0], b1 = await group(bob, 0);
  t.eq('Beta: the Bob-omb\'s shadow side is darker (ambient * amb / 128)', b1.slice(0, 3), b0.slice(0, 3).map((c) => Math.min(255, Math.floor(Math.floor(c * beta.amb / 128) + 0.5))));
  t.eq('Beta: its lit side (diffuse * dif / 256)', b1.slice(8, 11), b0.slice(8, 11).map((c) => Math.min(255, Math.floor(c * beta.dif / 256))));
  t.eq('Beta: the light from the side', b1.slice(16, 19).map(s8), beta.dir);
  t.eq('Beta: each colour is still written twice (col, colc) and the padding kept', [b1.slice(4, 7), b1.slice(12, 15), b1[3], b1[7], b1[11], b1[19]], [b1.slice(0, 3), b1.slice(8, 11), b0[3], b0[7], b0[11], b0[19]]);
  t.eq('Beta: the game\'s own bytes are kept for going back', await orig(bob, 0), b0);
  const changed = [];
  for (const mm of models) if (JSON.stringify(await group(mm, 0)) !== JSON.stringify(vanilla[mm][0])) changed.push(`0x${mm.toString(16)}`);
  t.log(`changed: ${changed.join(', ')} (${await M('_studio_object_light_count', 1)} light groups)`);
  t.check('Beta: the objects of the area are changed (Bob-ombs and Goombas at least)', changed.includes('0xbc') && changed.includes('0xc0'), changed);
  t.check('Beta: Mario is untouched (he has his own lighting)', await marioIsGame());
  t.check('the Beta button is shown as the current lighting', await s.eval(() => !!document.querySelector('[data-objlight=beta].active')));
  await s.wait(700);
  t.eq('the lighting is saved in the project', (await saved()).assets?.objectLight, OBJECT_LIGHT_PRESETS.beta.light);

  // ---- the slider and the light's direction -------------------------------------------------
  const slide = async (v) => {
    await page.$eval('[data-ol=shadow]', (r, val) => { r.value = String(val); r.dispatchEvent(new Event('input', { bubbles: true })); }, v);
    await frames(3);
  };
  await slide(100);
  t.eq('Shadows 100: black shadow side', (await group(bob, 0)).slice(0, 3), [0, 0, 0]);
  await slide(0);
  const flat = harshness(0);
  t.eq('Shadows 0: flat (twice the ambient)', (await group(bob, 0)).slice(0, 3), b0.slice(0, 3).map((c) => Math.min(255, Math.floor(c * flat.amb / 128))));
  await page.selectOption('[data-ol=style]', 'game');
  await frames(3);
  t.eq('Light from "each object\'s own": the model\'s own direction', (await group(bob, 0)).slice(16, 19), b0.slice(16, 19));
  t.check('Mario is still untouched', await marioIsGame());

  // ---- the area's sun ------------------------------------------------------------------------
  await page.click('[data-objlight=sun]');
  await frames(3);
  const m = await s.mario();
  const view = async (dx, dz) => {
    await s.eval(([mm, x, z]) => studio64.engine.setCamera(true, [mm.x + x, mm.y + 300, mm.z + z], [mm.x, mm.y, mm.z], 45), [m, dx, dz]);
    await frames(4);
    return (await group(bob, 0)).slice(16, 19).map(s8);
  };
  const d1 = await view(800, 0), d2 = await view(-800, 0);
  t.log(`sun in the camera's view from two sides: ${d1} / ${d2}`);
  t.check('Area sun: the light\'s direction turns with the camera (the sun stays put in the world)', d1[0] * d2[0] < 0 || Math.abs(d1[2] - d2[2]) > 40, { d1, d2 });
  t.check('Area sun: a direction as long as the game\'s', Math.abs(Math.hypot(...d1) - 69) < 6, d1);
  // a red sun, no ambient: the lit side turns red, the shadow side black
  await s.eval(() => studio64.engine.M._studio_env_light(45, 57, 0xff0000, 0));
  await frames(3);
  const red = await group(bob, 0);
  t.eq('Area sun: the sun\'s colour (red) on the lit side', [red[9], red[10]], [0, 0]);
  t.check('Area sun: the red stays', red[8] > 0 || b0[8] === 0, red.slice(8, 11));
  t.eq('Area sun: no ambient, a black shadow side', red.slice(0, 3), [0, 0, 0]);
  await s.eval(() => studio64.engine.M._studio_env_light(45, 57, 0xffffff, 0.42));
  await s.eval(() => studio64.engine.setCamera(false));
  await s.shot('2_area_sun');

  // ---- back to the game's -------------------------------------------------------------------
  await page.click('[data-objlight=game]');
  await frames(3);
  t.eq('Game: every light group is exactly the game\'s again', await allVanilla(), true);
  t.eq('Game: nothing is changed any more', await M('_studio_object_light_count', 1), 0);
  t.check('Game: Mario is the game\'s', await marioIsGame());
  await s.wait(700); // (the tab saves 350 ms after the last change)
  t.eq('Game is saved', (await saved()).assets?.objectLight, OBJECT_LIGHT_PRESETS.game.light);
  await s.eval(() => studio64.assetsUI.close());

  // ---- what is drawn: a Goomba close-up, the game frozen, Game / harsh side light / Game --------
  const goomba = (await s.eval(() => studio64.engine.objects())).find((o) => o.bhv === 'bhvGoomba');
  if (goomba) {
    await M('_studio_debug_speed', 1, 1);
    await s.eval((o) => studio64.engine.setCamera(true, [o.x + 330, o.y + 150, o.z + 90], [o.x, o.y + 45, o.z], 40), goomba);
    await M('_studio_debug_step', 4);
    await s.wait(800);
    // the mean brightness in the middle of the picture (where the Goomba is)
    const measure = () => s.eval(async () => {
      const shot = studio64.engine.captureFrame(0);
      studio64.engine.M._studio_debug_step(1);
      const c = await shot;
      const d = c.getContext('2d').getImageData(Math.round(c.width * 0.4), Math.round(c.height * 0.35), Math.round(c.width * 0.2), Math.round(c.height * 0.3)).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      return sum / (d.length / 4);
    });
    const g1 = await measure();
    await s.shot('3_goomba_game');
    await s.eval(() => studio64.studio.handle('object_lighting', { style: 'beta', shadow: 100 }));
    const h1 = await measure();
    await s.shot('4_goomba_beta_shadows_100');
    await s.eval(() => studio64.studio.handle('object_lighting', { preset: 'game' }));
    const g2 = await measure();
    t.log(`Goomba close-up, mean brightness: game ${g1.toFixed(1)}, beta + shadows 100 ${h1.toFixed(1)}, game again ${g2.toFixed(1)}`);
    t.check('drawn: the Goomba is darker with harsh shadows from the side', h1 < g1 - 4, { g1, h1 });
    // (each picture is a frame later: the Goomba's walk moves it a little)
    t.check('drawn: Game draws it as before (much nearer the first picture than the harsh one)', Math.abs(g2 - g1) < (g1 - h1) / 4, { g1, h1, g2 });
    await s.eval(() => studio64.engine.setCamera(false));
    await M('_studio_debug_speed', 0, 1);
  } else t.check('Bob-omb Battlefield has a Goomba to look at', false);

  // ---- Claude's tool -----------------------------------------------------------------------------
  const r = await s.eval(() => studio64.studio.handle('object_lighting', { preset: 'beta' }));
  t.eq('the tool answers with the setting', r?.object_lighting, OBJECT_LIGHT_PRESETS.beta.light);
  await frames(3);
  t.eq('the tool: Beta on the Bob-omb', (await group(bob, 0)).slice(16, 19).map(s8), beta.dir);
  const r2 = await s.eval(() => studio64.studio.handle('object_lighting', { shadow: 65 }));
  t.eq('the tool: only the shadows, the style kept', r2?.object_lighting, { style: 'beta', shadow: 65 });
  await s.eval(() => studio64.studio.handle('object_lighting', { preset: 'beta' }));
  await frames(3);
  const betaBytes = await group(bob, 0);

  // ---- another level and back: applied once, not on top of itself ---------------------------
  await s.goLevel(24); // Whomp's Fortress
  await page.waitForFunction(() => studio64.engine.state().mario, null, { timeout: 60000 });
  await s.until(() => studio64.engine.M._studio_object_light_count(1) > 0, null, 20000).catch(() => {});
  t.check('in another level its objects are lit as Beta too', (await M('_studio_object_light_count', 1)) > 0);
  t.check('Mario is the game\'s there', await marioIsGame());
  await s.goLevel(9);
  await page.waitForFunction(() => studio64.engine.state().mario, null, { timeout: 60000 });
  await frames(5);
  t.eq('back in Bob-omb Battlefield: Beta exactly once (not twice)', await group(bob, 0), betaBytes);
  t.eq('the game\'s bytes are still known', await orig(bob, 0), b0);

  // ---- after a reload ----------------------------------------------------------------------
  await s.reload();
  await page.waitForFunction(() => window.studio64?.assets?.loaded && studio64.engine.state().mario, null, { timeout: 60000 });
  await frames(10);
  t.eq('after a reload: the Bob-omb is lit as Beta again', await group(bob, 0), betaBytes);
  t.check('after a reload: Mario is the game\'s', await marioIsGame());
  await s.eval(() => studio64.assetsUI.open('lighting'));
  await page.waitForSelector('[data-objlight=beta].active', { timeout: 10000 }).catch(() => {});
  t.check('after a reload: the Lighting tab shows Beta', await s.eval(() => !!document.querySelector('[data-objlight=beta].active')), await s.eval(() => document.querySelector('.as-body')?.textContent.slice(0, 200)));
  await page.click('[data-objlight=game]');
  await s.eval(() => studio64.assetsUI.close());
  await frames(3);
  t.eq('after a reload, Game: exactly the game\'s bytes', await allVanilla(), true);

  // ---- the ROM's info block ------------------------------------------------------------------
  const info = Buffer.from(objectLightBytes(OBJECT_LIGHT_PRESETS.beta.light));
  t.eq('ROM: Beta is style 2 with the side light, amb and dif', [info[0], info.readInt8(1), info.readInt8(2), info.readInt8(3), info.readInt16BE(4), info.readInt16BE(6)], [2, ...beta.dir, beta.amb, beta.dif]);
  t.eq('ROM: the area\'s sun is style 3', objectLightBytes({ style: 'sun', shadow: 50 })[0], 3);
  t.check('ROM: the game\'s look (or none) writes nothing', Buffer.from(objectLightBytes(OBJECT_LIGHT_PRESETS.game.light)).equals(Buffer.alloc(8)) && Buffer.from(objectLightBytes(undefined)).equals(Buffer.alloc(8)));
});
