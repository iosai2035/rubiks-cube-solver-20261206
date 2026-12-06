// Rubik's Cube solver for the make.fun competition "rubiks-cube-solver-01-run-20261206".
//
// Herbert Kociemba's two-phase algorithm, implemented from scratch:
//   Phase 1 reduces the cube to the subgroup G1 = <U, D, R2, L2, F2, B2> (all pieces
//   oriented, middle-slice edges in the slice), tracked by the twist (3^7), flip (2^11)
//   and slice (C(12,4)) coordinates. Phase 2 solves inside G1 with the corner, edge and
//   middle-slice permutation coordinates. Pruning tables are exact BFS distances over
//   coordinate pairs, built at startup. Phase-1 solutions are enumerated depth by depth,
//   the most promising kept on a shortlist, each finished by an optimal phase-2 search,
//   so the answer is the shortest two-phase solution found, not the first. The search
//   runs with each of U/D, R/L, F/B as the vertical axis and keeps the shortest answer.
//
// The cube model is derived from 3D geometry, not from any solver's tables: every
// facelet has a 3D position and an outward normal, a face turn rotates the facelets of
// its layer by -90 degrees about the face normal, and the cubie move tables are read
// off the turned solved cube. Coordinates, move tables and pruning tables are all
// built from that model at startup.
//
// Determinism: every search limit is a node count, never a wall-clock cutoff, so the
// same input always produces the same bytes. No network, no wall clock, no randomness.
//
// Node 22, plain JavaScript in a .ts file (no TypeScript-only syntax), no dependencies.
// Reads /input/<id>/cube.txt (54-letter facelet string, Kociemba order U,R,F,D,L,B;
// MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override the directories) and writes
// /output/<id>/solution.txt: a space-separated move string in the half-turn metric.
// Every answer is verified by replaying it on the cube before it is written.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// 3D geometry of the facelets
// ---------------------------------------------------------------------------
// Faces in Kociemba order: U=0, R=1, F=2, D=3, L=4, B=5. A facelet is named by
// (face, row, col): rows and columns run as the face is seen from outside, U up
// for the side faces, F at the bottom of U's picture and at the top of D's.
// Axes: x to the right (R+), y up (U+), z to the front (F+).

const FACE_LETTER = 'URFDLB';
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

// Position of facelet (face, row, col) in 3D, derived from the net layout.
function faceletPos(face, row, col) {
  switch (face) {
    case 0: return [col - 1, 1, row - 1];      // U: row 0 is the back edge
    case 1: return [1, 1 - row, 1 - col];      // R: col 0 is the front edge
    case 2: return [col - 1, 1 - row, 1];     // F
    case 3: return [col - 1, -1, 1 - row];     // D: row 0 is the front edge
    case 4: return [-1, 1 - row, col - 1];     // L: col 0 is the back edge
    default: return [1 - col, 1 - row, -1];    // B: col 0 is the right edge
  }
}

// Facelet index of the facelet on `face` at 3D position (x, y, z): the inverse.
function faceletIndex(face, x, y, z) {
  switch (face) {
    case 0: return face * 9 + (z + 1) * 3 + (x + 1);
    case 1: return face * 9 + (1 - y) * 3 + (1 - z);
    case 2: return face * 9 + (1 - y) * 3 + (x + 1);
    case 3: return face * 9 + (1 - z) * 3 + (x + 1);
    case 4: return face * 9 + (1 - y) * 3 + (z + 1);
    default: return face * 9 + (1 - y) * 3 + (1 - x);
  }
}

function faceOfNormal(n) {
  if (n[1] === 1) return 0;
  if (n[0] === 1) return 1;
  if (n[2] === 1) return 2;
  if (n[1] === -1) return 3;
  if (n[0] === -1) return 4;
  return 5;
}

