# Nonogram Solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/sybl2710-creator/nonogram-solver-01-run-20261202/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/sybl2710-creator/nonogram-solver-01-run-20261202/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

Exact nonogram solver for the make.fun bounty "Build the best nonogram solver, 2 December 2026".

One program (`main.ts`, plain JavaScript, no dependencies) answers 10 nonogram
puzzles in a single run: exact DP line solver to a fixed point, adaptive
failed-literal probing, and deterministic DFS backtracking with a work-based
budget (no wall clock, no randomness — two runs are byte-identical).

## Run

```bash
node main.ts
```

Reads `/input/i001..i010/puzzle.txt`, writes `/output/<id>/solution.txt`
(`#` filled, `.` empty). Practice set: 6/10 solved (600,000), well above the
house baseline line-guess (200,000).

## Grade locally

```bash
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```
