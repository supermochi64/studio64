// Studio 64: how the game's own objects are lit (issue #15) — everything but Mario, who has his
// own look (mario_look.c): Goombas, Bob-ombs, Toads, doors, platforms...
//
// The game's models set a light group per material (Lights1: an ambient colour, then one
// directional light with its colour and its direction in the camera's view). The groups are
// found through the display lists of the objects that are in the area (their graph nodes); each
// one is rewritten from its own original bytes:
//   ambient = original ambient * amb / 128 (* the area's ambient in sun mode)
//   diffuse = original diffuse * dif / 256 (* the sun's colour in sun mode)
//   direction: the model's own, a fixed one (beta: from the side) or the area's sun turned into
//   the camera's view every frame.
// amb 128, dif 256 with the models' own directions writes the original bytes back.
//
// The originals are kept in a table with what was written, so the game's look comes back exactly,
// and memory that is no longer ours (an N64 segment loaded again for another level) is never
// written: an entry is only restored or rewritten while it still holds what we put there. Every
// area load restores the table and builds it again from the objects there.
//
// Some models point their lights into vertices or a texture (the decomp's "malformed lights":
// Amp, Bully, Koopa); a group that isn't laid out as Lights1 or overlaps the model's vertices or
// textures is left alone.
//
// The same code runs in the web build and in the exported ROM (server/romexport: one of base.js
// ENGINE_MODULES; s64_mario.c applies the hack's info block with it).
#include <ultra64.h>
#include <string.h>
#include <math.h>
#include <emscripten.h>

#include "sm64.h"
#include "types.h"
#include "model_ids.h"
#include "object_constants.h"
#include "engine/graph_node.h"
#include "engine/math_util.h"
#include "game/area.h"
#include "game/memory.h"
#include "game/object_list_processor.h"
#include "studio.h"

#define MAX_LIGHTS 512
#define SEEN_SLOTS 512 // graph nodes already walked (a power of two)
#define MAX_CANDIDATES 96
#define MAX_RANGES 160

#define STYLE_GAME 0  // the game's own bytes
#define STYLE_OWN 1   // shading changed, each model's own light direction
#define STYLE_FIXED 2 // one direction for all (the beta's light from the side)
#define STYLE_SUN 3   // the area's sun: its direction in the world, its colour, the area's ambient

struct ObjLight {
    u8 *ram;
    u8 orig[9];  // ambient rgb, diffuse rgb, direction xyz as the game has them
    u8 cur[9];   // what was written last
    u8 patched;  // the memory holds cur
    u8 mario;    // Mario's (or not a light group after all): never touched
};

static struct ObjLight sLights[MAX_LIGHTS];
static s32 sLightCount;
static struct GraphNode *sSeen[SEEN_SLOTS];
static s32 sStyle, sAmb = 128, sDif = 256;
static s8 sDir[3] = { 0x28, 0x28, 0x28 };
static s32 sDirty;    // walk the area's objects again (an area was loaded, the setting was off)
static s32 sChanged;  // the setting changed: write every group again
static u8 sSunKey[9]; // the sun's direction and colours last written (sun mode)
static struct GraphNodeCamera *sCamNode;
static struct Area *sCamArea;

#define GFX_OP(c) ((u32) ((c)->words.w0 >> 24) & 0xFF)

// ---- finding the light groups -------------------------------------------------------------

struct Range {
    uintptr_t a, b;
};

struct Walk {
    uintptr_t amb, dir;                // the groups' parts the list loaded last (RAM addresses)
    uintptr_t timg;                    // the last texture image set
    s32 timgSiz;
    uintptr_t cand[MAX_CANDIDATES];    // light groups found (start of the ambient)
    s32 candCount;
    struct Range ranges[MAX_RANGES];   // vertices and textures the lists load
    s32 rangeCount;
};

static void add_range(struct Walk *w, uintptr_t a, uintptr_t len) {
    if (w->rangeCount < MAX_RANGES && len > 0) {
        w->ranges[w->rangeCount].a = a;
        w->ranges[w->rangeCount].b = a + len;
        w->rangeCount++;
    }
}

static void add_candidate(struct Walk *w) {
    s32 i;
    if (w->amb == 0 || w->dir != w->amb + 8) {
        return; // only whole Lights1 (the ambient, the light right after it)
    }
    for (i = 0; i < w->candCount; i++) {
        if (w->cand[i] == w->amb) return;
    }
    if (w->candCount < MAX_CANDIDATES) {
        w->cand[w->candCount++] = w->amb;
    }
}

