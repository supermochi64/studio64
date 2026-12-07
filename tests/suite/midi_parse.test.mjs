// The MIDI reader (web/js/midi.js parseMidi) on files that other programs write in ways the
// standard does not quite allow (issue #18: a file from FL Studio that "has no notes"): a track
// whose stated length is 0, too long or too short, a header that counts fewer tracks than the
// file has; and a file with no notes says what it holds. No browser.
// @tags smoke sound
import { suite } from '../lib/harness.mjs';
import { parseMidi } from '../../web/js/midi.js';
import { songMidi } from '../fixtures/make_midi.mjs';

const count = (m) => m.parts.reduce((a, p) => a + p.notes.length, 0);
// the offsets of the file's "MTrk" chunks
const tracksOf = (b) => { const o = []; for (let i = 0; i + 4 <= b.length; i++) if (b.toString('latin1', i, i + 4) === 'MTrk') o.push(i); return o; };
const withLength = (b, at, len) => { const c = Buffer.from(b); c.writeUInt32BE(len >>> 0, at + 4); return c; };

await suite('midi parse (lenient reader)', async (t) => {
  const good = songMidi();
  const ref = parseMidi(good);
  t.must('the reference file reads', ref.parts.length === 3 && count(ref) === 80, { parts: ref.parts.length, notes: count(ref) });
  t.eq('it counts its tracks', ref.stats.tracks, 4);
  const tracks = tracksOf(good);

  // every track's length written as 0
  let zero = good;
  for (const at of tracks) zero = withLength(zero, at, 0);
  const z = parseMidi(zero);
  t.eq('tracks with length 0: every note still read', [z.parts.length, count(z)], [3, 80]);

  // a length that runs past the end of the file, and one that stops short inside the events
  const long = parseMidi(withLength(good, tracks[1], 1 << 20));
  t.eq('a track length past the end of the file', [long.parts.length, count(long)], [3, 80]);
  const short = parseMidi(withLength(good, tracks[1], 9));
  t.eq('a track length that stops in the middle of its events', [short.parts.length, count(short)], [3, 80]);

  // the header says one track; the file has four
  const one = Buffer.from(good); one.writeUInt16BE(1, 10);
  const o = parseMidi(one);
  t.eq('a header that counts too few tracks', [o.parts.length, count(o)], [3, 80]);

  // a file with no notes: tempo and names only (what an export of audio clips gives)
  const empty = Buffer.concat([good.subarray(0, 14), good.subarray(tracks[0], tracks[1])]);
  const e = parseMidi(empty);
  t.eq('no notes: no parts', e.parts.length, 0);
  t.eq('no notes: it says what the file holds', [e.stats.tracks, e.stats.noteOns], [1, 0]);

  // notes that are all at velocity 0 (note-offs only)
  const silent = Buffer.from(good);
  for (let i = tracks[1]; i + 2 < silent.length; i++) {
    // (the piano track's note-ons are 0x90 p 90: make them 0x90 p 0)
    if (silent[i] === 0x90 && silent[i + 2] === 90) silent[i + 2] = 0;
  }
  const sp = parseMidi(silent).parts.find((p) => p.track === 1);
  t.check('notes at velocity 0 are not notes', !sp, sp?.notes.length);
  t.check('and are counted as such', parseMidi(silent).stats.silentNoteOns > 0);
});
