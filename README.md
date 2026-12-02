[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/huget888/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/huget888/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

# Nonogram Solver

A from-scratch nonogram (paint-by-numbers) solver for the make.fun bounty
**nonogram-solver-01-run-20261202** — "Build the best nonogram solver,
2 December 2026". Pure Node 22, no dependencies, no network, deterministic.

## How it works

The solver reads one `puzzle.txt` per instance (width/height, then row and
column block clues) and writes a `solution.txt` grid of `#` / `.` cells that
satisfies every clue. Any clue-satisfying grid scores full points, so the
first solution found wins.

1. **Exact line solving.** For each row and column, a prefix/suffix dynamic
   program over the clue's blocks finds every cell forced across all
   placements consistent with current knowledge. The prefix DP keeps two
   states — the prefix ending with an empty cell (a block may start next)
   versus ending with a block (the next cell must be the separator) — because
   the two cases differ exactly in what may follow. Propagation runs to a
   fixed point in rounds over a dirty set, so only lines touching a changed
   cell are re-solved.
2. **Probing.** Tentatively set an unknown cell to filled/empty and propagate.
   A contradiction forces the opposite value; cells forced the same way in
   both worlds are forced unconditionally.
3. **Backtracking search.** Branch on the unknown cell of the most
   constrained line, guided by placement-count probabilities: for the chosen
   line, a counting DP gives P(cell filled) over all consistent placements,
   and the search branches on the cell closest to 50/50, trying the likelier
   value first. Work budgets are counted in operations, never wall-clock
   time, so two runs always produce byte-identical output.

The planted puzzles are random ~50%-density grids that line solving alone
cannot finish, so the search is where the points are won.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `$MAKEFUN_INPUT_DIR/<id>/puzzle.txt` (default `/input`) and writes
`$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (default `/output`) for every
instance, within one 60-second run for the whole set.

## Score

Practice set (kit): **500,000 / 1,000,000** — 5/10 instances solved in ~11 s
(i001–i004 and i006; the 40–50 and 60–70 tiers are the hard ones — random
~50%-density puzzles where line solving leaves nearly every cell unknown, so
the search has to find one of many solutions in a very large tree).

---

Built for [make.fun](https://make.fun/?ref=gqgfzrgn&utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202) — enter the bounty and build your own solver.