static void walk_dl(struct Walk *w, const Gfx *dl, s32 depth) {
    const Gfx *g;
    s32 n;
    if (dl == NULL || depth > 8) {
        return;
    }
    g = (const Gfx *) segmented_to_virtual((void *) dl);
    for (n = 0; n < 4000; n++, g++) {
        u32 op = GFX_OP(g);
        if (op == G_MOVEMEM) {
            // gsSPLight(l, n): index G_MV_LIGHT, offset (n + 1) * 24: 48 the light, 72 the ambient (one light)
            if ((g->words.w0 & 0xFF) == G_MV_LIGHT) {
                u32 ofs = ((g->words.w0 >> 8) & 0xFF) * 8;
                uintptr_t at = (uintptr_t) segmented_to_virtual((void *) g->words.w1);
                if (ofs == 48) {
                    w->dir = at;
                    add_candidate(w);
                } else if (ofs == 72) {
                    w->amb = at;
                    add_candidate(w);
                }
            }
        } else if (op == G_VTX) {
            u32 count = (g->words.w0 >> 12) & 0xFF;
            add_range(w, (uintptr_t) segmented_to_virtual((void *) g->words.w1), count * sizeof(Vtx));
        } else if (op == G_SETTIMG) {
            w->timg = (uintptr_t) segmented_to_virtual((void *) g->words.w1);
            w->timgSiz = (g->words.w0 >> 19) & 3;
            add_range(w, w->timg, 8); // (at least its start, whatever loads it)
        } else if (op == G_LOADBLOCK && w->timg != 0) {
            u32 texels = ((g->words.w1 >> 12) & 0xFFF) + 1;
            add_range(w, w->timg, (texels << w->timgSiz) >> 1);
        } else if (op == G_LOADTILE && w->timg != 0) {
            add_range(w, w->timg, 4096); // (a tile of a bigger picture: its size isn't here)
        } else if (op == G_DL) {
            walk_dl(w, (const Gfx *) g->words.w1, depth + 1);
            if (((g->words.w0 >> 16) & 0xFF) == G_DL_NOPUSH) break;
        } else if (op == G_ENDDL) {
            break;
        }
    }
}

static void walk_node(struct Walk *w, struct GraphNode *node, s32 depth) {
    struct GraphNode *n = node;
    s32 guard = 0;
    if (node == NULL || depth > 32) {
        return;
    }
    do {
        switch (n->type) {
            case GRAPH_NODE_TYPE_DISPLAY_LIST:
            case GRAPH_NODE_TYPE_TRANSLATION_ROTATION:
            case GRAPH_NODE_TYPE_TRANSLATION:
            case GRAPH_NODE_TYPE_ROTATION:
            case GRAPH_NODE_TYPE_ANIMATED_PART:
            case GRAPH_NODE_TYPE_BILLBOARD:
            case GRAPH_NODE_TYPE_SCALE:
                // (all of them have the display list right after the node)
                walk_dl(w, (const Gfx *) ((struct GraphNodeDisplayList *) n)->displayList, 0);
                break;
        }
        if (n->children != NULL) {
            walk_node(w, n->children, depth + 1);
        }
        n = n->next;
    } while (n != NULL && n != node && ++guard < 512);
}

// A group laid out as the game's Lights1: each colour twice (col, colc).
static s32 lights_valid(const u8 *l) {
    return l[0] == l[4] && l[1] == l[5] && l[2] == l[6] && l[8] == l[12] && l[9] == l[13] && l[10] == l[14];
}

static s32 owns(const struct ObjLight *e) {
    const u8 *l = e->ram;
    return l[0] == e->cur[0] && l[1] == e->cur[1] && l[2] == e->cur[2] && l[8] == e->cur[3] && l[9] == e->cur[4]
           && l[10] == e->cur[5] && l[16] == e->cur[6] && l[17] == e->cur[7] && l[18] == e->cur[8];
}

static void write_bytes(struct ObjLight *e, const u8 *v) {
    u8 *l = e->ram;
    l[0] = l[4] = v[0];
    l[1] = l[5] = v[1];
    l[2] = l[6] = v[2];
    l[8] = l[12] = v[3];
    l[9] = l[13] = v[4];
    l[10] = l[14] = v[5];
    l[16] = v[6];
    l[17] = v[7];
    l[18] = v[8];
    memcpy(e->cur, v, 9);
}

static void restore(struct ObjLight *e) {
    if (e->patched && owns(e)) {
        write_bytes(e, e->orig);
    }
    e->patched = FALSE;
}

