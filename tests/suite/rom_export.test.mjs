// ROM export of the Showcase sample through its dialog: the base ROM is built once from the
// player's ROM, every area is read, and the result is a ROM with the hub in the castle grounds and
// the second level behind the first painting, plus a BPS patch that rebuilds it from the original.
// Needs engine/baserom.us.z64 (the setup keeps it there) and, the first time, a few minutes.
// @tags export
// @timeout 1500
import fs from 'node:fs';
import path from 'node:path';
import { suite, URL_BASE, ROOT } from '../lib/harness.mjs';
import { applyBps } from '../../server/romexport/bps.js';

await suite('ROM export', async (t) => {
  const kit = await fetch(`${URL_BASE}/api/rom/kit`).then((r) => r.json());
  if (!kit.haveRom) { t.log('no ROM on this server: skipped'); return; }
  const created = await fetch(`${URL_BASE}/api/hub/create`, { method: 'POST', body: JSON.stringify({ sample: 'showcase.s64hack', name: 'ROM export test' }) }).then((r) => r.json());
  if (!created.id) { t.log(`no Showcase sample (${created.error}): skipped`); return; }

  const s = await t.open({ project: created.id });
  // (the page shows the hack's own start area first: where the export brings it back to)
  await s.page.waitForFunction(() => studio64.engine.areaKey?.().startsWith('c:'), null, { timeout: 120000 }).catch(() => {});
  // one of its songs plays everywhere instead of the slide music, and once for the star fanfare
  const swapped = await s.eval(() => {
    const ui = studio64.soundUI, song = studio64.audio.songs[0];
    if (!song) return null;
    ui.setReplacement(0x09, song.id);
    ui.setReplacement(0x01, song.id);
    return song.id;
  });
  t.must('the sample has a song to replace game songs with', !!swapped);
  // Mario's beta lighting with a green cap, and his beta voice (issue #8): written into the info block
  await s.eval(async () => {
    await studio64.studio.handle('mario_colors', { colors: { cap: '#00c040' } });
    await studio64.studio.handle('mario_lighting', { preset: 'beta' });
    await studio64.studio.handle('object_lighting', { preset: 'beta' }); // and the game's objects (#15)
    studio64.soundUI.setBeta(true);
  });
  // one of the project's own sounds as the start area's ambient sound (#17): it goes into the ROM's
  // sound table under its own bits (bank 0xF), where s64_sfx.c plays it
  await s.page.click('#sound-btn');
  await s.page.waitForFunction(() => studio64.soundUI.banks?.length, null, { timeout: 15000 });
  const soundId = await s.eval(() => studio64.soundUI.newSound('coin').id);
  await s.until((id) => Number.isInteger(studio64.audio.sounds.find((x) => x.id === id)?.slot), soundId, 8000);
  const slot = await s.eval((id) => studio64.audio.sounds.find((x) => x.id === id).slot, soundId);
  await s.eval(() => studio64.soundUI.close());
  await s.eval((n) => studio64.worldFlow.setEnv({ ambient: `custom:${n}` }), slot);
  // a hub-changing event (#15): Mario dies -> the second level is the hub, a door trigger
  const hubLevel = await s.eval(() => {
    const lv = studio64.levels.find((l) => l.name === 'Painted Peaks') || studio64.levels[1];
    const ui = studio64.storyUI;
    ui.newEvent({ name: 'New hub', trigger: { type: 'death' }, actions: [{ type: 'change_hub', level: `c:${lv.id}` }] });
    ui.newEvent({ name: 'Any door', repeat: 'always', trigger: { type: 'door', via: 'any' }, actions: [{ type: 'change_hub' }] });
    ui.flush();
    return lv.name;
  });
  await s.wait(800);
  await s.eval(() => studio64.hub.romModal());
  await s.page.waitForSelector('#rx-go');
  t.eq('the ROM name starts as the project name', await s.page.inputValue('#rx-title'), 'ROM export test');
  await s.page.fill('#rx-title', 'Showcase ROM');
  await s.page.click('#rx-go');
  await s.page.waitForSelector('.rx-done:not([hidden])', { timeout: 1400000 });
  await s.shot('result');

  const levels = await s.page.$$eval('.rx-level', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
  t.check('the hub is in the castle grounds', levels.some((l) => /Showcase Valley.*castle grounds/.test(l)), levels);
  t.check('the second level is course 1', levels.some((l) => /Painted Peaks.*Course 1/.test(l)), levels);
  const where = await s.eval(() => studio64.engine.areaKey());
  t.check('back in the hack after reading it', where.startsWith('c:'), where);

  const get = async (ext) => Buffer.from(await (await fetch(`${URL_BASE}/api/projects/${created.id}/rom/file/Showcase_ROM.${ext}`)).arrayBuffer());
  const rom = await get('z64'), bps = await get('bps');
  const original = fs.readFileSync(path.join(ROOT, 'engine', 'baserom.us.z64'));
  t.check('the patch rebuilds the ROM from the original', applyBps(original, bps).equals(rom));
  t.eq('the ROM is named in its header', rom.toString('latin1', 0x20, 0x34).trim(), 'SHOWCASE ROM');
  t.eq('the info block is there', rom.toString('latin1', 0x01000000, 0x01000004), 'S64H');
  t.check('the boot code is the original (emulators check its checksum)', rom.subarray(0x40, 0x1000).equals(original.subarray(0x40, 0x1000)));
  t.eq('the ROM fills whole megabytes', rom.length % (1 << 20), 0);
  // the replaced game songs: a table of (slot, song) the ROM reads at boot (s64_songs.c)
  const at = rom.readUInt32BE(0x01000DF8), n = rom.readUInt32BE(0x01000DFC);
  const table = at ? [...Array(n)].map((_, i) => rom.readUInt32BE(at + i * 8)) : [];
  t.eq('the ROM lists the replaced game songs', table.sort(), [0x01, 0x09]);
  const songs = rom.readUInt32BE(0x01000DE8), song = (i) => rom.readUInt32BE(at + i * 8 + 4);
  t.check('the fanfare gets its own play-once copy of the song', n === 2 && song(0) !== song(1) && song(0) < rom.readUInt32BE(0x01000DEC) && songs > 0, { n, a: song(0), b: song(1) });
  // Mario's look and the beta voice (s64_hack.h: flags bit 1, marioLook at 0xE00)
  const { MARIO_LIGHT_PRESETS, lightTable } = await import('../../web/js/mario_look.js');
  const beta = lightTable(MARIO_LIGHT_PRESETS.beta.light);
  t.eq('the ROM has the beta voice on', rom.readUInt16BE(0x0100000A) & 2, 2);
  t.eq('the ROM has Mario\'s look for every part and the light\'s direction', rom.readUInt32BE(0x01000E00) >>> 0, (0x7f | (beta.dir ? 0x80000000 : 0)) >>> 0);
  t.eq('the ROM has the beta skin light (amb, dif)', [rom.readInt16BE(0x01000E08 + 4 * 8 + 4), rom.readInt16BE(0x01000E08 + 4 * 8 + 6)], [beta.parts[4].amb, beta.parts[4].dif]);
  const { OBJECT_LIGHT_PRESETS, objectLightTable } = await import('../../web/js/object_light.js');
  const objBeta = objectLightTable(OBJECT_LIGHT_PRESETS.beta.light);
  t.eq('the ROM has the objects\' beta lighting (0xE40: style, direction, amb, dif)', [rom[0x01000E40], rom.readInt8(0x01000E41), rom.readInt8(0x01000E42), rom.readInt8(0x01000E43), rom.readInt16BE(0x01000E44), rom.readInt16BE(0x01000E46)], [2, ...objBeta.dir, objBeta.amb, objBeta.dif]);
  t.eq('the ROM has the green cap', [rom.readUIntBE(0x01000E08 + 6 * 8, 3), rom[0x01000E08 + 6 * 8 + 3]], [0x00c040, 1]);
  // the sound table (s64_sfx.c: 96 bytes per sound, its key first)
  const sfxAt = rom.readUInt32BE(0x01000DF0), sfxN = rom.readUInt32BE(0x01000DF4);
  const keys = sfxAt ? [...Array(sfxN)].map((_, i) => rom.readUInt32BE(sfxAt + i * 96) >>> 0) : [];
  t.check('the ambient sound of the project\'s own is in the ROM\'s sound table', keys.includes((0xF0000000 | (slot << 16)) >>> 0), { slot, keys: keys.map((k) => k.toString(16)) });
  // the story block (s64_story.c): its hubs section names the second level, area 1, its start (0x0A)
  const storyAt = rom.readUInt32BE(0x01000DE0);
  t.eq('the story is in the ROM', storyAt ? rom.toString('latin1', storyAt, storyAt + 4) : '', 'S64S');
  const hubN = rom.readUInt32BE(storyAt + 8 + 9 * 8), hubAt = storyAt + rom.readUInt32BE(storyAt + 12 + 9 * 8);
  t.check(`"Change the hub" to ${hubLevel} is in the ROM's hub table`, hubN === 1 && rom.readUInt32BE(hubAt + 4) === 1 && rom.readUInt32BE(hubAt + 8) === 0x0A && rom.readUInt32BE(hubAt) > 0, { hubN, hub: hubN ? [rom.readUInt32BE(hubAt), rom.readUInt32BE(hubAt + 4), rom.readUInt32BE(hubAt + 8)] : null });
  const issues = await s.page.$$eval('.rx-issues li', (els) => els.map((e) => e.textContent)).catch(() => []);
  t.check('nothing of the hub events is left out', !issues.some((x) => /hub|trigger \((death|door)\)/i.test(x)), issues);
  fs.writeFileSync(path.join(ROOT, 'tests', 'out', 'rom_export.z64'), rom); // (for emulator checks)
  t.check('the patch is a fraction of the ROM', bps.length < rom.length / 2, bps.length);
});
