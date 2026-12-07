// Hub-changing events (issue #15): the story's triggers "Mario dies", "Mario falls out of the level"
// and "Mario goes through a door", and the action "Change the hub" (made with the Story panel's
// editors). Played: dying in a course moves the hub (that very death already returns to the new
// hub, at the arrival point the event named), a star returns there too, the moved hub survives a
// reload of the save, falling out fires its trigger and returns there, the World tab's Reset brings
// the hack's own hub back, a door fires its trigger. The ROM's story block carries the triggers, the
// action and the hub table (and the bits it takes in the 52-byte save file).
// @tags world story
// @timeout 1200
import { suite } from '../lib/harness.mjs';
import { buildStory, TRIGGER, ACTION } from '../../server/romexport/story.js';

await suite('hub events', async (t) => {
  // ---- the ROM's story block (no browser) ----
  {
    const B = 'lvB', arrival = 0x1234;
    const project = {
      areas: { [`c:${B}`]: { objects: [{ uid: arrival, x: 300, y: 0, z: -300, warp: { kind: 'arrival', node: 0x81 }, zone: { kind: 'arrival' }, block: { sx: 100, sy: 100, sz: 100 } }] } },
      story: {
        vars: [{ id: 'v1', name: 'fell', kind: 'flag', initial: false }],
        events: [
          { id: 'e1', name: 'Move the hub', trigger: { type: 'death' }, actions: [{ type: 'change_hub', level: `c:${B}`, uid: arrival }] },
          { id: 'e2', name: 'Fell', trigger: { type: 'fall' }, actions: [{ type: 'set_flag', var: 'v1', value: 'true' }, { type: 'change_hub' }] },
          { id: 'e3', name: 'Door', trigger: { type: 'door', via: 'any' }, actions: [{ type: 'change_hub', level: `c:${B}` }] },
        ],
      },
    };
    const levelOf = (key) => (key.startsWith(`c:${B}`) ? [9, Number(key.split(':')[2] || 0)] : null);
    const st = buildStory(project, levelOf);
    const d = st.data;
    const u32 = (o) => d.readUInt32BE(o);
    t.eq('ROM: no issues', st.issues, []);
    t.eq('ROM: the header has the hubs section (10th)', [u32(8 + 9 * 8), st.hubs], [2, 2]);
    const hubs = u32(12 + 9 * 8);
    t.eq('ROM: hub 1 = level, area 1, the arrival point\'s node; hub 2 = its start (0x0A)', [u32(hubs), u32(hubs + 4), u32(hubs + 8), u32(hubs + 12), u32(hubs + 16), u32(hubs + 20)], [9, 1, 0x81, 9, 1, 0x0A]);
    const evs = u32(12 + 2 * 8);
    const ev = (i) => u32(evs + i * 4);
    t.eq('ROM: the triggers (death 17, fall 18, door 19)', [u32(ev(0)), u32(ev(1)), u32(ev(2))], [TRIGGER.death, TRIGGER.fall, TRIGGER.door]);
    t.eq('ROM: the door trigger: any door, via any (2)', [u32(ev(2) + 20), u32(ev(2) + 24)], [0, 2]);
    const act = (i, k) => { const list = u32(ev(i) + 48); return [u32(list), u32(list + 4 + k * 32), u32(list + 8 + k * 32)]; };
    t.eq('ROM: Change the hub -> hub 1', act(0, 0), [1, ACTION.change_hub, 1]);
    t.eq('ROM: Change the hub without a level -> 0 (the hack\'s own)', act(1, 1), [2, ACTION.change_hub, 0]);
    t.eq('ROM: 2 hubs take 2 bits of the save', st.saveBits, 1 + 32 + 1 + 2 + 2 * 3 + 1);
    const plain = buildStory({ areas: {}, story: { events: [{ id: 'x', trigger: { type: 'star' }, actions: [{ type: 'coins', amount: 1 }] }] } }, levelOf);
    t.eq('ROM: a story without Change the hub takes no hub bits', [plain.hubs, plain.saveBits], [0, 1 + 32 + 1 + 2]);
  }

  // ---- played in the studio ----
  const s = await t.open({ level: 9 });
  const page = s.page;
  const state = () => s.eval(() => { const e = studio64.engine; const m = e.state().mario || {}; return { key: e.areaKey(), x: m.x, y: m.y, z: m.z, action: m.action, health: m.health }; });
  const press = async (key, ms = 120) => { await page.keyboard.down(key); await s.wait(ms); await page.keyboard.up(key); };
  const focusGame = () => s.eval(() => document.querySelector('#canvas').focus());
  // (the course complete screen and its save menu wait for A)
  const pressUntil = async (pred, ms = 40000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const st = await state().catch(() => null);
      if (st && st.x !== undefined && (await pred(st))) return st;
      await focusGame();
      await press('Space');
      await s.wait(500);
    }
    return null;
  };
  const waitKey = async (key, ms = 40000) => {
    const ok = await s.page.waitForFunction((k) => { const e = studio64.engine; try { return e.areaKey() === k && !e.inIntro && !!e.state().mario; } catch { return false; } }, key, { timeout: ms, polling: 250 }).then(() => true, () => false);
    await s.wait(1200);
    return ok;
  };
  const goArea = async (custom) => {
    await s.goCustom(custom);
    await waitKey(`c:${custom}`);
    if (await s.eval(() => studio64.editor?.active)) await s.play();
    await s.wait(800);
  };
  const teleport = (x, y, z) => s.eval(([x, y, z]) => studio64.engine.teleport(x, y, z, 0), [x, y, z]);

  // the hack: hub A (start and hub), hub B (the empty platform template), course C with a star
  const A = await s.newLevel('flat', 'Hub A');
  const B = await s.newLevel('void', 'Hub B');
  const arrival = await s.eval(() => { const f = studio64.worldFlow; const r = f.makeWarpRecord('arrival', { x: 300, y: 0, z: -300, yaw: 0 }); f.addRecord(r); return r.uid; });
  const C = await s.newLevel('flat', 'Course C');
  const c0 = await state();
  const starUid = await s.eval(({ x, z }) => {
    const rec = studio64.editor.makeRecord({ entry: 'star', star: { name: 'Hub test star' } }, { p: [x, 0, z], yaw: 0 }, studio64.editor.newUid());
    studio64.logicUI.commitRecord(rec, 'Added a star');
    return rec.uid;
  }, { x: Math.round(c0.x + 600), z: Math.round(c0.z) });

  // ---- the event, made with the Story panel (When: Mario dies, Then: Change the hub) ----
  await s.eval(() => studio64.storyUI.open('logic'));
  await page.waitForSelector('.st-side-head .st-new', { timeout: 15000 });
  await page.locator('.st-side-head', { hasText: 'Events' }).locator('.st-new').click();
  await page.waitForSelector('.st-block.when select.st-type');
  t.check('the trigger list offers the new triggers', await page.locator('.st-block.when select.st-type option').evaluateAll((o) => ['death', 'fall', 'door'].every((v) => o.some((x) => x.value === v))));
  await page.selectOption('.st-block.when select.st-type', 'death');
  await page.waitForTimeout(300);
  t.check('the action list offers Change the hub', await page.locator('.st-block.then .st-add-sel option[value=change_hub]').count() === 1);
  await page.selectOption('.st-block.then .st-add-sel', 'change_hub');
  await page.waitForSelector('.st-block.then .st-field:has-text("New hub") select');
  t.check('the hub picker can go back to the World tab\'s hub', (await page.locator('.st-block.then .st-field:has-text("New hub") select option').first().textContent()).includes('World tab'));
  await page.selectOption('.st-block.then .st-field:has-text("New hub") select', `c:${B}`);
  await page.waitForTimeout(400);
  await page.selectOption('.st-block.then .st-field:has-text("Comes out of") select', String(arrival));
  await page.waitForTimeout(600);
  const ev = await s.until(() => studio64.storyUI.story.events.find((e) => e.trigger?.type === 'death' && e.actions?.[0]?.uid), null, 15000).then(() => s.eval(() => studio64.storyUI.story.events.find((e) => e.trigger?.type === 'death')));
  t.eq('the event as made in the panel', [ev?.trigger?.type, ev?.actions?.[0]?.type, ev?.actions?.[0]?.level, ev?.actions?.[0]?.uid], ['death', 'change_hub', `c:${B}`, arrival]);
  t.check('the action reads well', /^Make Hub B the hub, out of /.test(await page.locator('.st-block.then .st-action').first().getAttribute('title')), await page.locator('.st-block.then .st-action').first().getAttribute('title'));
  await s.shot('event');
  // the fall and door events (through the story ops, as Claude's add_event makes them)
  const vars = await s.eval(() => {
    const ui = studio64.storyUI;
    const fell = ui.newVar('flag', 'fell'), door = ui.newVar('flag', 'door');
    ui.newEvent({ name: 'Fell', repeat: 'always', trigger: { type: 'fall' }, actions: [{ type: 'set_flag', var: fell.id, value: 'true' }] });
    ui.newEvent({ name: 'Door', repeat: 'always', trigger: { type: 'door', via: 'door' }, actions: [{ type: 'set_flag', var: door.id, value: 'true' }] });
    ui.flush();
    return { fell: fell.id, door: door.id };
  });
  await s.until(() => studio64.storyUI.story.events.length === 3, null, 15000);
  await s.eval(() => studio64.storyUI.close());
  // hub A is the hack's start and hub (World tab); wait until the server's echoes settled
  for (let i = 0; i < 5; i++) {
    await s.eval((a) => { if (studio64.worldFlow.flow().hub?.custom !== a) studio64.worldFlow.setFlow({ start: { custom: a, area: 1 }, hub: { custom: a, area: 1 } }); }, A);
    await s.wait(1500);
  }
  t.eq('the World tab\'s start and hub: A', await s.eval(() => [studio64.worldFlow.flow().start?.custom, studio64.worldFlow.flow().hub?.custom]), [A, A]);

  // ---- a fresh save from the start: the hack's own hub ----
  await s.eval(() => studio64.storyRuntime.playFromStart());
  t.check('Play from start: in hub A', await waitKey(`c:${A}`, 60000), { st: await state(), A, flow: await s.eval(() => studio64.worldFlow.flow()), intro: await s.eval(() => studio64.engine.inIntro) });
  t.eq('no hub moved yet', await s.eval(() => studio64.storyRuntime.hubOverride()), null);

  // ---- dying in course C: the hub moves to B, and this death already returns there ----
  await goArea(C);
  const g = await state();
  await s.eval(() => studio64.engine.M._studio_story_give(2, -8)); // (one hit left)
  await teleport(g.x, g.y + 2600, g.z); // a fall from this high hurts
  const died = await s.page.waitForFunction(() => studio64.storyRuntime.progress.hub, null, { timeout: 30000, polling: 200 }).then(() => true, () => false);
  t.check('Mario died: the event moved the hub (in the save\'s progress)', died, await state());
  const back1 = await pressUntil(async (st) => st.key !== `c:${C}`, 40000);
  t.eq('...and the death returned him to hub B', back1?.key, `c:${B}`);
  await s.wait(2500);
  const atB = await state();
  t.check('...at the arrival point the event named', Math.hypot(atB.x - 300, atB.z + 300) < 350 && atB.y > -50, atB);
  t.eq('the hub of the world flow is B now', await s.eval(() => studio64.worldFlow.hubTarget()?.custom), B);
  await s.shot('back_in_B');

  // ---- a star in course C returns to B too ----
  await goArea(C);
  await teleport(c0.x + 600, 120, c0.z);
  const back2 = await pressUntil(async (st) => st.key === `c:${B}`, 60000);
  t.eq('the star: back in hub B', back2?.key, `c:${B}`);
  await pressUntil(async (st) => !['0x0000192D', '0x00001327'].includes(st.action), 30000); // (course complete and save menu)
  t.check('the star counts', await s.eval((u) => Object.keys(studio64.world.progress()).some((k) => k.endsWith(`|${u}`)), starUid));

  // ---- the moved hub is kept with the save: after a reload ----
  await s.reload();
  await s.arrive(37, 150000).catch(() => {});
  await s.wait(1500);
  t.eq('after a reload: the save still has hub B', await s.eval(() => studio64.storyRuntime.hubOverride()?.custom), B);
  await s.build();
  await page.click('.lib-tab[data-lib=world]');
  t.check('the World tab says the save moved the hub', await page.locator('.wd-hubmoved', { hasText: 'Hub B' }).isVisible({ timeout: 10000 }).catch(() => false));
  await s.shot('world_tab_moved');
  await s.play();

  // ---- falling out of course C: the fall trigger, and back to B ----
  await goArea(C);
  await teleport(c0.x + 7900, -6000, c0.z + 7900);
  const back3 = await pressUntil(async (st) => st.key !== `c:${C}`, 40000);
  t.eq('falling out: back in hub B', back3?.key, `c:${B}`);
  t.check('"Mario falls out of the level" fired', await s.until((v) => studio64.storyRuntime.getVar(v) === true, vars.fell, 15000));
  t.eq('...and the hub is still B', await s.eval(() => studio64.worldFlow.hubTarget()?.custom), B);

  // ---- the World tab's Reset: the hack's own hub again ----
  await s.build();
  await page.click('.lib-tab[data-lib=world]');
  await page.click('.wd-hubmoved [data-a=hub-reset]');
  t.check('Reset: no moved hub in the save', await s.until(() => !studio64.storyRuntime.hubOverride(), null, 10000));
  await s.play();
  await goArea(C);
  await teleport(c0.x + 7900, -6000, c0.z + 7900);
  const back4 = await pressUntil(async (st) => st.key !== `c:${C}`, 40000);
  t.eq('after the reset, falling out returns to hub A', back4?.key, `c:${A}`);

  // ---- a door: "Mario goes through a door" ----
  const h = await state();
  const door = await s.eval(({ x, z }) => { const f = studio64.worldFlow; const r = f.makeWarpRecord('door', { x, y: 0, z, yaw: 0x8000, style: 'wood' }); f.addRecord(r); return r.uid; }, { x: Math.round(h.x), z: Math.round(h.z + 600) });
  await s.wait(800);
  await teleport(h.x, h.y + 20, h.z + 250);
  await s.wait(600);
  let opened = false;
  for (let i = 0; i < 3 && !opened; i++) {
    await s.eval(({ x, z }) => { const m = studio64.engine.state().mario; const yaw = Math.round((Math.atan2(x - m.x, z - m.z) / Math.PI) * 32768) & 0xffff; studio64.engine.M._studio_walk((yaw << 16) >> 16, 90); }, { x: Math.round(h.x), z: Math.round(h.z + 600) });
    opened = await s.until((v) => studio64.storyRuntime.getVar(v) === true, vars.door, 8000);
  }
  t.check('Mario opened the door: "Mario goes through a door" fired', opened, { door, st: await state() });
  t.check('the log names what happened', await s.eval(() => studio64.storyRuntime.log.some((l) => /fell out/.test(l.text)) && studio64.storyRuntime.log.some((l) => /The hub is the World tab/.test(l.text))));
});