static s32 seen(struct GraphNode *node, s32 mark) {
    u32 h = (u32) (((uintptr_t) node >> 3) * 2654435761u) & (SEEN_SLOTS - 1);
    s32 k;
    for (k = 0; k < SEEN_SLOTS; k++, h = (h + 1) & (SEEN_SLOTS - 1)) {
        if (sSeen[h] == node) return TRUE;
        if (sSeen[h] == NULL) {
            if (mark) sSeen[h] = node;
            return FALSE;
        }
    }
    return TRUE; // (full: treat everything as seen)
}

// Walk a model and put the light groups it has into the table (`mario`: they are Mario's).
static void add_model(struct GraphNode *node, s32 mario) {
    static struct Walk w; // (big: not on the N64's stack)
    s32 i, j, k;
    if (node == NULL || seen(node, TRUE)) {
        return;
    }
    memset(&w, 0, sizeof(w));
    walk_node(&w, node, 0);
    for (i = 0; i < w.candCount; i++) {
        uintptr_t a = w.cand[i];
        u8 *l = (u8 *) a;
        s32 bad = !lights_valid(l);
        for (j = 0; j < w.rangeCount && !bad; j++) {
            bad = a < w.ranges[j].b && a + 24 > w.ranges[j].a; // a light in vertices or a texture
        }
        for (k = 0; k < sLightCount && sLights[k].ram != l; k++) {
        }
        if (k < sLightCount) {
            if (mario && !sLights[k].mario) {
                restore(&sLights[k]); // (Mario's after all: back to the game's, his own look decides)
                sLights[k].mario = TRUE;
            }
            continue;
        }
        if (sLightCount >= MAX_LIGHTS) {
            return;
        }
        sLights[k].ram = l;
        sLights[k].orig[0] = l[0]; sLights[k].orig[1] = l[1]; sLights[k].orig[2] = l[2];
        sLights[k].orig[3] = l[8]; sLights[k].orig[4] = l[9]; sLights[k].orig[5] = l[10];
        sLights[k].orig[6] = l[16]; sLights[k].orig[7] = l[17]; sLights[k].orig[8] = l[18];
        sLights[k].patched = FALSE;
        sLights[k].mario = (u8) (mario || bad);
        sLightCount++;
    }
}

// ---- writing them ---------------------------------------------------------------------------

static u8 scale(s32 c, s32 num, s32 den, f32 k) {
    s32 v = (s32) ((f32) (c * num / den) * k + 0.5f);
    return (u8) (v < 0 ? 0 : v > 255 ? 255 : v);
}

// the sun's direction in the camera's view (from the area's camera node, as it was last drawn)
static s32 sun_dir(s8 out[3]) {
    struct GraphNodeCamera *c;
    f32 f[3], r[3], u[3], len;
    if (gCurrentArea == NULL || gCurrentArea->unk04 == NULL) {
        return FALSE;
    }
    if (sCamArea != gCurrentArea) {
        // the camera node: under the root (screen area, projection...), a few levels down
        struct GraphNode *stack[64];
        s32 sp = 0, guard = 0;
        sCamArea = gCurrentArea;
        sCamNode = NULL;
        stack[sp++] = &gCurrentArea->unk04->node;
        while (sp > 0 && sCamNode == NULL && guard++ < 400) {
            struct GraphNode *first = stack[--sp], *n = first;
            s32 g2 = 0;
            do {
                if (n->type == GRAPH_NODE_TYPE_CAMERA) {
                    sCamNode = (struct GraphNodeCamera *) n;
                    break;
                }
                if (n->children != NULL && sp < 64 && n->type != GRAPH_NODE_TYPE_OBJECT_PARENT) {
                    stack[sp++] = n->children;
                }
                n = n->next;
            } while (n != NULL && n != first && ++g2 < 256);
        }
    }
    c = sCamNode;
    if (c == NULL) {
        return FALSE;
    }
    f[0] = c->focus[0] - c->pos[0];
    f[1] = c->focus[1] - c->pos[1];
    f[2] = c->focus[2] - c->pos[2];
    len = sqrtf(f[0] * f[0] + f[1] * f[1] + f[2] * f[2]);
    if (len < 1e-3f) {
        return FALSE;
    }
    f[0] /= len; f[1] /= len; f[2] /= len;
    // right = forward x up, up = right x forward (the look-at matrix without its roll)
    r[0] = -f[2]; r[1] = 0.0f; r[2] = f[0];
    len = sqrtf(r[0] * r[0] + r[2] * r[2]);
    if (len < 1e-3f) {
        r[0] = 1.0f; r[2] = 0.0f;
    } else {
        r[0] /= len; r[2] /= len;
    }
    u[0] = r[1] * f[2] - r[2] * f[1];
    u[1] = r[2] * f[0] - r[0] * f[2];
    u[2] = r[0] * f[1] - r[1] * f[0];
    {
        const f32 *s = gStudioSunDir;
        f32 x = s[0] * r[0] + s[1] * r[1] + s[2] * r[2];
        f32 y = s[0] * u[0] + s[1] * u[1] + s[2] * u[2];
        f32 z = -(s[0] * f[0] + s[1] * f[1] + s[2] * f[2]);
        const f32 m = 69.0f; // (as long as the game's 40, 40, 40)
        out[0] = (s8) (x * m);
        out[1] = (s8) (y * m);
        out[2] = (s8) (z * m);
    }
    return TRUE;
}