// Quarter-turn rotations by -90 degrees about each face's outward normal, i.e.
// clockwise as the face is seen from outside. (A positive rotation about an axis
// looks counter-clockwise from the tip of the axis, so clockwise is -90.)
const TURN_ROT = [
  (v) => [-v[2], v[1], v[0]],   // U: -90 about +y
  (v) => [v[0], v[2], -v[1]],   // R: -90 about +x
  (v) => [v[1], -v[0], v[2]],   // F: -90 about +z
  (v) => [v[2], v[1], -v[0]],   // D: -90 about -y
  (v) => [v[0], -v[2], v[1]],   // L: -90 about -x
  (v) => [-v[1], v[0], v[2]],   // B: -90 about -z
];

// Permutation of the 54 facelets under a clockwise quarter turn of `face`:
// perm[old] = new index of the facelet that used to sit at `old`.
function faceletTurnPerm(face) {
  const rot = TURN_ROT[face];
  const n = FACE_NORMAL[face];
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
    const p = faceletPos(f, r, c);
    if (p[0] * n[0] + p[1] * n[1] + p[2] * n[2] === 1) {
      const p2 = rot(p);
      const n2 = rot(FACE_NORMAL[f]);
      perm[i] = faceletIndex(faceOfNormal(n2), p2[0], p2[1], p2[2]);
    } else {
      perm[i] = i;
    }
  }
  return perm;
}

function applyPermToStr(s, perm) {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[perm[i]] = s[i];
  return out.join('');
}

// ---------------------------------------------------------------------------
// Cubie model: cp/co (8 corners), ep/eo (12 edges), in the standard order
//   corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB
//   edges   UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR
// cp[i] is the cubie sitting at position i; co[i] is its twist (0..2), the index
// of the facelet of position i that carries the cubie's U/D colour; eo[i] is 0
// when the cubie's U/D (or F/B, for middle edges) colour sits on the position's
// primary facelet, 1 when flipped.
// ---------------------------------------------------------------------------

