// From-scratch nonogram solver for make.fun nonogram-solver-01-run-20261202.
// Pure Node 22, no dependencies, no network, deterministic (work budgets are
// counted in operations, never wall-clock time).
//
// Method, derived from the kit SPEC (RULES.txt + puzzle format + checker):
//  1. Exact line solving: for each row/column, a prefix/suffix DP over the
//     clue's blocks finds every cell forced across all placements consistent
//     with current knowledge. Repeated to a fixed point over rows+columns.
//     The prefix DP keeps two states per (position, blocks used) — the prefix
//     ending with an empty cell (a block may start next) versus ending with a
//     block (the next cell must be the separator) — because the two cases
//     differ exactly in what may follow.
//  2. Probing: tentatively set an unknown cell to filled/empty and propagate.
//     A contradiction forces the opposite value. Cells forced to the same
//     value in BOTH probe worlds are forced unconditionally (common
//     consequences).
//  3. Backtracking search. Branch on the unknown cell of the most
//     constrained line, guided by placement-count probabilities: for the chosen
//     line, a counting DP gives P(cell filled) over all consistent placements,
//     and the search branches on the cell closest to 50/50, trying the likelier
//     value first. Work budgets are counted in operations, never wall-clock
//     time, so two runs always produce byte-identical output.
//
// Speed notes: propagation runs off a worklist (only lines touching a changed
// cell are re-solved), the line DP reuses scratch buffers and answers "does
// this block fit here" in O(1) via prefix sums over forced-empty cells. This
// matters because the planted ~50%-density puzzles leave almost every cell
// unknown after line solving alone, so the search must explore many
// root-to-leaf paths and each node has to be cheap.
//
// Input:  MAKEFUN_INPUT_DIR (default /input) holds <id>/puzzle.txt per instance.
// Output: MAKEFUN_OUTPUT_DIR (default /output) gets <id>/solution.txt per instance.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = -1;
const EMPTY = 0;
const FILLED = 1;

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

function readPuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

// ---------------------------------------------------------------------------
// Scratch buffers for the line DP, sized once per puzzle. prefE / prefF /
// suff are flat (n+1) x (k+1) tables with stride K1; clearing them is a
// single .fill per table (per-row .fill calls on tiny arrays cost more than
// the DP itself). Row bases are hoisted in the hot loops.
// ---------------------------------------------------------------------------
let K1 = 0;
let prefE = new Uint8Array(0);
let prefF = new Uint8Array(0);
let suff = new Uint8Array(0);
let ps = new Int32Array(0); // prefix sums of forced-empty cells in the line
let diffBuf = new Int32Array(0); // difference array for the canFill scan
let lineBuf = new Int8Array(0);
let forcedBuf = new Int8Array(0);

function initScratch(maxN: number, maxK: number): void {
  K1 = maxK + 1;
  prefE = new Uint8Array((maxN + 1) * K1);
  prefF = new Uint8Array((maxN + 1) * K1);
  suff = new Uint8Array((maxN + 1) * K1);
  ps = new Int32Array(maxN + 1);
  diffBuf = new Int32Array(maxN + 1);
  lineBuf = new Int8Array(maxN);
  forcedBuf = new Int8Array(maxN);
}

