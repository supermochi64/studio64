// Block options from issue #15: a pillar's number of sides (drawn and solid), cut-out custom
// materials (transparent pixels are holes: the alpha layer, in the browser and in the ROM's
// display lists), and the texture's fit (repeat at a size, separate height, or stretched over the
// block once). Checks what the engine builds (the area dump the ROM export reads: triangles,
// texture coordinates, layers, collision), the inspector, Claude's tools, a reload, the ROM mesh and
// (with a ROM on this server) a whole ROM export.
// @tags editor blocks export
// @timeout 1500
import fs from 'node:fs';
import path from 'node:path';
import { suite, OUT, URL_BASE } from '../lib/harness.mjs';
import { parseDump } from '../../server/romexport/dump.js';
import { buildMesh } from '../../server/romexport/mesh.js';
import { Segment } from '../../server/romexport/n64.js';
import { toN64 } from '../../server/romexport/textures.js';

const PILLAR = 3, BOX = 0;
const LAYER_OPAQUE = 1, LAYER_ALPHA = 4, LAYER_TRANSPARENT = 5;
// does a G_SETCOMBINE take its alpha from the texture (G_CC_MODULATERGBA: first cycle's alpha a = TEXEL0)?
const texAlpha = (w0) => (w0 >>> 24) === 0xFC && ((w0 >>> 12) & 7) === 1;