const CORNER_POS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const CORNER_FACES = [['U', 'R', 'F'], ['U', 'F', 'L'], ['U', 'L', 'B'], ['U', 'B', 'R'], ['D', 'F', 'R'], ['D', 'L', 'F'], ['D', 'B', 'L'], ['D', 'R', 'B']];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_POS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const EDGE_FACES = [['U', 'R'], ['U', 'F'], ['U', 'L'], ['U', 'B'], ['D', 'R'], ['D', 'F'], ['D', 'L'], ['D', 'B'], ['F', 'R'], ['F', 'L'], ['B', 'L'], ['B', 'R']];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Facelet indices of each cubie position, in the colour order above.
const CORNER_FACELET = CORNER_POS.map((p, i) => CORNER_FACES[i].map((fl) => faceletIndex(FACE_LETTER.indexOf(fl), p[0], p[1], p[2])));
const EDGE_FACELET = EDGE_POS.map((p, i) => EDGE_FACES[i].map((fl) => faceletIndex(FACE_LETTER.indexOf(fl), p[0], p[1], p[2])));

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 54; i++) if (FACE_LETTER.indexOf(s[i]) < 0) return null;
  for (let f = 0; f < 6; f++) if (s[f * 9 + 4] !== FACE_LETTER[f]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Array(8).fill(false), seenE = new Array(12).fill(false);
  for (let i = 0; i < 8; i++) {
    const fl = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[fl[ori]] !== 'U' && s[fl[ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[fl[ori]] + s[fl[(ori + 1) % 3]] + s[fl[(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(key);
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true;
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const fl = EDGE_FACELET[i];
    const a = s[fl[0]], b = s[fl[1]];
    let j = EDGE_COLOR.indexOf(a + b), o = 0;
    if (j < 0) {
      j = EDGE_COLOR.indexOf(b + a);
      o = 1;
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true;
    ep[i] = j;
    eo[i] = o;
  }
  const c = { cp, co, ep, eo };
  if (cubeToFacelets(c) !== s) return null;
  return c;
}

function cubeToFacelets(c) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACE_LETTER[f];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  return out.join('');
}

const SOLVED_STR = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

// The six quarter turns as cubie moves, read off the turned solved cube.
const BASIC_MOVES = [];
for (let f = 0; f < 6; f++) {
  const turned = applyPermToStr(SOLVED_STR, faceletTurnPerm(f));
  const mv = cubeFromFacelets(turned);
  if (mv === null) throw new Error('geometry error: turned cube does not decode');
  BASIC_MOVES.push(mv);
}

// Move numbering: m = face * 3 + power, power 0 = quarter, 1 = half, 2 = counter-quarter.
const moveName = (m) => FACE_LETTER[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Scratch arrays for applying a quarter turn in place (no allocation in search).
const _cp = new Array(8), _co = new Array(8), _ep = new Array(12), _eo = new Array(12);
function applyQuarter(cp, co, ep, eo, face) {
  const mv = BASIC_MOVES[face];
  for (let to = 0; to < 8; to++) {
    const from = mv.cp[to];
    _cp[to] = cp[from];
    _co[to] = (co[from] + mv.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = mv.ep[to];
    _ep[to] = ep[from];
    _eo[to] = (eo[from] + mv.eo[to]) % 2;
  }
  for (let i = 0; i < 8; i++) { cp[i] = _cp[i]; co[i] = _co[i]; }
  for (let i = 0; i < 12; i++) { ep[i] = _ep[i]; eo[i] = _eo[i]; }
}

function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}

function applyMoves(cube, moves) {
  const cp = cube.cp.slice(), co = cube.co.slice(), ep = cube.ep.slice(), eo = cube.eo.slice();
  for (const m of moves) {
    const face = (m / 3) | 0, power = m % 3;
    for (let k = 0; k <= power; k++) applyQuarter(cp, co, ep, eo, face);
  }
  return { cp, co, ep, eo };
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates (Kociemba's two-phase coordinates, derived from the cubie model)
// ---------------------------------------------------------------------------
//   twist  0..2186  corner orientations as a base-3 number over the first 7 corners
//   flip   0..2047  edge orientations as bits over the first 11 edges
//   slice  0..494   which 4 of the 12 edge positions hold the middle-slice edges
//                    (FR, FL, BL, BR); 0 means all four are in the slice
//   cp     0..40319 corner permutation, Lehmer code
//   ep8    0..40319 permutation of the 8 non-slice edges among the U/D positions
//                    -- defined ONLY for states in G1 (there the U/D positions
//                    hold exactly the non-slice edges); outside G1 a slice edge
//                    can sit in a U/D position and the code is meaningless, so
//                    phase 1 never tracks it: it is computed from the H-state
//                    reached, never from a move table applied outside G1.
//   ep4    0..11879 slice coordinate * 24 + permutation of the 4 slice edges
//   perm   0..23    the slice-edge permutation alone (the phase-2 coordinate)

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = [];
  for (let k = 0; k <= 12; k++) {
    CNK[n][k] = (k < 0 || k > n) ? 0 : (k === 0 || k === n) ? 1 : CNK[n - 1][k - 1] + CNK[n - 1][k];
  }
}

function lehmerEncode(p) {
  const n = p.length;
  let x = 0;
  for (let i = 0; i < n - 1; i++) {
    let s = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) s++;
    x = x * (n - i) + s;
  }
  return x;
}

function lehmerDecode(x, n) {
  const rem = [];
  for (let i = 0; i < n; i++) rem.push(i);
  const p = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (x / f) | 0;
    p[i] = rem[d];
    rem.splice(d, 1);
    x %= f;
  }
  return p;
}

function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}

function twistToCube(t) {
  const c = solvedCube();
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; t = (t / 3) | 0; }
  c.co[7] = (3 - (c.co.reduce((a, b) => a + b, 0) % 3)) % 3;
  return c;
}

function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}

function flipToCube(f) {
  const c = solvedCube();
  let parity = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; parity += c.eo[i]; f = (f / 2) | 0; }
  c.eo[11] = parity % 2;
  return c;
}

// Kociemba's slice coordinate: 0 exactly when the four slice edges are in the
// slice. Scanning positions from the top, a non-slice position at n with k slice
// edges still to place adds C(n, k).
function sliceOf(ep) {
  let s = 0, k = 3;
  for (let n = 11; n >= 0 && k >= 0; n--) {
    if (ep[n] >= 8) k--;
    else s += CNK[n][k];
  }
  return s;
}

function sliceToPositions(s) {
  const occupied = [];
  let k = 3;
  for (let n = 11; n >= 0 && k >= 0; n--) {
    if (CNK[n][k] === 0) { occupied.push(n); k--; } // n < k: this one must be occupied
    else if (s >= CNK[n][k]) { s -= CNK[n][k]; }    // not occupied
    else { occupied.push(n); k--; }                  // occupied
  }
  occupied.reverse();
  return occupied;
}

function sliceToCube(s) {
  const c = solvedCube();
  const occ = sliceToPositions(s);
  const rest = [];
  for (let p = 0; p < 12; p++) if (occ.indexOf(p) < 0) rest.push(p);
  for (let i = 0; i < 4; i++) c.ep[occ[i]] = 8 + i;   // FR, FL, BL, BR in position order
  for (let i = 0; i < 8; i++) c.ep[rest[i]] = i;     // the other edges in order
  return c;
}

function cpOf(cp) { return lehmerEncode(cp); }

function cpToCube(v) {
  const c = solvedCube();
  c.cp = lehmerDecode(v, 8);
  return c;
}

function ep8Of(ep) { return lehmerEncode(ep.slice(0, 8)); }

function ep8ToCube(v) {
  const c = solvedCube();
  const p = lehmerDecode(v, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
}

// Permutation of the four slice edges in the order they appear scanning the
// twelve edge positions from the top, as a Lehmer code over [FR, FL, BL, BR].
function slicePermOf(ep) {
  const seq = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) seq.push(ep[i] - 8);
  return lehmerEncode(seq);
}

function ep4Of(ep) { return sliceOf(ep) * 24 + slicePermOf(ep); }

function ep4ToCube(v) {
  const c = solvedCube();
  const occ = sliceToPositions((v / 24) | 0);
  const perm = lehmerDecode(v % 24, 4);
  const rest = [];
  for (let p = 0; p < 12; p++) if (occ.indexOf(p) < 0) rest.push(p);
  for (let i = 0; i < 4; i++) c.ep[occ[i]] = 8 + perm[i];
  for (let i = 0; i < 8; i++) c.ep[rest[i]] = i;
  return c;
}

function coordsOf(cube) {
  return {
    twist: twistOf(cube.co),
    flip: flipOf(cube.eo),
    slice: sliceOf(cube.ep),
    cp: cpOf(cube.cp),
    ep8: ep8Of(cube.ep),
    ep4: ep4Of(cube.ep),
  };
}

// ---------------------------------------------------------------------------
// Coordinate move tables: table[v * 18 + m] = coordinate after move m.
// Built by decoding a coordinate to a cubie state, turning it, re-encoding.
// ---------------------------------------------------------------------------

function buildMoveTable(size, decode, encode) {
  const tab = new Uint16Array(size * 18);
  for (let v = 0; v < size; v++) {
    for (let f = 0; f < 6; f++) {
      const c = decode(v); // fresh state per face: three quarter turns do not restore it
      for (let p = 0; p < 3; p++) {
        applyQuarter(c.cp, c.co, c.ep, c.eo, f);
        tab[v * 18 + f * 3 + p] = encode(c);
      }
    }
  }
  return tab;
}

let TW, FL, SL, CP, E8, E4, PM; // coordinate move tables, built once at startup
let TF, TS, FS, CP2, EP2;       // pruning tables (exact BFS distances)

function buildTables() {
  TW = buildMoveTable(2187, twistToCube, (c) => twistOf(c.co));
  FL = buildMoveTable(2048, flipToCube, (c) => flipOf(c.eo));
  SL = buildMoveTable(495, sliceToCube, (c) => sliceOf(c.ep));
  CP = buildMoveTable(40320, cpToCube, (c) => cpOf(c.cp));
  // The ep8 table is meaningful only for phase-2 moves: it is built from
  // G1 states, and a non-phase-2 move leaves G1, where the coordinate is
  // undefined. Phase 2 uses only its 10 moves, and so does its BFS table.
  E8 = buildMoveTable(40320, ep8ToCube, (c) => ep8Of(c.ep));
  E4 = buildMoveTable(11880, ep4ToCube, (c) => ep4Of(c.ep));
  // Phase-2 slice-permutation moves (24 x 18, filled only for the 10 phase-2
  // moves): a phase-2 move keeps the slice edges in the slice, so the new
  // permutation is the low part of the full ep4 coordinate.
  PM = new Uint16Array(24 * 18);
  for (let p = 0; p < 24; p++) {
    for (let mi = 0; mi < 10; mi++) PM[p * 18 + P2_MOVES[mi]] = E4[p * 18 + P2_MOVES[mi]] % 24;
  }
  TF = bfsPair(2187, 2048, TW, FL, ALL_MOVES);
  TS = bfsPair(2187, 495, TW, SL, ALL_MOVES);
  FS = bfsPair(2048, 495, FL, SL, ALL_MOVES);
  CP2 = bfsPair(40320, 24, CP, PM, P2_MOVES);
  EP2 = bfsPair(40320, 24, E8, PM, P2_MOVES);
  if (process.env.MAKEFUN_DEBUG === '1') {
    const unvisited = (t) => { let n = 0; for (let i = 0; i < t.length; i++) if (t[i] === 255) n++; return n; };
    console.error('tables: unvisited TF=' + unvisited(TF) + ' TS=' + unvisited(TS) + ' FS=' + unvisited(FS) + ' CP2=' + unvisited(CP2) + ' EP2=' + unvisited(EP2));
  }
  // Unvisited entries (a pair no move sequence reaches) can never occur in a
  // real cube state; map them to 0 so the heuristic stays admissible.
  for (const t of [TF, TS, FS, CP2, EP2]) for (let i = 0; i < t.length; i++) if (t[i] === 255) t[i] = 0;
}

// Breadth-first search over a pair of coordinates from the solved pair (0, 0),
// following `moves`. dist[a * sizeB + b] is the minimum move count to the origin.
function bfsPair(sizeA, sizeB, moveA, moveB, moves) {
  const n = sizeA * sizeB;
  const dist = new Uint8Array(n).fill(255);
  const queue = new Int32Array(n);
  let qh = 0, qt = 0;
  dist[0] = 0;
  queue[qt++] = 0;
  let level = 0;
  while (qh < qt) {
    const levelEnd = qt;
    level++;
    for (; qh < levelEnd; qh++) {
      const s = queue[qh];
      const a = (s / sizeB) | 0, b = s % sizeB;
      const baseA = a * 18, baseB = b * 18;
      for (let mi = 0; mi < moves.length; mi++) {
        const m = moves[mi];
        const ni = moveA[baseA + m] * sizeB + moveB[baseB + m];
        if (dist[ni] === 255) {
          dist[ni] = level;
          queue[qt++] = ni;
        }
      }
    }
    if (level > 30) break; // safety; real diameters are far below this
  }
  return dist;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

const ALL_MOVES = [];
for (let m = 0; m < 18; m++) ALL_MOVES.push(m);
// Phase 2 moves: U, D any power, R2, L2, F2, B2 only. Quarter turns of R, L, F
// or B would move a middle-slice edge out of the slice and leave G1.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of U, R, F, D, L, B

// Deterministic budgets (node counts only, never wall-clock). Tuned on the
// practice set; the whole 10-cube run stays well inside the 60 s wall.
let P1_NODES = 10000000;   // phase-1 enumeration nodes per axis and cube
let CAND_TARGET = 100000;   // stop enumerating phase-1 solutions past this many
let SHORTLIST = 500;        // best phase-1 candidates finished by phase 2
let P2_NODES = 100000;      // phase-2 search nodes per candidate
const P1_MAX_DEPTH = 12;  // the phase-1 diameter

// Phase-1 heuristic: the exact distance to G1 in the (twist, flip), (twist,
// slice) and (flip, slice) projections, whichever is largest.
function h1f(twist, flip, slice) {
  let h = TF[twist * 2048 + flip];
  const a = TS[twist * 495 + slice];
  if (a > h) h = a;
  const b = FS[flip * 495 + slice];
  if (b > h) h = b;
  return h;
}

// Phase-2 heuristic: the exact distance to solved in the (corner, slice-perm)
// and (edge, slice-perm) projections, whichever is largest.
function h2f(cp, ep8, perm) {
  const a = CP2[cp * 24 + perm];
  const b = EP2[ep8 * 24 + perm];
  return a > b ? a : b;
}

// Enumerate phase-1 solutions by iterative deepening, collecting the distinct
// G1 states reached (deduplicated by state, not by sequence: the phase-2
// result depends only on the state). The phase-2 edge coordinate is computed
// from the H-state itself, because it is meaningless outside G1. Returns the
// candidates and node count.
function phase1Search(startCube, sc, budget) {
  const candMap = new Map();
  let nodes = 0;
  let aborted = false;
  const seq = [];
  const h0 = h1f(sc.twist, sc.flip, sc.slice);
  for (let depth = h0; depth <= P1_MAX_DEPTH; depth++) {
    dfs1(sc.twist, sc.flip, sc.slice, sc.cp, sc.ep4, 0, depth, -1);
    if (aborted || nodes >= budget || candMap.size >= CAND_TARGET) break;
  }
  return { cands: [...candMap.values()], nodes };

  function dfs1(tw, fl, sl, cp, e4, d, maxD, prevFace) {
    if (aborted) return;
    if (++nodes > budget) { aborted = true; return; }
    if (tw === 0 && fl === 0 && sl === 0) {
      const perm = e4 % 24;
      const ep8 = ep8Of(applyMoves(startCube, seq).ep);
      const key = d + '|' + cp + '|' + ep8 + '|' + perm;
      if (!candMap.has(key)) {
        candMap.set(key, { seq: seq.slice(), k: d, h2: h2f(cp, ep8, perm), cp, ep8, perm });
      }
      return; // first entry into G1; longer prefixes through G1 are not needed
    }
    if (d + h1f(tw, fl, sl) > maxD) return;
    if (d === maxD) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === OPP[prevFace] && face < prevFace) continue; // commuting opposite faces, once
      seq.push(m);
      dfs1(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], CP[cp * 18 + m], E4[e4 * 18 + m], d + 1, maxD, face);
      seq.pop();
      if (aborted) return;
    }
  }
}

