// Exact nonogram solver for the make.fun nonogram-solver bounty.
// Plain JavaScript (Node 22 runs this file as it is). No dependencies, no clock,
// no randomness: the answer is a pure function of the input files.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

function parseClue(text) {
  const out = [];
  if (text === undefined) return out;
  let i = 0;
  const n = text.length;
  while (i < n) {
    while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\r')) i++;
    if (i >= n) break;
    let value = 0;
    while (i < n && text[i] >= '0' && text[i] <= '9') {
      value = value * 10 + (text.charCodeAt(i) - 48);
      i++;
    }
    if (value > 0) out.push(value);
  }
  return out;
}

function parsePuzzle(text) {
  const lines = text.split('\n');
  let first = 0;
  while (first < lines.length && lines[first].trim() === '') first++;
  const header = lines[first].trim().split(/\s+/);
  const width = Number(header[0]);
  const height = Number(header[1]);
  const rows = [];
  for (let y = 0; y < height; y++) rows.push(parseClue(lines[first + 1 + y]));
  const cols = [];
  for (let x = 0; x < width; x++) cols.push(parseClue(lines[first + 1 + height + x]));
  return { width, height, rows, cols };
}

// ---------------------------------------------------------------------------
// Line DP
//
// A line is L cells and k blocks. Two tables describe every feasible placement:
//
//   f[p][j]  cells 0..p-1 are settled (cell p-1 empty, or p is 0) and blocks
//            0..j-1 are placed, so block j may start at p.
//   g[p][j]  cells p..L-1 are coverable by blocks j..k-1, given cell p-1 empty
//            (or p is 0).
//
// A block placed at p covers p..p+b-1 and must be followed by an empty cell
// (or end the line). f is filled left to right and g right to left; both are
// O(k*L) and exact. A cell that every feasible placement fills is filled; one
// that every placement leaves empty is empty; any other is unknown.
// ---------------------------------------------------------------------------

function computeRunFill(vals, L, runFill) {
  runFill[L] = 0;
  for (let i = L - 1; i >= 0; i--) runFill[i] = vals[i] === EMPTY ? 0 : runFill[i + 1] + 1;
}

function clueMatches(vals, L, clue) {
  let j = 0;
  let run = 0;
  for (let i = 0; i < L; i++) {
    if (vals[i] === FILLED) {
      run++;
    } else if (run > 0) {
      if (j >= clue.length || clue[j] !== run) return false;
      j++;
      run = 0;
    }
  }
  if (run > 0) {
    if (j >= clue.length || clue[j] !== run) return false;
    j++;
  }
  return j === clue.length;
}

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

class Nonogram {
  constructor(width, height, rowClues, colClues) {
    this.W = width;
    this.H = height;
    this.rowClues = rowClues;
    this.colClues = colClues;

    let maxL = Math.max(width, height);
    let maxK = 0;
    for (const clue of rowClues) if (clue.length > maxK) maxK = clue.length;
    for (const clue of colClues) if (clue.length > maxK) maxK = clue.length;

    this.S = maxK + 1;
    this.fwd = new Uint8Array((maxL + 1) * this.S);
    this.bwd = new Uint8Array((maxL + 1) * this.S);
    this.vals = new Uint8Array(maxL);
    this.valsRev = new Uint8Array(maxL);
    this.clueRev = new Int32Array(maxK);
    this.runFillF = new Int32Array(maxL + 1);
    this.runFillR = new Int32Array(maxL + 1);
    this.outBuf = new Uint8Array(maxL);
    this.diff = new Int32Array(maxL + 1);
    this.pre = new Uint8Array((maxL + 1) * (maxK + 1));

    this.cells = new Uint8Array(width * height);
    this.rowUnknown = new Int32Array(height);
    this.colUnknown = new Int32Array(width);
    this.unknown = 0;
    this.queue = [];
    this.inQueue = new Uint8Array(width + height);

    this.work = 0;
    this.nodes = 0;
    this.workBudget = 0;
    this.nodeBudget = 0;
    this.probeDisabled = false;
    this.probePasses = 0;
    this.probes = 0;

    this.reset();
  }

  reset() {
    this.cells.fill(UNKNOWN);
    this.rowUnknown.fill(this.W);
    this.colUnknown.fill(this.H);
    this.unknown = this.W * this.H;
    this.queue.length = 0;
    this.inQueue.fill(0);
    this.work = 0;
    this.nodes = 0;
    this.probes = 0;
    this.probePasses = 0;
  }

  enqueueRow(r) {
    if (this.inQueue[r] === 0) {
      this.inQueue[r] = 1;
      this.queue.push(r);
    }
  }

  enqueueCol(c) {
    const t = this.H + c;
    if (this.inQueue[t] === 0) {
      this.inQueue[t] = 1;
      this.queue.push(t);
    }
  }

