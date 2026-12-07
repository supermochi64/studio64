// How the game's own objects are lit (issue #15): everything but Mario (he has his own lighting,
// mario_look.js) — enemies, NPCs, items, doors, platforms. One setting for the whole
// project, like Mario's look; "Area sun" makes it follow each area's own sun (World → Light).
// Shared by the page (assets.js applies it to the engine), the ROM export (server/romexport/rom.js
// writes the same numbers into the info block) and Claude's tool (server/tools/assets.js).
//
// The engine rewrites the objects' light groups (engine/src/studio/object_light.c): the shadow side
// is the model's own ambient times amb/128, the lit side its own diffuse times dif/256. "Shadows"
// (0-100, the game 50) is the same harshness as Mario's sliders: up from 50 the shadow side gets
// darker (black at 100) and the lit side a little brighter; down from 50 the shading flattens.
import { harshness, lightDir, MARIO_LIGHT_PRESETS } from './mario_look.js';

// where the light comes from
export const OBJECT_LIGHT_STYLES = [
  ['game', 'Each object\'s own', 'The game\'s: each model\'s own light direction (from the upper right of the camera)'],
  ['beta', 'From the side', 'The beta\'s light from one side (the same as Mario\'s Beta lighting)'],
  ['sun', 'The area\'s sun', 'The sun of the area (World → Light): its direction in the world, its colour, the ambient'],
];

export const GAME_OBJECT_LIGHT = { style: 'game', shadow: 50 };

export const OBJECT_LIGHT_PRESETS = {
  game: { name: 'Game', light: { ...GAME_OBJECT_LIGHT } },
  beta: { name: 'Beta', light: { style: 'beta', shadow: 80 } },
  soft: { name: 'Soft', light: { style: 'game', shadow: 25 } },
  sun: { name: 'Area sun', light: { style: 'sun', shadow: 50 } },
};

const ENGINE_STYLE = { game: 1, beta: 2, sun: 3 };

// A setting with every value in range (missing ones: the game's).
export function cleanObjectLight(light) {
  const l = light && typeof light === 'object' ? light : {};
  const shadow = Number(l.shadow);
  return {
    style: ENGINE_STYLE[l.style] ? l.style : 'game',
    shadow: Number.isFinite(shadow) ? Math.round(Math.max(0, Math.min(100, shadow))) : 50,
  };
}

export const isGameObjectLight = (light) => { const l = cleanObjectLight(light); return l.style === 'game' && l.shadow === 50; };

// What the engine (or the ROM) needs: style (0 the game's look, 1 the models' own directions, 2 a fixed
// direction, 3 the area's sun), amb, dif and the fixed direction (signed bytes in the camera's view).
export function objectLightTable(light) {
  const l = cleanObjectLight(light);
  if (isGameObjectLight(l)) return { style: 0, amb: 128, dif: 256, dir: [0, 0, 0], game: true };
  const { amb, dif } = harshness(l.shadow);
  const dir = l.style === 'beta' ? lightDir(MARIO_LIGHT_PRESETS.beta.light.dir) || [0x28, 0x28, 0x28] : [0, 0, 0];
  return { style: ENGINE_STYLE[l.style], amb, dif, dir, game: false };
}

// The info block's 8 bytes (s64_hack.h, 0xE40): style, direction x y z, amb, dif (all zero: the game's).
export function objectLightBytes(light) {
  const out = new Uint8Array(8);
  const t = objectLightTable(light);
  if (t.game) return out;
  const v = new DataView(out.buffer);
  v.setUint8(0, t.style);
  t.dir.forEach((d, k) => v.setInt8(1 + k, d));
  v.setInt16(4, t.amb);
  v.setInt16(6, t.dif);
  return out;
}