// The first phase-1 solution found (classic Kociemba phase 1): the fallback
// when the shortlist enumeration found nothing within its node budget.
function phase1First(startCube, sc, budget) {
  let nodes = 0;
  let found = null;
  const seq = [];
  const h0 = h1f(sc.twist, sc.flip, sc.slice);
  for (let depth = h0; depth <= P1_MAX_DEPTH && !found; depth++) {
    dfs1(sc.twist, sc.flip, sc.slice, sc.cp, sc.ep4, 0, depth, -1);
  }
  return found;

  function dfs1(tw, fl, sl, cp, e4, d, maxD, prevFace) {
    if (found || ++nodes > budget) return;
    if (tw === 0 && fl === 0 && sl === 0) {
      const perm = e4 % 24;
      const ep8 = ep8Of(applyMoves(startCube, seq).ep);
      found = { seq: seq.slice(), k: d, h2: h2f(cp, ep8, perm), cp, ep8, perm };
      return;
    }
    if (d + h1f(tw, fl, sl) > maxD) return;
    if (d === maxD) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === OPP[prevFace] && face < prevFace) continue;
      seq.push(m);
      dfs1(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], CP[cp * 18 + m], E4[e4 * 18 + m], d + 1, maxD, face);
      seq.pop();
      if (found) return;
    }
  }
}