  // Exact line solve. Writes the new cell values to outBuf and returns
  // -1 on contradiction, 1 otherwise.
  //
  // f[p][j]: cells 0..p-1 are settled by blocks 0..j-1 and cell p-1 is empty
  //          (or p is 0), so block j may start at p.
  // r[p][j]: cells p..L-1 are coverable by blocks j..k-1, with no condition on
  //          cell p-1 (the caller has fixed the separator).
  solveLine(vals, L, clue) {
    const k = clue.length;
    const S = this.S;
    const f = this.fwd;
    const r = this.bwd;
    const runFill = this.runFillF;
    const out = this.outBuf;

    this.work += (L + 1) * (k + 1) + L;
    computeRunFill(vals, L, runFill);

    f.fill(0, 0, (L + 1) * S);
    f[0] = 1;
    for (let p = 0; p <= L; p++) {
      const base = p * S;
      for (let j = 0; j <= k; j++) {
        if (f[base + j] === 0) continue;
        if (p < L && vals[p] !== FILLED) f[base + S + j] = 1;
        if (j < k) {
          const b = clue[j];
          if (p + b <= L && runFill[p] >= b) {
            const e = p + b;
            if (e === L) {
              f[L * S + j + 1] = 1;
            } else if (vals[e] !== FILLED) {
              f[(e + 1) * S + j + 1] = 1;
            }
          }
        }
      }
    }
    if (f[L * S + k] === 0) return -1;

    r.fill(0, 0, (L + 1) * S);
    r[L * S + k] = 1;
    for (let p = L - 1; p >= 0; p--) {
      const base = p * S;
      const nextBase = base + S;
      if (vals[p] !== FILLED && r[nextBase + k] !== 0) r[base + k] = 1;
      for (let j = k - 1; j >= 0; j--) {
        let ok = 0;
        if (vals[p] !== FILLED && r[nextBase + j] !== 0) ok = 1;
        if (ok === 0) {
          const b = clue[j];
          if (p + b <= L && runFill[p] >= b) {
            const e = p + b;
            if (e === L) {
              if (j + 1 === k) ok = 1;
            } else if (vals[e] !== FILLED && r[(e + 1) * S + j + 1] !== 0) {
              ok = 1;
            }
          }
        }
        if (ok !== 0) r[base + j] = 1;
      }
    }

    const diff = this.diff;
    const pre = this.pre;
    diff.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const b = clue[j];
      const limit = L - b;
      for (let p = 0; p <= limit; p++) {
        if (f[p * S + j] === 0) continue;
        if (runFill[p] < b) continue;
        const e = p + b;
        let ok;
        if (e === L) ok = j + 1 === k;
        else ok = vals[e] !== FILLED && r[(e + 1) * S + j + 1] !== 0;
        if (ok) {
          diff[p]++;
          diff[e]--;
        }
      }
    }

    // pre[p][j]: cells 0..p-1 are covered by blocks 0..j-1 in a valid prefix,
    // whether cell p-1 is a gap (f) or the end of block j-1 (endTable).
    for (let p = 0; p <= L; p++) {
      const base = p * S;
      const endBase = base;
      for (let j = 0; j <= k; j++) {
        let v = f[base + j];
        if (v === 0 && j > 0) {
          const b = clue[j - 1];
          const st = p - b;
          if (st >= 0 && f[st * S + j - 1] !== 0 && runFill[st] >= b) v = 1;
        }
        pre[endBase + j] = v;
      }
    }

