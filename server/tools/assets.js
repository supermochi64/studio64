// Claude's tools for the project's assets: place imported 3D models, recolour or
// re-pattern game textures, make skies, and dress Mario. The browser does the
// work (web/js/assets.js registers the rpc methods); placements are ordinary
// records in the area patch, so undo works for them.

export default ({ tool, z, card, rpc: rpc20, commit, text, where, opts, agent }) => {
  // pictures and models take a moment in the browser: a longer wait than the default 20 s
  const rpc = (method, params) => (agent?.turn?.client ? agent.hub.rpc(agent.turn.client, method, params, 60000) : rpc20(method, params));
  return [
  tool('list_assets', 'The project\'s own assets: imported 3D models (ids for place_model, triangle counts, sizes, how often placed), custom block materials, skies and Mario\'s colours.', {},
    card('list_assets', () => 'Checking the imported assets', async () => ({ result: text(await rpc('asset_list', {})) })), opts),

  tool('material_settings', 'Change a custom block material (from list_assets custom_materials): cutout makes its transparent pixels holes in every block that shows it (fences, grates, leaves, windows), in the browser and the exported ROM; false draws them solid again. Materials made from a picture with transparent pixels start as cut-outs.', {
    material: z.union([z.string(), z.number()]).describe('the custom material\'s name or index (48-63)'),
    cutout: z.boolean().optional(),
  }, card('material_settings', (a) => `Changing material ${a.material}`, async (a) => {
    const r = await rpc('asset_material', a);
    return { summary: `${r.name}: ${r.cutout ? 'cut-out' : 'solid'}`, result: text(r) };
  }), opts),

  tool('place_model', 'Place an imported 3D model (from list_assets) in the level, live and saved. mode "prop" for things placed many times (optionally solid and animated), "level" for level geometry (full mesh collision). Place it on the ground with where (like spawn).', {
    model: z.string().describe('model id or name from list_assets'),
    count: z.number().optional(),
    where: where.optional(),
    face: z.union([z.enum(['mario', 'away', 'same']), z.number()]).optional(),
    yaw_deg: z.number().optional(),
    scale: z.number().optional().describe('1 = the size it was imported at'),
    mode: z.enum(['prop', 'level']).optional(),
    collision: z.boolean().optional().describe('solid (default true)'),
    animation: z.enum(['none', 'spin', 'bob', 'spin_bob', 'sway', 'pulse']).optional(),
    speed: z.number().optional().describe('animation speed, 1 = normal'),
  }, card('place_model', (a) => `Placing ${a.count > 1 ? `${a.count} × ` : ''}${a.model}`, async (a) => {
    const r = await rpc('asset_place', a);
    const name = r.records[0]?.name || a.model;
    const summary = `Placed ${r.records.length > 1 ? `${r.records.length} × ` : ''}${name}`;
    const change = commit('spawn', r, summary, { objects: r.records, remote: { spawn: r.records } });
    return { summary, result: text({ placed: r.records.map((x) => ({ uid: x.uid, x: x.x, y: x.y, z: x.z })), change_id: change.id }) };
  }), opts),

  tool('create_model', 'Create a new 3D model by designing the mesh yourself -- vertex positions and triangles, like food, furniture, a simple prop or creature -- and add it to this project\'s own assets (then place it with place_model, same as anything from list_assets). One or more parts, each its own flat position/triangle/colour arrays: good for a part per material or colour (a body and separate eyes, a cake and its cherry, ...). Units are metres (1 = 1m; Mario is about 1.6m tall, so a hand-sized object is around 0.1-0.3). Y is up; put the model\'s base near y=0, it is stood on the ground on placement regardless. Triangles use the right-hand rule (counter-clockwise looking at the face from outside, like glTF/OpenGL) -- get that backwards and a face is invisible from outside, visible from inside.', {
    name: z.string().describe('model name'),
    parts: z.array(z.object({
      positions: z.array(z.number()).describe('flat x,y,z,x,y,z,... in metres, at least 3 vertices'),
      indices: z.array(z.number().int()).describe('flat triangle list, 3 per triangle, indices into this part\'s positions'),
      normals: z.array(z.number()).optional().describe('flat x,y,z,... one per vertex; smooth normals are computed if omitted (fine for most shapes)'),
      colors: z.array(z.number()).optional().describe('flat r,g,b (or r,g,b,a) 0..1 per vertex, for a gradient or pattern; overrides color'),
      color: z.string().optional().describe('#rrggbb for this whole part, used where colors is not given (default a light grey)'),
    })).min(1).max(64).describe('up to 64 parts'),
    use: z.enum(['prop', 'level']).optional().describe('prop (default): placed many times, can be solid and animated. level: level geometry, full-mesh collision'),
    height: z.number().optional().describe('target height in game units (Mario is 160); default: the mesh\'s own size × 100 (metres -> game units)'),
    lighting: z.enum(['baked', 'flat']).optional().describe('baked (default): shaded like the game, from the normals. flat: exact vertex colours, unshaded'),
  }, card('create_model', (a) => `Creating ${a.name}`, async (a) => {
    const r = await rpc('asset_generate', a);
    return { summary: `Created ${r.name} (${r.tris} triangle${r.tris === 1 ? '' : 's'})`, result: text({ id: r.id, name: r.name, tris: r.tris, size: r.size }) };
  }), opts),

  tool('search_textures', 'Search the game\'s textures (level, object, Mario, HUD) by name or group; here=true lists only textures drawn in the current level (best for "the grass here": names are mostly numbers, so look at the returned numbered picture to find the right one). Returns paths for edit_textures.', {
    query: z.string().optional().describe('e.g. "grass", "mario", "brick", "coin"'),
    group: z.string().optional().describe('e.g. "Mario", "Objects", "Bob-omb Battlefield", "Level textures: grass"'),
    here: z.boolean().optional(),
    limit: z.number().optional(),
  }, card('search_textures', (a) => `Looking for textures${a.query ? ` “${a.query}”` : ''}`, async (a) => {
    // names are mostly numbers: a numbered picture of the matches (the original pixels) shows which is which
    const r = await rpc('texture_search', a);
    const content = [];
    if (r.sheet) content.push({ type: 'image', data: r.sheet.split(',')[1], mimeType: 'image/jpeg' });
    content.push({ type: 'text', text: JSON.stringify({ textures: r.textures, note: r.sheet ? 'The picture shows the original pixels of each texture, numbered like "n".' : undefined }) });
    return { result: { content } };
  }), opts),

  tool('edit_textures', 'Change game textures for this project (they change everywhere the game uses them): recolour (hue shift, saturation, brightness, contrast, tint, colorize = paint everything in one hue keeping the shading, invert) or replace with a generated pattern (solid, noise, checker, stripes, bricks, tiles, gradient, dots, wood, grass, stone in two colours), or reset to the original. Pick textures by paths from search_textures, or by query / here.', {
    paths: z.array(z.string()).optional(),
    query: z.string().optional(),
    here: z.boolean().optional().describe('with query: only textures drawn in this level'),
    recolor: z.object({
      hue: z.number().optional().describe('degrees, -180..180'), saturation: z.number().optional().describe('factor, 1 = same'),
      brightness: z.number().optional(), contrast: z.number().optional(), tint: z.string().optional().describe('#rrggbb'),
      tint_amount: z.number().optional().describe('0..1'), colorize: z.string().optional().describe('#rrggbb'), invert: z.boolean().optional(),
    }).optional(),
    pattern: z.object({
      kind: z.enum(['solid', 'noise', 'checker', 'stripes', 'bricks', 'tiles', 'gradient', 'dots', 'wood', 'grass', 'stone']),
      a: z.string().optional().describe('#rrggbb'), b: z.string().optional(), scale: z.number().optional(), seed: z.number().optional(),
    }).optional(),
    reset: z.boolean().optional(),
    limit: z.number().optional(),
  }, card('edit_textures', (a) => (a.reset ? 'Restoring textures' : a.pattern ? `Painting ${a.pattern.kind} textures` : 'Recolouring textures'), async (a) => {
    const r = await rpc('texture_edit', a);
    return { summary: `${a.reset ? 'Restored' : 'Changed'} ${r.changed.length} texture${r.changed.length === 1 ? '' : 's'}`, result: text(r) };
  }), opts),

  tool('set_skybox', 'Give this level (or every level) a new sky, generated from colours: a vertical gradient (top, horizon, bottom), clouds, sun, stars and a mountain silhouette. Only levels with a skybox show it (outdoor and custom levels).', {
    area: z.enum(['here', 'all']).optional(),
    top: z.string().optional(), horizon: z.string().optional(), bottom: z.string().optional(),
    clouds: z.number().optional().describe('0..1.5'), cloud_color: z.string().optional(),
    sun: z.boolean().optional(), sun_color: z.string().optional(),
    stars: z.number().optional().describe('0..1'), mountains: z.number().optional().describe('0..1.5'), mountain_color: z.string().optional(),
    hd: z.boolean().optional().describe('sharper than N64'), name: z.string().optional(), seed: z.number().optional(),
  }, card('set_skybox', () => 'Painting a new sky', async (a) => ({ summary: 'New sky', result: text(await rpc('sky_generate', a)) })), opts),

  tool('clear_skybox', 'Remove the custom sky of this level (area "here") or the one for all levels ("all").', {
    area: z.enum(['here', 'all']).optional(),
  }, card('clear_skybox', () => 'Restoring the sky', async (a) => ({ summary: 'Sky restored', result: text(await rpc('sky_clear', a)) })), opts),

  tool('set_mario_colors', 'Change Mario\'s colours for this project: a preset (mario, luigi, wario, waluigi, fire, ice, classic, gold, shadow, builder, doctor, pink) and/or single parts as #rrggbb (overalls, shirt, gloves, shoes, skin, hair, cap).', {
    preset: z.string().optional(),
    colors: z.object({
      overalls: z.string().optional(), shirt: z.string().optional(), gloves: z.string().optional(), shoes: z.string().optional(),
      skin: z.string().optional(), hair: z.string().optional(), cap: z.string().optional(),
    }).optional(),
  }, card('set_mario_colors', (a) => (a.preset ? `Dressing Mario as ${a.preset}` : 'Recolouring Mario'), async (a) => ({ summary: 'Mario recoloured', result: text(await rpc('mario_colors', a)) })), opts),

  tool('set_mario_lighting', 'How Mario\'s model is lit, for this project (also in the exported ROM): preset game (the normal look), beta (the harsh, high-contrast shading of the 1995-96 pre-release footage: dark shadow sides, light from the side) or soft (flat); and/or harshness 0-100 per group (50 = the game\'s; higher = darker shadow side, 100 black; lower = flatter): skin (face & hair), clothes (cap, shirt, overalls), hands (gloves & shoes); direction: degrees the light turns around Mario (0 = the game\'s, from the upper right; 90 from the right, -90 from the left, 180 from behind).', {
    preset: z.enum(['game', 'beta', 'soft']).optional(),
    skin: z.number().optional(), clothes: z.number().optional(), hands: z.number().optional(),
    direction: z.number().optional(),
  }, card('set_mario_lighting', (a) => (a.preset ? `Giving Mario ${a.preset} lighting` : 'Relighting Mario'), async (a) => ({ summary: 'Mario relit', result: text(await rpc('mario_lighting', a)) })), opts),

  tool('set_object_lighting', 'How the game\'s objects are lit (enemies, NPCs, items, platforms; not Mario: set_mario_lighting), for the whole project (also in the exported ROM): preset game (the normal look), beta (the harsh pre-release shading, light from the side), soft (flat) or sun (follow each area\'s sun from set_environment light); and/or style game (each model\'s own light direction) / beta (from the side) / sun, and shadow 0-100 (how dark their shadow side is: 50 = the game\'s, 100 black, lower flatter).', {
    preset: z.enum(['game', 'beta', 'soft', 'sun']).optional(),
    style: z.enum(['game', 'beta', 'sun']).optional(),
    shadow: z.number().optional(),
  }, card('set_object_lighting', (a) => (a.preset ? `Giving objects ${a.preset} lighting` : 'Relighting objects'), async (a) => ({ summary: 'Objects relit', result: text(await rpc('object_lighting', a)) })), opts),
];
};