// Optimal phase-2 search (IDA*) from a G1 state, looking for a solution of at
// most `limit` moves. Returns the move list, or null when none exists within
// the node cap (the caller then spends a larger cap on its best candidate).
let LAST_P2_NODES = 0;
function phase2Search(cp0, ep80, perm0, limit, nodeCap) {
  let nodes = 0;
  let aborted = false;
  const seq = [];
  const h0 = h2f(cp0, ep80, perm0);
  for (let t = h0; t <= limit; t++) {
    if (dfs2(cp0, ep80, perm0, 0, t, -1)) { LAST_P2_NODES = nodes; return seq.slice(); }
    if (aborted) break;
  }
  LAST_P2_NODES = nodes;
  return null;

  function dfs2(cp, e8, perm, d, maxD, prevFace) {
    if (aborted) return false;
    if (++nodes > nodeCap) { aborted = true; return false; }
    if (cp === 0 && e8 === 0 && perm === 0) return true;
    if (d + h2f(cp, e8, perm) > maxD) return false;
    if (d === maxD) return false;
    for (let mi = 0; mi < 10; mi++) {
      const m = P2_MOVES[mi];
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      if (face === OPP[prevFace] && face < prevFace) continue;
      seq.push(m);
      if (dfs2(CP[cp * 18 + m], E8[e8 * 18 + m], PM[perm * 18 + m], d + 1, maxD, face)) return true;
      seq.pop();
      if (aborted) return false;
    }
    return false;
  }
}