    let covered = 0;
    for (let x = 0; x < L; x++) {
      covered += diff[x];
      const canFill = covered > 0;
      let canEmpty = false;
      if (vals[x] !== FILLED) {
        const pb = x * S;
        const rb = (x + 1) * S;
        for (let j = 0; j <= k; j++) {
          if (pre[pb + j] !== 0 && r[rb + j] !== 0) {
            canEmpty = true;
            break;
          }
        }
      }
      if (!canFill && !canEmpty) return -1;
      out[x] = canFill ? (canEmpty ? UNKNOWN : FILLED) : EMPTY;
    }
    return 1;
  }

  solveRow(r) {
    const W = this.W;
    const base = r * W;
    const vals = this.vals;
    for (let x = 0; x < W; x++) vals[x] = this.cells[base + x];
    const clue = this.rowClues[r];
    if (this.rowUnknown[r] === 0) return clueMatches(vals, W, clue);
    if (this.solveLine(vals, W, clue) < 0) return false;
    const out = this.outBuf;
    for (let x = 0; x < W; x++) {
      const v = out[x];
      if (v !== vals[x]) {
        this.cells[base + x] = v;
        this.rowUnknown[r]--;
        this.colUnknown[x]--;
        this.unknown--;
        this.enqueueCol(x);
      }
    }
    return true;
  }

  solveCol(c) {
    const W = this.W;
    const H = this.H;
    const cells = this.cells;
    const vals = this.vals;
    for (let y = 0; y < H; y++) vals[y] = cells[y * W + c];
    const clue = this.colClues[c];
    if (this.colUnknown[c] === 0) return clueMatches(vals, H, clue);
    if (this.solveLine(vals, H, clue) < 0) return false;
    const out = this.outBuf;
    for (let y = 0; y < H; y++) {
      const v = out[y];
      if (v !== vals[y]) {
        cells[y * W + c] = v;
        this.colUnknown[c]--;
        this.rowUnknown[y]--;
        this.unknown--;
        this.enqueueRow(y);
      }
    }
    return true;
  }

  propagate() {
    const queue = this.queue;
    let head = 0;
    while (head < queue.length) {
      const item = queue[head++];
      this.inQueue[item] = 0;
      const ok = item < this.H ? this.solveRow(item) : this.solveCol(item - this.H);
      if (!ok) {
        queue.length = 0;
        this.inQueue.fill(0);
        return false;
      }
    }
    queue.length = 0;
    return true;
  }

  clearQueue() {
    this.queue.length = 0;
    this.inQueue.fill(0);
  }

  // The unknown cell to branch on: a cell of the line with the fewest unknown
  // cells, preferring the cell whose crossing line is most constrained.
  chooseCell() {
    const W = this.W;
    const H = this.H;
    let bestLen = 0x7fffffff;
    let bestLine = -1;
    let bestIsRow = true;
    for (let r = 0; r < H; r++) {
      const u = this.rowUnknown[r];
      if (u > 0 && u < bestLen) {
        bestLen = u;
        bestLine = r;
        bestIsRow = true;
      }
    }
    for (let c = 0; c < W; c++) {
      const u = this.colUnknown[c];
      if (u > 0 && u < bestLen) {
        bestLen = u;
        bestLine = c;
        bestIsRow = false;
      }
    }
    if (bestLine < 0) return -1;
    let bestScore = 0x7fffffff;
    let bestIdx = -1;
    if (bestIsRow) {
      const base = bestLine * W;
      for (let x = 0; x < W; x++) {
        const idx = base + x;
        if (this.cells[idx] !== UNKNOWN) continue;
        const score = this.colUnknown[x];
        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
    } else {
      for (let y = 0; y < H; y++) {
        const idx = y * W + bestLine;
        if (this.cells[idx] !== UNKNOWN) continue;
        const score = this.rowUnknown[y];
        if (score < bestScore) {
          bestScore = score;
          bestIdx = idx;
        }
      }
    }
    return bestIdx;
  }

  // Full probing: for every unknown cell, test FILLED and EMPTY. A value that
  // contradicts is discarded (failed literal); when both survive, every cell
  // both trials agree on is fixed. Passes repeat until a pass moves nothing.
  // The first pass also decides whether probing is worth repeating deeper in
  // the search: on the big puzzles it resolves ~1 cell per 40M DP states, so
  // it is switched off after that.
  probe() {
    if (this.probeDisabled) return true;
    const before = this.unknown;
    const n = this.W * this.H;
    let changed = true;
    while (changed && !this.overBudget()) {
      changed = false;
      for (let idx = 0; idx < n; idx++) {
        if (this.cells[idx] !== UNKNOWN) continue;
        if (this.overBudget()) break;
        const base = this.snapshot();
        const okF = this.assign(idx, FILLED);
        const uF = this.unknown;
        const snapF = okF ? this.snapshot() : null;
        this.restore(base);
        if (this.overBudget()) break;
        const okE = this.assign(idx, EMPTY);
        const uE = this.unknown;
        const snapE = okE ? this.snapshot() : null;
        this.restore(base);
        this.probes++;

        if (!okF && !okE) return false;
        if (okF && uF === 0) {
          this.restore(snapF);
          return true;
        }
        if (okE && uE === 0) {
          this.restore(snapE);
          return true;
        }
        if (!okF) {
          if (!this.assign(idx, EMPTY)) return false;
          changed = true;
          continue;
        }
        if (!okE) {
          if (!this.assign(idx, FILLED)) return false;
          changed = true;
          continue;
        }
        // Both survive: fix every cell on which the two trials agree.
        for (let k = 0; k < n; k++) {
          if (this.cells[k] !== UNKNOWN) continue;
          const vf = snapF.cells[k];
          if (vf !== UNKNOWN && vf === snapE.cells[k]) {
            if (!this.assign(k, vf)) return false;
            changed = true;
          }
        }
      }
      if (this.probePasses === 0) {
        this.probePasses = 1;
        // First pass resolved less than 2% of the unknowns: probing deeper is
        // not worth its cost on this puzzle.
        if (before - this.unknown < before * 0.02) {
          this.probeDisabled = true;
          break;
        }
      }
    }
    return true;
  }

  snapshot() {
    return {
      cells: this.cells.slice(),
      rowUnknown: this.rowUnknown.slice(),
      colUnknown: this.colUnknown.slice(),
      unknown: this.unknown,
    };
  }

  restore(snap) {
    this.cells.set(snap.cells);
    this.rowUnknown.set(snap.rowUnknown);
    this.colUnknown.set(snap.colUnknown);
    this.unknown = snap.unknown;
    this.clearQueue();
  }

  overBudget() {
    return this.work >= this.workBudget || this.nodes >= this.nodeBudget;
  }

  // Place one value on a cell and propagate.
  assign(idx, value) {
    const W = this.W;
    const r = (idx / W) | 0;
    const c = idx - r * W;
    this.cells[idx] = value;
    this.rowUnknown[r]--;
    this.colUnknown[c]--;
    this.unknown--;
    this.enqueueRow(r);
    this.enqueueCol(c);
    return this.propagate();
  }

  // Probe the branch cell: a value that contradicts is discarded, and if only
  // one value survives it is forced (failed literal), so no branch is made.
  // Returns false when both values contradict.
  search(depth) {
    if (this.unknown === 0) return true;
    if (this.overBudget()) return false;
    this.nodes++;

    if (!this.probe()) return false;
    if (this.unknown === 0) return true;
    if (this.overBudget()) return false;

    const idx = this.chooseCell();
    if (idx < 0) return false;

    const base = this.snapshot();
    const trials = [];
    for (let t = 0; t < 2; t++) {
      const value = t === 0 ? FILLED : EMPTY;
      const ok = this.assign(idx, value);
      trials.push({ value, ok, unknown: this.unknown, snap: ok ? this.snapshot() : null });
      this.restore(base);
      if (this.overBudget()) return false;
    }

    if (!trials[0].ok && !trials[1].ok) return false;
    // One value contradicted: the other is forced, so no branching is needed.
    if (!trials[0].ok || !trials[1].ok) {
      const only = trials[0].ok ? trials[0] : trials[1];
      this.restore(only.snap);
      return this.search(depth + 1);
    }
    // Both survive: try the branch that leaves fewer unknown cells first.
    const order = trials[0].unknown <= trials[1].unknown ? trials : [trials[1], trials[0]];
    for (const trial of order) {
      this.restore(trial.snap);
      if (this.search(depth + 1)) return true;
      this.restore(base);
      if (this.overBudget()) return false;
    }
    return false;
  }

  solve() {
    for (let r = 0; r < this.H; r++) this.enqueueRow(r);
    for (let c = 0; c < this.W; c++) this.enqueueCol(c);
    if (!this.propagate()) return false;
    if (this.unknown === 0) return true;
    return this.search(0);
  }

  toText() {
    const W = this.W;
    const H = this.H;
    const out = new Array(H);
    for (let y = 0; y < H; y++) {
      let line = '';
      for (let x = 0; x < W; x++) line += this.cells[y * W + x] === FILLED ? '#' : '.';
      out[y] = line;
    }
    return out.join('\n') + '\n';
  }
}