// ---------------------------------------------------------------------------
// Exact line solving. Writes the forced value of every cell into forcedBuf
// (-1 still unknown, 0 empty, 1 filled) over all placements of the clue's
// blocks that agree with the known cells. Returns false when no placement
// agrees (contradiction). prefE[p][b] / prefF[p][b] / suff[p][b] as documented
// in the header above; a block [s, s+c) fits iff it holds no forced-empty
// cell, read off the prefix sums in O(1).
// ---------------------------------------------------------------------------
function solveLine(clue: number[], cells: Int8Array, n: number, k: number): boolean {
  const E = prefE, F = prefF, S = suff;
  E.fill(0, 0, (n + 1) * K1);
  F.fill(0, 0, (n + 1) * K1);
  S.fill(0, 0, (n + 1) * K1);
  ps[0] = 0;
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i]! + (cells[i] === EMPTY ? 1 : 0);
  const fits = (s: number, c: number): boolean => ps[s + c]! - ps[s]! === 0;
  E[0] = 1;
  for (let p = 0; p < n; p++) {
    const eB = p * K1, eB1 = (p + 1) * K1;
    for (let b = 0; b <= k; b++) {
      if (E[eB + b]) {
        if (cells[p] !== FILLED) E[eB1 + b] = 1;
        if (b < k) {
          const c = clue[b]!;
          if (p + c <= n && fits(p, c)) F[(p + c) * K1 + b + 1] = 1;
        }
      }
      if (F[eB + b] && cells[p] !== FILLED) E[eB1 + b] = 1;
    }
  }
  S[n * K1 + k] = 1;
  for (let p = n - 1; p >= 0; p--) {
    const sB = p * K1, sB1 = (p + 1) * K1;
    for (let b = 0; b <= k; b++) {
      if (cells[p] !== FILLED && S[sB1 + b]) S[sB + b] = 1;
      if (b < k) {
        const c = clue[b]!;
        if (p + c <= n && fits(p, c) && (p + c === n || cells[p + c] !== FILLED)) {
          const next = p + c === n ? p + c : p + c + 1;
          if (S[next * K1 + b + 1]) S[sB + b] = 1;
        }
      }
    }
  }
  if (!E[n * K1 + k] && !F[n * K1 + k]) return false;

  // canEmpty[i]: some split (prefE|prefF at i, suff from i+1) works.
  // canFill[i]: some block placed to cover i fits between prefE and suff.
  // The canFill scan is O(n*k) via a difference array: a fitting block
  // (b, s) covers [s, s+c), so diff[s]++, diff[s+c]--, then prefix-sum.
  const diff = diffBuf; // separate from ps: fits() still reads the prefix sums
  for (let i = 0; i <= n; i++) diff[i] = 0;
  for (let b = 0; b < k; b++) {
    const c = clue[b]!;
    for (let s = 0; s + c <= n; s++) {
      if (!E[s * K1 + b]) continue;
      if (!fits(s, c)) continue;
      if (s + c < n && cells[s + c] === FILLED) continue;
      const next = s + c === n ? s + c : s + c + 1;
      if (S[next * K1 + b + 1]) { diff[s]!++; diff[s + c]!--; }
    }
  }
  let cover = 0;
  for (let i = 0; i < n; i++) {
    cover += diff[i]!;
    if (cells[i] !== UNKNOWN) { forcedBuf[i] = cells[i]!; continue; }
    let canEmpty = false;
    const eB = i * K1, sB = (i + 1) * K1;
    for (let b = 0; b <= k; b++) {
      if ((E[eB + b] || F[eB + b]) && S[sB + b]) { canEmpty = true; break; }
    }
    const canFill = cover > 0;
    if (!canEmpty && !canFill) return false;
    forcedBuf[i] = canFill && !canEmpty ? FILLED : !canFill && canEmpty ? EMPTY : UNKNOWN;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Placement counting for branching: cntE/cntF/cntS mirror prefE/prefF/suff
// but count placements (Float64, exact enough for a heuristic). lineProbs
// returns the total placement count and fills probBuf[i] with P(cell i filled)
// = (placements covering i) / total, for branching on the most informative
// cell of the most constrained line.
// ---------------------------------------------------------------------------
let cntE = new Float64Array(0);
let cntF = new Float64Array(0);
let cntS = new Float64Array(0);
let probBuf = new Float64Array(0);

function initCountScratch(maxN: number, maxK: number): void {
  cntE = new Float64Array((maxN + 1) * K1);
  cntF = new Float64Array((maxN + 1) * K1);
  cntS = new Float64Array((maxN + 1) * K1);
  probBuf = new Float64Array(maxN);
}

function lineProbs(clue: number[], cells: Int8Array, n: number, k: number): number {
  ps[0] = 0;
  for (let i = 0; i < n; i++) ps[i + 1] = ps[i]! + (cells[i] === EMPTY ? 1 : 0);
  const fits = (s: number, c: number): boolean => ps[s + c]! - ps[s]! === 0;
  const CE = cntE, CF = cntF, CS = cntS;
  CE.fill(0, 0, (n + 1) * K1);
  CF.fill(0, 0, (n + 1) * K1);
  CS.fill(0, 0, (n + 1) * K1);
  CE[0] = 1;
  for (let p = 0; p < n; p++) {
    const eB = p * K1, eB1 = (p + 1) * K1;
    for (let b = 0; b <= k; b++) {
      if (CE[eB + b]) {
        if (cells[p] !== FILLED) CE[eB1 + b] += CE[eB + b]!;
        if (b < k) {
          const c = clue[b]!;
          if (p + c <= n && fits(p, c)) CF[(p + c) * K1 + b + 1] += CE[eB + b]!;
        }
      }
      if (CF[eB + b] && cells[p] !== FILLED) CE[eB1 + b] += CF[eB + b]!;
    }
  }
  CS[n * K1 + k] = 1;
  for (let p = n - 1; p >= 0; p--) {
    const sB = p * K1, sB1 = (p + 1) * K1;
    for (let b = 0; b <= k; b++) {
      if (cells[p] !== FILLED && CS[sB1 + b]) CS[sB + b] += CS[sB1 + b]!;
      if (b < k) {
        const c = clue[b]!;
        if (p + c <= n && fits(p, c) && (p + c === n || cells[p + c] !== FILLED)) {
          const next = p + c === n ? p + c : p + c + 1;
          if (CS[next * K1 + b + 1]) CS[sB + b] += CS[next * K1 + b + 1]!;
        }
      }
    }
  }
  const total = CS[0]!;
  if (total === 0) return 0;
  for (let i = 0; i < n; i++) probBuf[i] = 0;
  for (let b = 0; b < k; b++) {
    const c = clue[b]!;
    for (let s = 0; s + c <= n; s++) {
      if (!CE[s * K1 + b]) continue;
      if (!fits(s, c)) continue;
      if (s + c < n && cells[s + c] === FILLED) continue;
      const next = s + c === n ? s + c : s + c + 1;
      const wgt = CE[s * K1 + b]! * CS[next * K1 + b + 1]!;
      if (wgt === 0) continue;
      for (let i = s; i < s + c; i++) probBuf[i] += wgt;
    }
  }
  for (let i = 0; i < n; i++) probBuf[i] /= total;
  return total;
}

// The most constrained line (fewest unknowns; ties go to the smallest line
// index): >=0 is a row, <0 is a column encoded as -1-x. Null when solved.
function pickCellLine(g: Int8Array, w: number, h: number): number | null {
  let bestLine: number | null = null;
  let bestUnk = Infinity;
  for (let y = 0; y < h; y++) {
    let u = 0;
    for (let x = 0; x < w; x++) if (g[y * w + x] === UNKNOWN) u++;
    if (u > 0 && u < bestUnk) { bestUnk = u; bestLine = y; }
  }
  for (let x = 0; x < w; x++) {
    let u = 0;
    for (let y = 0; y < h; y++) if (g[y * w + x] === UNKNOWN) u++;
    if (u > 0 && u < bestUnk) { bestUnk = u; bestLine = -1 - x; }
  }
  return bestLine;
}

// Branching choice: the most constrained line's unknown cell whose
// fill-probability is closest to 1/2 (most informative), with that
// probability for value ordering.
function pickBranch(g: Int8Array, w: number, h: number, rowClues: number[][], colClues: number[][]): { idx: number; pFill: number } {
  const line = pickCellLine(g, w, h);
  if (line === null) return { idx: -1, pFill: 0.5 };
  if (line >= 0) {
    const y = line;
    for (let x = 0; x < w; x++) lineBuf[x] = g[y * w + x]!;
    lineProbs(rowClues[y]!, lineBuf, w, rowClues[y]!.length);
    let bestX = -1, bestD = Infinity;
    for (let x = 0; x < w; x++) {
      if (g[y * w + x] !== UNKNOWN) continue;
      const d = Math.abs(probBuf[x]! - 0.5);
      if (d < bestD) { bestD = d; bestX = x; }
    }
    return { idx: y * w + bestX, pFill: probBuf[bestX]! };
  }
  const x = -1 - line;
  for (let y = 0; y < h; y++) lineBuf[y] = g[y * w + x]!;
  lineProbs(colClues[x]!, lineBuf, h, colClues[x]!.length);
  let bestY = -1, bestD = Infinity;
  for (let y = 0; y < h; y++) {
    if (g[y * w + x] !== UNKNOWN) continue;
    const d = Math.abs(probBuf[y]! - 0.5);
    if (d < bestD) { bestD = d; bestY = y; }
  }
  return { idx: bestY * w + x, pFill: probBuf[bestY]! };
}

// ---------------------------------------------------------------------------
// Worklist propagation to a fixed point, in rounds over the dirty set: each
// round solves every dirty line exactly once (in id order), and a line only
// becomes dirty again when a crossing cell is forced later. A search node
// changes a single cell, so it seeds just that cell's row and column instead
// of re-solving the whole grid. `solveLimit` caps the line solves in this
// call: a search node stops early (the grid stays sound — every forced cell
// is correct — just not fully propagated), which bounds the per-node cost on
// the big puzzles where a full cascade touches nearly every line. Mutates the
// grid. Returns false on contradiction. `work` counts line solves
// (deterministic budget accounting, shared by one puzzle's whole solve). The
// fixed point is order-independent, so a completed propagation is
// deterministic.
// ---------------------------------------------------------------------------
function propagate(
  g: Int8Array, w: number, h: number,
  rowClues: number[][], colClues: number[][],
  work: { n: number },
  seeds: number[] | null = null,
  solveLimit: number = Infinity,
): boolean {
  // Line ids: 0..h-1 are rows, h..h+w-1 are columns.
  const dirty = new Uint8Array(h + w);
  const round: number[] = [];
  if (seeds === null) {
    for (let id = 0; id < h + w; id++) dirty[id] = 1;
  } else {
    for (const id of seeds) dirty[id] = 1;
  }
  let solved = 0;
  for (;;) {
    round.length = 0;
    for (let id = 0; id < h + w; id++) if (dirty[id]) { round.push(id); dirty[id] = 0; }
    if (round.length === 0) return true;
    for (const id of round) {
      if (id < h) {
        const y = id;
        for (let x = 0; x < w; x++) lineBuf[x] = g[y * w + x]!;
        work.n++;
        if (++solved >= solveLimit) return true;
        if (!solveLine(rowClues[y]!, lineBuf, w, rowClues[y]!.length)) return false;
        for (let x = 0; x < w; x++) {
          if (g[y * w + x] === UNKNOWN && forcedBuf[x] !== UNKNOWN) {
            g[y * w + x] = forcedBuf[x]!;
            dirty[h + x] = 1;
          }
        }
      } else {
        const x = id - h;
        for (let y = 0; y < h; y++) lineBuf[y] = g[y * w + x]!;
        work.n++;
        if (++solved >= solveLimit) return true;
        if (!solveLine(colClues[x]!, lineBuf, h, colClues[x]!.length)) return false;
        for (let y = 0; y < h; y++) {
          if (g[y * w + x] === UNKNOWN && forcedBuf[y] !== UNKNOWN) {
            g[y * w + x] = forcedBuf[y]!;
            dirty[y] = 1;
          }
        }
      }
    }
  }
}

function countUnknown(g: Int8Array): number {
  let n = 0;
  for (let i = 0; i < g.length; i++) if (g[i] === UNKNOWN) n++;
  return n;
}

const xOf = (idx: number, w: number): number => idx % w;
const yOf = (idx: number, w: number): number => (idx / w) | 0;

// ---------------------------------------------------------------------------
// Probing. For each unknown cell (row-major): propagate with the cell forced
// filled and with it forced empty. A contradiction forces the opposite value;
// cells forced the same way in both worlds are forced unconditionally. Stops
// once the probe budget (in line solves) is spent; returns false only on a
// contradiction of the base grid itself.
// ---------------------------------------------------------------------------
function probe(
  g: Int8Array, w: number, h: number,
  rowClues: number[][], colClues: number[][],
  work: { n: number }, probeBudget: number,
): boolean {
  for (;;) {
    if (countUnknown(g) === 0) return true;
    let progressed = false;
    for (let idx = 0; idx < g.length; idx++) {
      if (g[idx] !== UNKNOWN) continue;
      if (work.n >= probeBudget) return true; // budget spent: hand over to search
      const filled = g.slice();
      filled[idx] = FILLED;
      const okF = propagate(filled, w, h, rowClues, colClues, work, [yOf(idx, w), h + xOf(idx, w)], 60);
      const emptied = g.slice();
      emptied[idx] = EMPTY;
      const okE = propagate(emptied, w, h, rowClues, colClues, work, [yOf(idx, w), h + xOf(idx, w)], 60);
      if (!okF && !okE) return false; // base grid inconsistent (unreachable)
      if (!okF) { g[idx] = EMPTY; if (!propagate(g, w, h, rowClues, colClues, work, [yOf(idx, w), h + xOf(idx, w)], 60)) return false; progressed = true; break; }
      if (!okE) { g[idx] = FILLED; if (!propagate(g, w, h, rowClues, colClues, work, [yOf(idx, w), h + xOf(idx, w)], 60)) return false; progressed = true; break; }
      // Common consequences: forced the same in both worlds.
      let common = 0;
      for (let i = 0; i < g.length; i++) {
        if (g[i] === UNKNOWN && filled[i] !== UNKNOWN && filled[i] === emptied[i]) {
          g[i] = filled[i]!;
          common++;
        }
      }
      if (common > 0) {
        if (!propagate(g, w, h, rowClues, colClues, work)) return false;
        progressed = true;
        break;
      }
    }
    if (!progressed) return true;
  }
}

// ---------------------------------------------------------------------------
// Backtracking search. The grid passed in is already propagated to a fixed
// point; each branch sets one cell and propagates from that cell's row and
// column only. Deterministic node budget (work-count based): `nodes` counts
// search calls.
// ---------------------------------------------------------------------------
function search(
  g: Int8Array, w: number, h: number,
  rowClues: number[][], colClues: number[][],
  state: { nodes: number; budget: number },
): Int8Array | null {
  if (state.nodes > state.budget) return null;
  state.nodes++;
  const br = pickBranch(g, w, h, rowClues, colClues);
  const idx = br.idx;
  if (idx < 0) return g;
  const x = xOf(idx, w), y = yOf(idx, w);
  const order = br.pFill >= 0.5 ? [FILLED, EMPTY] : [EMPTY, FILLED];
  for (const v of order) {
    const next = g.slice();
    next[idx] = v;
    // Full propagation: bounding the cascade was tried and it weakens the
    // pruning so much the tree explodes far past the per-node saving. The
    // node budget below is what bounds the total work instead.
    if (!propagate(next, w, h, rowClues, colClues, { n: 0 }, [y, h + x])) continue;
    const solved = search(next, w, h, rowClues, colClues, state);
    if (solved !== null) return solved;
    if (state.nodes > state.budget) return null;
  }
  return null;
}

function solvePuzzle(p: Puzzle): Int8Array {
  const w = p.width, h = p.height;
  const cells = w * h;
  let maxK = 0;
  for (const c of p.rows) maxK = Math.max(maxK, c.length);
  for (const c of p.cols) maxK = Math.max(maxK, c.length);
  initScratch(Math.max(w, h), maxK);
  initCountScratch(Math.max(w, h), maxK);
  const work = { n: 0 };
  const g = new Int8Array(cells).fill(UNKNOWN);
  // Budgets scale with puzzle size only and are work-count based, so two runs
  // always take the same path. Probing gets a small budget (it rarely pays on
  // these puzzles). The search budget is sized by puzzle size so the whole
  // set stays well inside the 60 s wall even on a slower machine: small
  // puzzles solve in tens of nodes, so a generous budget there is free, while
  // the big tiers get a bounded share each.
  const probeBudget = 3000 + 2 * cells;
  if (propagate(g, w, h, p.rows, p.cols, work)) {
    if (countUnknown(g) > 0) probe(g, w, h, p.rows, p.cols, work, probeBudget);
    if (countUnknown(g) > 0) {
      const nodeBudget = cells <= 900 ? 10000 : cells <= 2500 ? 2000 : 1200;
      const state = { nodes: 0, budget: nodeBudget };
      const solved = search(g, w, h, p.rows, p.cols, state);
      if (solved !== null) return solved;
    }
  }
  return g; // best effort: unknowns render as '.' (valid format, 0 points)
}

function gridText(g: Int8Array, w: number, h: number): string {
  const lines: string[] = [];
  for (let y = 0; y < h; y++) {
    let row = '';
    for (let x = 0; x < w; x++) row += g[y * w + x] === FILLED ? '#' : '.';
    lines.push(row);
  }
  return lines.join('\n') + '\n';
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const puzzle = readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8'));
  const solved = solvePuzzle(puzzle);
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(solved, puzzle.width, puzzle.height));
}