await suite('block options', async (t) => {
  const s = await t.open({ level: 9 });
  const page = s.page;
  const dir = path.join(OUT, t.slug);
  fs.mkdirSync(dir, { recursive: true });

  const levelId = await s.newLevel('flat', 'Block options');
  const G = await s.eval(() => studio64.engine.floor(0, 3000, 0));
  await s.build();

  const place = (recs) => s.eval((recs) => {
    const ed = studio64.editor;
    return recs.map((r) => {
      const rec = { uid: ed.newUid(), x: 0, y: 0, z: 0, yaw: 0, pitch: 0, roll: 0, ...r, block: { shape: 0, top: 10, side: 10, surface: 0, flags: 0, color: 0xffffff, steps: 8, ...r.block } };
      rec.name = r.name || 'Test block';
      studio64.engine.spawn(rec);
      ed.records().push(rec);
      ed.commit({ type: 'add', summary: `Placed ${rec.name}`, records: [rec] });
      return rec;
    });
  }, recs);
  // what the ROM export reads of one block: its triangles (in the block's own coordinates, texture
  // coordinates in texels), materials and collision
  const dumpOf = async (uid) => parseDump(Buffer.from(await s.eval((uid) => {
    const M = studio64.engine.M;
    const ptr = M._studio_romdump_object(uid >>> 0);
    const bytes = M.HEAPU8.slice(ptr, ptr + M._studio_romdump_size());
    let str = '';
    for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(str);
  }, uid), 'base64'));
  const floor = (x, y, z) => s.eval(([x, y, z]) => studio64.engine.floor(x, y, z), [x, y, z]);
  const rec = (uid) => s.eval((u) => studio64.editor.records().find((r) => r.uid === u), uid);
  const selectUid = (uid) => s.eval((u) => { const o = studio64.engine.objects().find((x) => x.uid === u); studio64.editor.select(o.slot); }, uid);
  const setField = async (sel, v) => { await page.fill(`#inspector input[${sel}]`, String(v)); await page.press(`#inspector input[${sel}]`, 'Enter'); await s.settle(500); };
  const layersOf = (d) => [...new Set(d.tris.map((tr) => d.materials[tr.mat].layer))];
  // the texel span of the triangles on the block's face whose vertices all have coordinate `axis`
  // at its extreme (front: z max)
  const faceSpan = (d, axis = 'z') => {
    const top = Math.max(...d.tris.flatMap((tr) => tr.v.map((v) => v[axis])));
    const face = d.tris.filter((tr) => tr.v.every((v) => Math.abs(v[axis] - top) < 0.5));
    const span = (k) => Math.max(...face.map((tr) => Math.max(...tr.v.map((v) => v[k])) - Math.min(...tr.v.map((v) => v[k]))));
    return { s: Math.round(span('s') * 100) / 100, t: Math.round(span('t') * 100) / 100, tris: face.length };
  };

  // ---- 1. pillar sides: triangles and collision follow ------------------------------------------
  const sides = [3, 4, 6, 8, 32];
  const pillars = await place([
    { name: 'Default pillar', x: -3000, y: G, z: 0, block: { shape: PILLAR, sx: 400, sy: 500, sz: 400 } },
    ...sides.map((n, i) => ({ name: `Pillar ${n}`, x: -2000 + i * 900, y: G, z: 0, block: { shape: PILLAR, sx: 400, sy: 500, sz: 400, sides: n } })),
    { name: 'Pillar 24', x: 3000, y: G, z: 0, block: { shape: PILLAR, sx: 400, sy: 500, sz: 400, sides: 24 } },
  ]);
  await s.settle(800);
  const counts = [];
  for (const p of pillars) {
    const d = await dumpOf(p.uid);
    counts.push({ n: p.block.sides ?? 'default', tris: d.tris.length, col: d.collision.length });
  }
  t.log('pillars', JSON.stringify(counts));
  t.eq('a pillar without the field has 24 sides (96 triangles, 96 collision triangles)', [counts[0].tris, counts[0].col], [96, 96]);
  sides.forEach((n, i) => t.eq(`a ${n}-sided pillar draws ${4 * n} triangles and is solid all round`, [counts[i + 1].tris, counts[i + 1].col], [4 * n, 4 * n]));
  const d0 = await dumpOf(pillars[0].uid), d24 = await dumpOf(pillars[pillars.length - 1].uid);
  const norm = (d) => d.tris.map((tr) => JSON.stringify(tr.v.map((v) => [v.x, v.y, v.z, v.s, v.t, [...v.c]])));
  const same = (a, b) => { const i = a.findIndex((x, k) => x !== b[k]); return i < 0 && a.length === b.length ? true : null; };
  const firstDiff = (a, b) => { const i = a.findIndex((x, k) => x !== b[k]); return { i, a: a[i], b: b[i], n: [a.length, b.length] }; };
  t.check('sides 24 is exactly the old pillar', same(norm(d0), norm(d24)), firstDiff(norm(d0), norm(d24)));
  for (let i = 0; i < pillars.length; i++) {
    const p = pillars[i];
    t.near(`${p.name}: Mario stands on its top`, (await floor(p.x + 30, G + 2000, p.z - 20)) - G, 500, 3);
  }
  // the bounding box's corner: outside a hexagon, inside the square post (it fills the block)
  const corner = async (p) => (await floor(p.x + 190, G + 2000, p.z + 190)) - G;
  t.near('the hexagon leaves the corner free', await corner(pillars[3]), 0, 3);
  t.near('the 4-sided pillar is a square post filling the block', await corner(pillars[2]), 500, 3);
  t.near('a triangle pillar is solid at its middle', (await floor(pillars[1].x, G + 2000, pillars[1].z)) - G, 500, 3);

  // the inspector: Sides for a pillar, none for a box
  await selectUid(pillars[3].uid);
  await s.wait(400);
  t.eq('the inspector shows the pillar\'s sides', Number(await page.inputValue('#inspector input[data-b=sides]')), 6);
  await setField('data-b=sides', '9');
  t.eq('typing sides changes the record', (await rec(pillars[3].uid)).block.sides, 9);
  t.eq('...and the pillar (36 triangles)', (await dumpOf(pillars[3].uid)).tris.length, 36);
  await setField('data-b=sides', '99');
  t.eq('sides are capped at 32', (await rec(pillars[3].uid)).block.sides, 32);
  await setField('data-b=sides', '2.4');
  t.eq('...and at least 3', (await rec(pillars[3].uid)).block.sides, 3);
  await page.screenshot({ path: path.join(dir, 'inspector_pillar.png'), clip: await s.box('#inspector') });

  // ---- 2. texture fit: repeat at a size, separate height, stretch ---------------------------------
  const boxes = await place([
    { name: 'Default box', x: -2400, y: G, z: 2000, block: { sx: 512, sy: 512, sz: 512 } },
    { name: 'Big texture box', x: -1600, y: G, z: 2000, block: { sx: 512, sy: 512, sz: 512, texScale: 2 } },
    { name: 'Tall wall', x: -600, y: G, z: 2000, block: { sx: 600, sy: 2000, sz: 60, texScale: 1, texScaleV: 4 } },
    { name: 'Stretched box', x: 600, y: G, z: 2000, block: { sx: 700, sy: 300, sz: 400, texMode: 'stretch' } },
    { name: 'Explicit defaults', x: 1600, y: G, z: 2000, block: { sx: 512, sy: 512, sz: 512, texScale: 1, sides: 24 } },
    { name: 'Long wall', x: 0, y: G, z: 3200, block: { sx: 6000, sy: 400, sz: 60, texScale: 0.25 } },
    { name: 'Stretched pillar', x: 2600, y: G, z: 2000, block: { shape: PILLAR, sx: 400, sy: 800, sz: 400, texMode: 'stretch' } },
  ]);
  await s.settle(800);
  const [dDef, dBig, dTall, dStr, dExp, dLong, dStrP] = await Promise.all(boxes.map((b) => dumpOf(b.uid)));
  t.eq('default: a 512-unit face shows 2 repeats (64 texels) each way', faceSpan(dDef), { s: 64, t: 64, tris: 2 });
  t.eq('texture size 2: one repeat (32 texels)', faceSpan(dBig), { s: 32, t: 32, tris: 2 });
  t.eq('width 1, height 4: the tall wall repeats 2.3 times across, 2 times up', faceSpan(dTall), { s: 75, t: 62.5, tris: 2 });
  const fz = faceSpan(dStr, 'z'), fx = faceSpan(dStr, 'x'), fy = faceSpan(dStr, 'y');
  t.eq('stretch: every face of the box spans the texture once', [fz.s, fz.t, fx.s, fx.t, fy.s, fy.t], [32, 32, 32, 32, 32, 32]);
  t.check('explicit default settings draw the same as none', same(norm(dDef), norm(dExp)), firstDiff(norm(dDef), norm(dExp)));
  t.eq('the collision does not change with the texture', [dDef.collision.length, dBig.collision.length, dStr.collision.length], [12, 12, 12]);
  // stretched pillar: around once (32 texels in all), from top to bottom once
  {
    const side = dStrP.tris.filter((tr) => Math.max(...tr.v.map((v) => v.y)) - Math.min(...tr.v.map((v) => v.y)) > 700);
    const tSpan = Math.max(...side.map((tr) => Math.max(...tr.v.map((v) => v.t)) - Math.min(...tr.v.map((v) => v.t))));
    const sSum = side.reduce((a, tr) => a + (Math.max(...tr.v.map((v) => v.s)) - Math.min(...tr.v.map((v) => v.s))), 0) / 2;
    t.near('stretched pillar: the texture goes around it once', sSum, 32, 0.6);
    t.near('...and from its top to its bottom once', tSpan, 32, 0.1);
  }
  // a small texture on a long wall: cut into pieces the N64's texture coordinates can hold, in phase
  {
    const all = dLong.tris.flatMap((tr) => tr.v);
    t.check('a long wall with a small texture is cut into pieces', dLong.tris.length > 12, dLong.tris.length);
    t.check('...whose texture coordinates stay in range (s10.5)', all.every((v) => Math.abs(v.s) < 1000 && Math.abs(v.t) < 1000), Math.max(...all.map((v) => Math.abs(v.s))));
    const at = new Map();
    let off = 0, pairs = 0;
    for (const tr of dLong.tris) {
      const n = Math.abs(tr.v[0].z - tr.v[1].z) < 0.5 && Math.abs(tr.v[0].z - tr.v[2].z) < 0.5 ? 'z' : null;
      if (!n) continue;
      for (const v of tr.v) {
        const k = `${Math.round(v.x)},${Math.round(v.y)},${Math.round(v.z)}`;
        if (at.has(k)) { const w = at.get(k); const r = (((v.s - w.s) % 32) + 32) % 32; off = Math.max(off, Math.min(r, 32 - r)); pairs++; } else at.set(k, v);
      }
    }
    t.check('...and the pieces meet in phase (no seam)', pairs > 4 && off < 0.05, { pairs, off });
    const f = faceSpan(dLong);
    t.check('...at a quarter of the size (a repeat every 64 units: 200 texels up a 400-unit wall)', f.t === 200, f);
  }

  // the inspector: Repeat / Stretch, width and height with Keep ratio
  const box0 = boxes[0];
  await selectUid(box0.uid);
  await s.wait(400);
  t.check('the inspector shows Repeat for a block without settings', await page.$eval('#inspector [data-texmode=repeat]', (b) => b.classList.contains('active')));
  await setField('data-tex=u', '2');
  t.eq('W x 2 with Keep ratio: one size for both', [(await rec(box0.uid)).block.texScale, (await rec(box0.uid)).block.texScaleV], [2, undefined]);
  t.eq('...and the box shows it', faceSpan(await dumpOf(box0.uid)), { s: 32, t: 32, tris: 2 });
  await page.click('#inspector [data-texlink]');
  await s.settle(500);
  await setField('data-tex=v', '0.5');
  t.eq('unlinked, H x 0.5 changes only the height', [(await rec(box0.uid)).block.texScale, (await rec(box0.uid)).block.texScaleV], [2, 0.5]);
  t.eq('...and the box shows it', faceSpan(await dumpOf(box0.uid)), { s: 32, t: 128, tris: 2 });
  await page.click('#inspector [data-texmode=stretch]');
  await s.settle(500);
  t.eq('Stretch is saved on the block', (await rec(box0.uid)).block.texMode, 'stretch');
  t.eq('...and the texture spans each face once', faceSpan(await dumpOf(box0.uid)), { s: 32, t: 32, tris: 2 });
  t.check('...the size fields go away while stretched', !(await page.$('#inspector input[data-tex]')));
  await page.screenshot({ path: path.join(dir, 'inspector_texture.png'), clip: await s.box('#inspector') });
  await page.click('#inspector [data-texmode=repeat]');
  await s.settle(500);
  t.eq('back to Repeat keeps the sizes', [(await rec(box0.uid)).block.texMode, (await rec(box0.uid)).block.texScale, (await rec(box0.uid)).block.texScaleV], [undefined, 2, 0.5]);
  await s.eval(() => studio64.editor.select(null));

  // ---- 3. cut-out materials ------------------------------------------------------------------------
  // a grate: opaque grey bars, transparent holes whose colour is green (what shows if they're not holes)
  const grate = await s.eval(async () => {
    const rgba = new Uint8ClampedArray(32 * 32 * 4);
    for (let i = 0; i < 1024; i++) {
      const x = i % 32, y = i >> 5, bar = x % 8 < 3 || y % 8 < 3;
      rgba.set(bar ? [150, 150, 160, 255] : [0, 255, 0, 0], i * 4);
    }
    const solid = new Uint8ClampedArray(32 * 32 * 4).fill(200);
    const a = await studio64.assets.saveMaterial({ name: 'grate', rgba, w: 32, h: 32 });
    const b = await studio64.assets.saveMaterial({ name: 'plain', rgba: solid, w: 32, h: 32 });
    return { a, b, meta: studio64.assets.meta.materials.map((m) => ({ slot: m.slot, cutout: !!m.cutout })) };
  });
  t.log('materials', JSON.stringify(grate));
  t.check('a material with transparent pixels starts as a cut-out, an opaque one does not', grate.meta.find((m) => m.slot === grate.a - 48)?.cutout === true && grate.meta.find((m) => m.slot === grate.b - 48)?.cutout === false, grate.meta);
  await s.until((i) => studio64.engine.M._studio_material_texels(i, 0) !== 0, grate.a, 10000);
  // a red box behind a grate wall, looked at straight on
  const W = { x: 0, z: -2600 };
  const cut = await place([
    { name: 'Red back', x: W.x, y: G, z: W.z + 500, block: { sx: 1400, sy: 900, sz: 100, top: 18, side: 18, color: 0xff2020 } },
    { name: 'Grate wall', x: W.x, y: G, z: W.z, block: { sx: 1000, sy: 700, sz: 40, top: grate.a, side: grate.a } },
    { name: 'Grate glass', x: W.x + 1600, y: G, z: W.z, block: { sx: 400, sy: 400, sz: 40, top: grate.a, side: grate.a, flags: 4 } },
    { name: 'Plain wall', x: W.x - 1600, y: G, z: W.z, block: { sx: 400, sy: 400, sz: 40, top: grate.b, side: grate.b } },
  ]);
  const grateUid = cut[1].uid;
  await s.settle(800);
  let dg = await dumpOf(grateUid);
  t.eq('the cut-out block draws in the alpha layer', layersOf(dg), [LAYER_ALPHA]);
  t.check('...with the texture\'s alpha (G_CC_MODULATERGBA)', dg.materials.filter((m) => m.tex >= 0).every((m) => texAlpha(m.combine[0])), dg.materials.map((m) => m.combine[0].toString(16)));
  t.check('...and its texture has the holes', dg.textures.some((x) => { for (let i = 3; i < x.rgba.length; i += 4) if (x.rgba[i] < 128) return true; return false; }));
  t.eq('a translucent block of it stays translucent', layersOf(await dumpOf(cut[2].uid)), [LAYER_TRANSPARENT]);
  const dp = await dumpOf(cut[3].uid);
  t.eq('an opaque material stays opaque', layersOf(dp), [LAYER_OPAQUE]);
  t.check('...without the texture\'s alpha (G_CC_MODULATERGB)', dp.materials.filter((m) => m.tex >= 0).every((m) => !texAlpha(m.combine[0])), dp.materials.map((m) => m.combine[0].toString(16)));

  // the picture: red shows through the holes; switched off, the holes' green shows instead
  const look = () => s.eval(([x, y, z]) => {
    const ed = studio64.editor;
    ed.anim = null;
    ed.cam.yaw = 0; ed.cam.pitch = 0;
    const d = ed.camDir();
    ed.cam.x = x - d[0] * 900; ed.cam.y = y - d[1] * 900; ed.cam.z = z - d[2] * 900;
    ed.focusDist = 900;
    ed.pushCamera();
  }, [W.x, G + 350, W.z]);
  const colours = async (name) => {
    await look();
    await s.wait(600);
    await page.screenshot({ path: path.join(dir, `${name}.png`), clip: await s.box('#overlay') });
    return s.eval(async () => {
      const c = await studio64.engine.captureFrame(2);
      const g = c.getContext('2d'), w = c.width, h = c.height;
      const px = g.getImageData(Math.round(w * 0.35), Math.round(h * 0.35), Math.round(w * 0.3), Math.round(h * 0.3)).data;
      let red = 0, green = 0, n = 0;
      for (let i = 0; i < px.length; i += 4, n++) {
        if (px[i] > 100 && px[i + 1] < 70 && px[i + 2] < 70) red++;
        if (px[i + 1] > 100 && px[i] < 70 && px[i + 2] < 70) green++;
      }
      return { red: red / n, green: green / n };
    });
  };
  const on = await colours('cutout_on');
  t.check('through the cut-out grate the red box behind shows', on.red > 0.2, on);
  await s.eval((i) => studio64.assets.setMaterial(i, { cutout: false }), grate.a);
  await s.settle(600);
  dg = await dumpOf(grateUid);
  t.eq('switched off, the same block is opaque again (no respawn)', layersOf(dg), [LAYER_OPAQUE]);
  const off = await colours('cutout_off');
  t.check('...and its holes are solid (no red shows through)', off.red < 0.02, off);
  // the inspector's switch for the block's own material
  await selectUid(grateUid);
  await s.wait(400);
  t.check('the inspector offers Cut-out for a custom material', !!(await page.$('#inspector [data-cutout]')) && !(await page.$eval('#inspector [data-cutout]', (c) => c.checked)));
  await page.click('#inspector [data-cutout]');
  await s.until((i) => studio64.assets.meta.materials.find((m) => 48 + m.slot === i)?.cutout === true, grate.a, 8000).catch(() => {});
  await s.settle(600);
  t.eq('ticking it makes the material a cut-out again', layersOf(await dumpOf(grateUid)), [LAYER_ALPHA]);
  await page.screenshot({ path: path.join(dir, 'inspector_cutout.png'), clip: await s.box('#inspector') });
  await selectUid(boxes[0].uid);
  await s.wait(300);
  t.check('a block of game materials has no Cut-out switch', !(await page.$('#inspector [data-cutout]')));
  await s.eval(() => studio64.editor.select(null));

  // ---- 4. the ROM's display lists for it --------------------------------------------------------
  {
    dg = await dumpOf(grateUid);
    const seg = new Segment(0x0E);
    seg.label('lights').bytes(Buffer.alloc(24));
    const mesh = buildMesh(seg, dg, 'cut', 'lights', { single: true });
    const geoSeg = new Segment(0x0E);
    mesh.geo(geoSeg);
    const g = geoSeg.buf.subarray(0, geoSeg.n);
    const layers = [];
    for (let i = 0; i + 8 <= g.length; i += 8) if (g[i] === 0x15) layers.push(g[i + 1]);
    t.eq('the ROM model draws the grate in the alpha layer (TEX_EDGE)', layers, [LAYER_ALPHA]);
    const n64 = dg.textures.map((x) => toN64(x));
    t.check('...with a texture that keeps its transparent texels', n64.some((x) => x.alpha), n64.map((x) => x.fmt));
    const words = [];
    const out = seg.done();
    for (let i = 0; i + 8 <= out.length; i += 4) words.push(out.readUInt32BE(i));
    t.check('...and the texture\'s alpha in its combine mode', words.some((w) => texAlpha(w)));
  }

  // ---- 5. Claude's tools --------------------------------------------------------------------------
  const ai = await s.eval(async () => {
    const ed = studio64.editor;
    const r = await studio64.studio.handle('build', { kind: 'block', where: { x: 2000, z: -1000 }, block: { shape: 'pillar', sides: 6, tex_mode: 'stretch' } });
    const b = r.records[0], built = { ...b.block };
    ed.records().push(b); // (the server commits what the tool built)
    ed.commit({ type: 'add', summary: 'Built a pillar', records: [b] });
    const m = await studio64.studio.handle('modify', { uid: b.uid, set: { block: { tex_mode: 'repeat', tex_scale: 3, tex_scale_v: 1.5 } } });
    const mat = await studio64.studio.handle('asset_material', { material: 'plain', cutout: true });
    const list = await studio64.studio.handle('asset_list', {});
    return { built, modified: { ...m.record.block }, mat, list: list.custom_materials };
  });
  t.log('ai', JSON.stringify(ai));
  t.check('build makes a 6-sided stretched pillar', ai.built.sides === 6 && ai.built.texMode === 'stretch', ai.built);
  t.check('modify sets the texture size', ai.modified.sides === 6 && ai.modified.texMode === undefined && ai.modified.texScale === 3 && ai.modified.texScaleV === 1.5, ai.modified);
  t.check('material_settings makes a material a cut-out, list_assets says so', ai.mat.cutout === true && ai.list.find((m) => m.name === 'plain')?.cutout === true, ai);
  {
    const agentSrc = fs.readFileSync(new URL('../../server/agent.js', import.meta.url), 'utf8');
    const toolsSrc = fs.readFileSync(new URL('../../server/tools/assets.js', import.meta.url), 'utf8');
    t.check('the build and modify tools describe sides, tex_mode, tex_scale, tex_scale_v', ['sides:', 'tex_mode:', 'tex_scale:', 'tex_scale_v:'].every((k) => agentSrc.includes(k)) && (agentSrc.match(/\.\.\.blockLook/g) || []).length === 2);
    t.check('the material_settings tool is there', toolsSrc.includes("tool('material_settings'"));
  }
  await s.eval((i) => studio64.assets.setMaterial(i, { cutout: false }), grate.b);

  // ---- 6. saved: after a reload everything is the same ----------------------------------------------
  const before = { p: (await dumpOf(pillars[3].uid)).tris.length, box: faceSpan(await dumpOf(boxes[2].uid)), str: faceSpan(await dumpOf(boxes[3].uid)) };
  await s.wait(1200);
  await s.reload();
  await page.click('#start').catch(() => {});
  await s.arrive(37, 120000).catch(() => {});
  if (!(await s.eval(() => studio64.engine.areaKey())).startsWith(`c:${levelId}`)) await s.goCustom(levelId);
  await s.wait(1500);
  await s.build();
  await s.until((i) => studio64.assets.meta.materials?.some((m) => 48 + m.slot === i), grate.a, 15000).catch(() => {});
  await s.wait(1500);
  const recs = await s.records();
  const r3 = recs.find((r) => r.uid === pillars[3].uid), rt = recs.find((r) => r.uid === boxes[2].uid), rs = recs.find((r) => r.uid === boxes[3].uid);
  t.check('the fields are saved', r3?.block.sides === 3 && rt?.block.texScaleV === 4 && rs?.block.texMode === 'stretch', { r3: r3?.block, rt: rt?.block, rs: rs?.block });
  const after = { p: (await dumpOf(pillars[3].uid)).tris.length, box: faceSpan(await dumpOf(boxes[2].uid)), str: faceSpan(await dumpOf(boxes[3].uid)) };
  t.eq('after a reload the blocks are built the same', after, before);
  t.eq('after a reload the grate is a cut-out', layersOf(await dumpOf(grateUid)), [LAYER_ALPHA]);
  const proj = await s.export();
  const savedMat = (proj.assets?.materials || proj.meta?.materials || []).find((m) => m.name === 'grate');
  if (savedMat) t.check('the project file has the material\'s cut-out', savedMat.cutout === true, savedMat);

  // ---- 7. the whole ROM export ----------------------------------------------------------------------
  const kit = await fetch(`${URL_BASE}/api/rom/kit`).then((r) => r.json()).catch(() => ({}));
  if (!kit.haveRom) {
    t.log('no ROM on this server: ROM export skipped');
  } else {
    await s.eval(() => studio64.hub.romModal());
    await page.waitForSelector('#rx-go');
    await page.fill('#rx-title', 'Block options');
    await page.click('#rx-go');
    // done, or failed (the button offers to try again, the step line says why)
    await page.waitForFunction(() => !document.querySelector('.rx-done')?.hidden || /Try again/.test(document.querySelector('#rx-go')?.textContent || ''), null, { timeout: 1400000 });
    await page.screenshot({ path: path.join(dir, 'rom_result.png') });
    const failed = await page.$eval('.rx-done', (e) => (e.hidden ? document.querySelector('.rx-step')?.textContent || 'failed' : null));
    t.check('the ROM export finishes', !failed, failed);
    if (!failed) {
      const issues = await page.$$eval('.rx-issue, .rx-issues li', (els) => els.map((e) => e.textContent.trim()));
      t.check('the export reports nothing about the blocks', !issues.some((i) => /block|pillar|texture|material|cut/i.test(i)), issues);
      const rom = Buffer.from(await (await fetch(`${URL_BASE}/api/projects/${s.projectId}/rom/file/Block_options.z64`)).arrayBuffer());
      t.check('a ROM came out', rom.length > 8 << 20 && rom.toString('latin1', 0x01000000, 0x01000004) === 'S64H', rom.length);
      // the grate's texture went in as it is (CI4 with its transparent colour, or RGBA16)
      const n64 = toN64(dg.textures.find((x) => { for (let i = 3; i < x.rgba.length; i += 4) if (x.rgba[i] < 128) return true; return false; }));
      t.check('the ROM holds the grate\'s texture', rom.indexOf(n64.bytes) > 0x01000000);
    }
    await s.eval(() => studio64.hub.close());
  }
});
