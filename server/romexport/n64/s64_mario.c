// Mario's look in the ROM: the colours and the lighting of his parts the project set (info block
// marioLook, written by rom.js), applied with the web build's own code (the engine's mario_look.c).
// A hack without them leaves his model untouched. The same for the game's other objects (objLight:
// the engine's object_light.c).
#include <ultra64.h>

#include "sm64.h"
#include "game/object_list_processor.h"
#include "s64_hack.h"

s32 studio_mario_color(s32 part, s32 rgb, s32 shade);
s32 studio_mario_light(s32 part, s32 amb, s32 dif);
void studio_mario_light_dir(s32 x, s32 y, s32 z);
void studio_object_light(s32 style, s32 amb, s32 dif, s32 dx, s32 dy, s32 dz);
void studio_object_light_area(void);
void studio_object_light_frame(void);

// How the game's objects are lit: set at every area load (the table of their light groups is built
// again from the area's objects), then kept up every frame (new models, the sun as the camera turns).
static void s64_object_look(s32 areaLoaded) {
    static s32 sSet;
    if (!s64_info_valid() || gS64Info.objLight == 0) {
        return;
    }
    if (!sSet) {
        sSet = TRUE;
        studio_object_light(gS64Info.objLight, gS64Info.objAmb, gS64Info.objDif, gS64Info.objDir[0], gS64Info.objDir[1],
                            gS64Info.objDir[2]);
    }
    if (areaLoaded) {
        studio_object_light_area();
    } else {
        studio_object_light_frame();
    }
}

// After an area is loaded (areaLoaded) and every frame: once Mario is there (his segments are in memory
// in the game's levels only, not on the title screen or in the menus), his look is applied once.
void s64_mario_look(s32 areaLoaded) {
    static s32 sApplied;
    s32 p;
    s64_object_look(areaLoaded);
    if (areaLoaded) {
        sApplied = FALSE;
    }
    if (sApplied || !s64_info_valid() || gS64Info.marioLook == 0 || gMarioObject == NULL) {
        return;
    }
    sApplied = TRUE;
    for (p = 0; p < 7; p++) {
        const struct S64MarioPart *m = &gS64Info.mario[p];
        if (!(gS64Info.marioLook & (1 << p))) {
            continue;
        }
        studio_mario_color(p, m->hasColor ? (m->rgb[0] << 16) | (m->rgb[1] << 8) | m->rgb[2] : -1, 0);
        studio_mario_light(p, m->amb, m->dif);
    }
    if (gS64Info.marioLook & S64_MARIO_DIR) {
        studio_mario_light_dir(gS64Info.marioDir[0], gS64Info.marioDir[1], gS64Info.marioDir[2]);
    }
}