// Solve one cube in one axis frame: enumerate phase-1 candidates, finish the
// most promising with an optimal phase-2 search, keep the shortest total.
let LAST_AXIS_STATS = null;
function solveAxis(cube) {
  const sc = coordsOf(cube);
  const { cands, nodes } = phase1Search(cube, sc, P1_NODES);
  let short = cands;
  if (short.length === 0) {
    const first = phase1First(cube, sc, 3000000);
    if (first === null) return null;
    short = [first];
  }
  short.sort((a, b) => (a.k + a.h2) - (b.k + b.h2) || a.k - b.k || (a.seq.join(',') < b.seq.join(',') ? -1 : 1));
  short = short.slice(0, SHORTLIST);
  let best = null;
  let bestLen = 99;
  let p2ok = 0, p2null = 0;
  for (const c of short) {
    const limit = bestLen - 1 - c.k;
    if (limit < c.h2) continue;
    const r = phase2Search(c.cp, c.ep8, c.perm, limit, P2_NODES);
    if (r !== null) {
      p2ok++;
      const total = c.k + r.length;
      if (total < bestLen) {
        bestLen = total;
        best = c.seq.concat(r);
      }
    } else p2null++;
  }
  if (best === null) {
    // Every candidate hit its node cap: spend a large cap on the best one.
    const c = short[0];
    const r = phase2Search(c.cp, c.ep8, c.perm, 18, 200000);
    if (r !== null) best = c.seq.concat(r);
  }
  LAST_AXIS_STATS = { p1nodes: nodes, cands: cands.length, short: short.length, bestLen: best === null ? null : best.length, p2ok, p2null };
  return best === null ? null : { moves: best, len: best.length };
}