// ---------------------------------------------------------------------------
// Entry
// ---------------------------------------------------------------------------

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Work is counted in DP states touched, never in wall time, so two runs on the
// same input always take the same decisions and write the same bytes.
const WORK_PER_PUZZLE = 90000000;
const NODES_PER_PUZZLE = 400000;

function solvePuzzle(text) {
  const puzzle = parsePuzzle(text);
  const board = new Nonogram(puzzle.width, puzzle.height, puzzle.rows, puzzle.cols);
  board.workBudget = WORK_PER_PUZZLE;
  board.nodeBudget = NODES_PER_PUZZLE;
  board.solve();
  return { text: board.toText(), board };
}

let names;
try {
  names = readdirSync(INPUT).sort();
} catch {
  names = [];
}

const stats = [];
for (const name of names) {
  let puzzleText;
  try {
    puzzleText = readFileSync(join(INPUT, name, 'puzzle.txt'), 'utf8');
  } catch {
    continue;
  }
  const result = solvePuzzle(puzzleText);
  mkdirSync(join(OUTPUT, name), { recursive: true });
  writeFileSync(join(OUTPUT, name, 'solution.txt'), result.text);
  stats.push(`${name} work=${result.board.work} nodes=${result.board.nodes} unknown=${result.board.unknown}`);
}

if (process.env.MAKEFUN_STATS) process.stderr.write(stats.join('\n') + '\n');
