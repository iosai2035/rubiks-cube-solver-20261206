# Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/iosai2035/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/iosai2035/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver written from scratch for the make.fun competition
**rubiks-cube-solver-01-run-20261206** ("Build the best Rubik's Cube solver,
6 December 2026").

It reads ten scrambled cubes and writes a short solution for each — a
space-separated list of face turns (`U U2 U' R … B'`) in the half-turn
metric — and every solution is verified by replaying it on the cube before
it is written.

## Practice-set score

| | |
|---|---|
| **Score** | **712,089** (house baseline: 585,405) |
| Solved | 10 / 10 |
| Moves | i001 19, i002 20, i003 19, i004 20, i005 19, i006 19, i007 20, i008 18, i009 19, i010 16 |
| Points | i001 767, i002 592, i003 699, i004 592, i005 767, i006 634, i007 712, i008 756, i009 699, i010 903 |
| Runtime | ~36 s for all ten cubes (limit 60 s) |
| Determinism | two runs write byte-identical output |

On two freshly drawn sets of ten random 16–18-move scrambles it solved 10/10
both times (estimated scores 863,820 and 756,487), so the result is not tuned
to the practice set.

Scoring is per instance: `200 + 800 × min(1, par/moves)²`, where `par` is the
scramble length minus 2 — so every move saved below the scramble length is
worth a lot, and a 16-move answer to a 16-move scramble scores the full 1000.

## How it works

- **Cubie model, derived from 3D geometry.** Every facelet has a 3D position
  and an outward normal; a face turn rotates the facelets of its layer by
  -90° about the face normal, and the cubie move tables are read off the
  turned solved cube. Corners and edges carry a permutation and an
  orientation; the 18 half-turn-metric moves are tables derived from that
  geometry, not copied from any solver.
- **Kociemba's two-phase algorithm.** Phase 1 reduces the cube to the
  subgroup G1 = ⟨U, D, R2, L2, F2, B2⟩ — all pieces oriented, middle-slice
  edges in the slice — tracked by the twist (3⁷), flip (2¹¹) and slice
  (C(12,4)) coordinates. Phase 2 solves inside G1 with the corner, edge and
  middle-slice permutation coordinates (phase 2 uses only U/D quarter turns
  and R2/L2/F2/B2: quarter turns of R, L, F or B would move a middle-slice
  edge out of the slice and leave G1). The pruning tables are exact BFS
  distances over coordinate pairs (twist×flip, twist×slice, flip×slice,
  corner×middle, edge×middle), built at startup in about 2 seconds.
- **Shortest two-phase solution, not the first.** Phase-1 solutions are
  enumerated depth by depth to the phase-1 diameter (12); each is scored by
  its phase-2 lower bound and the most promising are kept on a shortlist
  (500), which then gets an optimal phase-2 search. The answer is the
  shortest total found.
- **Three axes, plus the inverse cube.** The two-phase length depends on
  which axis is vertical, so the search runs with U/D, R/L and F/B vertical
  and keeps the shortest answer. A change of axis is a whole-cube rotation:
  the faces are relabelled and the facelets permuted, with the rotation
  derived from the 3D position of each facelet. The inverse cube is also
  solved, at reduced budgets, whenever the forward answer is longer than 16
  moves (its solution, inverted, solves the original), which sometimes finds
  a shorter total — on the practice set it shortens i007 from 21 to 20 moves
  and i010 from 18 to 16.
- **Deterministic budgets.** Every search limit is a node count — never a
  wall-clock cutoff — so the same input always produces the same bytes.

Two things were tried, measured and dropped: a phase-2 move ordering by
successor heuristic (same optimal lengths, worse wall time — the heuristic
values are too flat to discriminate), and a larger enumeration shortlist
(1000 gained nothing over 500).

## How to run

Node 22, no dependencies, no installation, no network, no wall clock.

```sh
node main.ts
```

It reads `/input/<id>/cube.txt` (a 54-letter facelet string, Kociemba order
U, R, F, D, L, B) and writes `/output/<id>/solution.txt` for each instance.
Override the directories with `MAKEFUN_INPUT_DIR` and `MAKEFUN_OUTPUT_DIR`:

```sh
MAKEFUN_INPUT_DIR=./practice/input MAKEFUN_OUTPUT_DIR=./out node main.ts
```

## Files

- `main.ts` — the whole solver (plain JavaScript in a `.ts` file).
- `README.md` — this file.
- `LICENSE` — MIT.

## License

MIT — see `LICENSE`.