// ---------------------------------------------------------------------------
// Whole-cube rotations: solving with another axis vertical
// ---------------------------------------------------------------------------

// Rotations that bring another axis up: R up (rotate +90 about z), F up
// (rotate -90 about x). The identity keeps U/D vertical.
const AXIS_ROT = [
  null,
  (v) => [-v[1], v[0], v[2]],  // R -> U
  (v) => [v[0], v[2], -v[1]],  // F -> U
];

// The facelet string of the same physical cube with faces renamed by `rot`:
// each sticker moves to the rotated position, and its colour letter is renamed
// to the face that colour's centre now sits on.
function relabelFacelets(s, rot) {
  const renamed = new Array(54);
  for (let i = 0; i < 54; i++) {
    const f = (i / 9) | 0, r = ((i % 9) / 3) | 0, c = i % 3;
    const p2 = rot(faceletPos(f, r, c));
    const n2 = rot(FACE_NORMAL[f]);
    const newColour = FACE_LETTER[faceOfNormal(rot(FACE_NORMAL[FACE_LETTER.indexOf(s[i])]))];
    renamed[faceletIndex(faceOfNormal(n2), p2[0], p2[1], p2[2])] = newColour;
  }
  return renamed.join('');
}

// A solution found in the rotated frame, translated back to the original faces.
function translateMoves(moves, rot) {
  const inv = new Array(6);
  for (let f = 0; f < 6; f++) inv[faceOfNormal(rot(FACE_NORMAL[f]))] = f;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

// The inverse of a cube: the cubie state that undoes it. If a move sequence
// solves the inverse, its own inverse solves the original, so the inverse is
// a second, independent two-phase search that sometimes finds a shorter total.
function inverseCube(c) {
  const icp = new Array(8), ico = new Array(8), iep = new Array(12), ieo = new Array(12);
  for (let to = 0; to < 8; to++) { icp[c.cp[to]] = to; ico[c.cp[to]] = (3 - c.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { iep[c.ep[to]] = to; ieo[c.ep[to]] = c.eo[to]; }
  return { cp: icp, co: ico, ep: iep, eo: ieo };
}

// The inverse of a move sequence: reversed, each move inverted (a quarter turn
// becomes a counter-quarter, a half turn stays a half turn).
function invertMoves(moves) {
  return moves.slice().reverse().map((m) => ((m / 3) | 0) * 3 + (2 - (m % 3)));
}

// Solve one cube with all three axes vertical; keep the shortest verified answer.
function solveCubeAxes(cube) {
  let best = null;
  for (let axis = 0; axis < 3; axis++) {
    let frameCube = cube;
    let moves = null;
    if (axis > 0) {
      const rot = AXIS_ROT[axis];
      const relabelled = relabelFacelets(cubeToFacelets(cube), rot);
      const parsed = cubeFromFacelets(relabelled);
      if (parsed === null) continue;
      frameCube = parsed;
    }
    const result = solveAxis(frameCube);
    if (process.env.MAKEFUN_DEBUG === '1') {
      console.error('axis ' + axis + ': ' + JSON.stringify(LAST_AXIS_STATS));
    }
    if (result !== null) {
      moves = axis === 0 ? result.moves : translateMoves(result.moves, AXIS_ROT[axis]);
    }
    if (moves !== null && isSolved(applyMoves(cube, moves))) {
      if (best === null || moves.length < best.moves.length) best = { moves, len: moves.length };
    }
    if (best !== null && best.len <= 15) break; // at most one over par; good enough
  }
  return best;
}

// Solve one cube: the three axes, then the inverse cube at reduced budgets when
// the answer still has room to improve (the inverse is a second, independent
// two-phase search that sometimes finds a shorter total).
function solveCube(cube) {
  let best = solveCubeAxes(cube);
  if (best === null || best.len > 16) {
    const sP1 = P1_NODES, sC = CAND_TARGET, sS = SHORTLIST, sP2 = P2_NODES;
    P1_NODES = 3000000; CAND_TARGET = 100000; SHORTLIST = 300; P2_NODES = 50000;
    let invBest;
    try {
      invBest = solveCubeAxes(inverseCube(cube));
    } finally {
      P1_NODES = sP1; CAND_TARGET = sC; SHORTLIST = sS; P2_NODES = sP2;
    }
    if (invBest !== null) {
      const back = invertMoves(invBest.moves);
      if (isSolved(applyMoves(cube, back)) && (best === null || back.length < best.moves.length)) {
        best = { moves: back, len: back.length };
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function main() {
  buildTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    let text;
    try {
      text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
    } catch {
      continue;
    }
    let solution = '';
    try {
      const cube = cubeFromFacelets(text);
      if (cube !== null) {
        const best = solveCube(cube);
        if (best !== null) solution = best.moves.map(moveName).join(' ');
      }
    } catch {
      solution = ''; // never let one cube kill the whole run
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), solution + '\n');
  }
}

main();