static void apply(struct ObjLight *e, const s8 *dir, const f32 *kd, f32 ka) {
    u8 v[9];
    s32 c;
    if (e->mario) {
        return;
    }
    if (e->patched && !owns(e)) {
        // not ours any more (a level loaded its data here again): what is there now is the original
        e->patched = FALSE;
        if (!lights_valid(e->ram)) {
            e->mario = TRUE;
            return;
        }
        e->orig[0] = e->ram[0]; e->orig[1] = e->ram[1]; e->orig[2] = e->ram[2];
        e->orig[3] = e->ram[8]; e->orig[4] = e->ram[9]; e->orig[5] = e->ram[10];
        e->orig[6] = e->ram[16]; e->orig[7] = e->ram[17]; e->orig[8] = e->ram[18];
    }
    if (sStyle == STYLE_GAME) {
        restore(e);
        return;
    }
    for (c = 0; c < 3; c++) {
        v[c] = scale(e->orig[c], sAmb, 128, ka);
        v[3 + c] = scale(e->orig[3 + c], sDif, 256, kd[c]);
        v[6 + c] = dir != NULL ? (u8) dir[c] : e->orig[6 + c];
    }
    write_bytes(e, v);
    e->patched = TRUE;
}

static void apply_from(s32 first) {
    s8 dir[3];
    const s8 *d = NULL;
    f32 kd[3] = { 1.0f, 1.0f, 1.0f }, ka = 1.0f;
    s32 i;
    if (sStyle == STYLE_FIXED) {
        d = sDir;
    } else if (sStyle == STYLE_SUN) {
        if (sun_dir(dir)) d = dir;
        for (i = 0; i < 3; i++) kd[i] = gStudioSunColor[i];
        ka = gStudioAmbient / 0.42f;
    }
    for (i = first; i < sLightCount; i++) {
        apply(&sLights[i], d, kd, ka);
    }
}

static void restore_all(void) {
    s32 i;
    for (i = 0; i < sLightCount; i++) {
        restore(&sLights[i]);
    }
}

// The objects there now whose models weren't walked yet (Mario's first, so they stay his).
static void add_objects(void) {
    s32 i;
    add_model(gLoadedGraphNodes[MODEL_MARIO], TRUE);
    add_model(gLoadedGraphNodes[MODEL_MARIOS_CAP], TRUE);
    add_model(gLoadedGraphNodes[MODEL_MARIOS_METAL_CAP], TRUE);
    add_model(gLoadedGraphNodes[MODEL_MARIOS_WING_CAP], TRUE);
    add_model(gLoadedGraphNodes[MODEL_MARIOS_WINGED_METAL_CAP], TRUE);
    if (gMarioObject != NULL) {
        add_model(gMarioObject->header.gfx.sharedChild, TRUE);
    }
    for (i = 0; i < OBJECT_POOL_CAPACITY; i++) {
        struct Object *o = &gObjectPool[i];
        if ((o->activeFlags & ACTIVE_FLAG_ACTIVE) && o->header.gfx.sharedChild != NULL
            && !seen(o->header.gfx.sharedChild, FALSE)) {
            add_model(o->header.gfx.sharedChild, FALSE);
        }
    }
}

static void rescan(void) {
    restore_all();
    sLightCount = 0;
    memset(sSeen, 0, sizeof(sSeen));
    sDirty = FALSE;
    sChanged = FALSE;
    if (sStyle != STYLE_GAME) {
        add_objects();
        apply_from(0);
    }
}

// ---- the engine's hooks and the page's calls ------------------------------------------------

// In a level with Mario (not the file select, the act selector or the title: their objects stay as they are).
static s32 in_level(void) {
    return gCurrentArea != NULL && gLoadedGraphNodes[MODEL_MARIO] != NULL && gMarioObject != NULL
           && (gMarioObject->activeFlags & ACTIVE_FLAG_ACTIVE);
}

// An area was loaded (its objects are there): the table is built again from them.
void studio_object_light_area(void) {
    sCamArea = NULL;
    sDirty = TRUE;
    if (in_level()) {
        rescan();
    }
}

// Every frame: objects with models not seen yet, the sun's direction as the camera turns.
void studio_object_light_frame(void) {
    s32 n;
    if (!in_level()) {
        return;
    }
    if (sDirty) {
        rescan();
        return;
    }
    if (sChanged) {
        sChanged = FALSE;
        if (sStyle == STYLE_GAME) {
            restore_all();
            sLightCount = 0;
            memset(sSeen, 0, sizeof(sSeen));
            return;
        }
        apply_from(0);
    }
    if (sStyle == STYLE_GAME) {
        return;
    }
    n = sLightCount;
    add_objects();
    if (sLightCount > n) {
        apply_from(n);
    }
    if (sStyle == STYLE_SUN) {
        s8 d[3];
        u8 key[9];
        s32 c;
        if (!sun_dir(d)) d[0] = d[1] = d[2] = 0;
        for (c = 0; c < 3; c++) {
            key[c] = (u8) d[c];
            key[3 + c] = (u8) (gStudioSunColor[c] * 255.0f);
        }
        key[6] = (u8) (gStudioAmbient * 255.0f);
        key[7] = key[8] = 0;
        if (memcmp(key, sSunKey, 9) != 0) {
            memcpy(sSunKey, key, 9);
            apply_from(0);
        }
    }
}

// How the game's objects are lit: style 0 the game's look (everything else is ignored), 1 the models'
// own light directions, 2 the light from (dx, dy, dz) in the camera's view, 3 the area's sun; their
// shadow side is the original ambient * amb / 128, their lit side the original diffuse * dif / 256.
EMSCRIPTEN_KEEPALIVE void studio_object_light(s32 style, s32 amb, s32 dif, s32 dx, s32 dy, s32 dz) {
    s32 was = sStyle;
    sStyle = style < 0 || style > STYLE_SUN ? STYLE_GAME : style;
    sAmb = amb < 0 ? 0 : amb > 512 ? 512 : amb;
    sDif = dif < 0 ? 0 : dif > 512 ? 512 : dif;
    sDir[0] = (s8) (dx < -127 ? -127 : dx > 127 ? 127 : dx);
    sDir[1] = (s8) (dy < -127 ? -127 : dy > 127 ? 127 : dy);
    sDir[2] = (s8) (dz < -127 ? -127 : dz > 127 ? 127 : dz);
    if (sStyle != STYLE_GAME && sAmb == 128 && sDif == 256 && sStyle == STYLE_OWN) {
        sStyle = STYLE_GAME; // (the same as the game's)
    }
    memset(sSunKey, 0, sizeof(sSunKey));
    if (was == STYLE_GAME && sStyle != STYLE_GAME) {
        sDirty = TRUE; // nothing was walked while it was off
    } else {
        sChanged = TRUE;
    }
    studio_object_light_frame(); // (at once when a level is there: the editor previews live)
}

// For tests: how many light groups of objects are in the table (and changed now: what = 1;
// Mario's and left-alone ones: what = 2).
EMSCRIPTEN_KEEPALIVE s32 studio_object_light_count(s32 what) {
    s32 i, n = 0;
    for (i = 0; i < sLightCount; i++) {
        if (what == 0 ? !sLights[i].mario : what == 1 ? sLights[i].patched : sLights[i].mario) n++;
    }
    return n;
}

// For tests: byte k (0-23) of the group-th light group in the model's display lists as it is now,
// or -1. k = 24 + k2: byte k2 of the game's own group (as the table keeps it, else as it is now).
EMSCRIPTEN_KEEPALIVE s32 studio_object_light_byte(s32 model, s32 group, s32 k) {
    static struct Walk w;
    s32 i;
    u8 *l;
    if (model < 0 || model > 255 || gLoadedGraphNodes[model] == NULL || k < 0 || k >= 48) {
        return -1;
    }
    memset(&w, 0, sizeof(w));
    walk_node(&w, gLoadedGraphNodes[model], 0);
    if (group < 0 || group >= w.candCount) {
        return -1;
    }
    l = (u8 *) w.cand[group];
    if (k < 24) {
        return l[k];
    }
    k -= 24;
    for (i = 0; i < sLightCount; i++) {
        if (sLights[i].ram == l && sLights[i].patched) {
            static const s8 at[24] = { 0, 1, 2, -1, 0, 1, 2, -1, 3, 4, 5, -1, 3, 4, 5, -1, 6, 7, 8, -1, -1, -1, -1, -1 };
            return at[k] >= 0 ? sLights[i].orig[(s32) at[k]] : l[k];
        }
    }
    return l[k];
}
