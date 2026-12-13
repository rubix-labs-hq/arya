import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decideRerun, findNewestRunId, MAX_ATTEMPTS } from './ci-rerun-starved.mjs';

// Shapes copied from real Verify runs in this repository on 2026-12-08.
const passed = (name) => ({ name, conclusion: 'success', runner_name: 'GitHub Actions 1', steps: [{}, {}] });
const starved = (name) => ({ name, conclusion: 'cancelled', runner_name: '', steps: [] });
const failed = (name) => ({ name, conclusion: 'failure', runner_name: 'GitHub Actions 2', steps: [{}, {}] });
const stopped = (name) => ({ name, conclusion: 'cancelled', runner_name: 'GitHub Actions 3', steps: [{}, {}] });
const run = (overrides = {}) => ({
  id: 48170595963,
  status: 'completed',
  conclusion: 'failure',
  run_attempt: 1,
  ...overrides,
});

test('a run whose only problem is a job without a runner is rerun', () => {
  const decision = decideRerun({
    run: run(),
    jobs: [passed('browser'), passed('native-tests'), passed('native-apps'), starved('native-scripts')],
    newestRunId: 48170595963,
  });
  assert.equal(decision.rerun, true);
  assert.deepEqual(decision.starved, ['native-scripts']);
  assert.match(decision.reason, /native-scripts/);
});

test('several jobs without a runner are rerun together', () => {
  const decision = decideRerun({
    run: run({ id: 48141759480 }),
    jobs: [starved('native-scripts'), passed('native-apps'), starved('native-tests'), starved('browser')],
    newestRunId: 48141759480,
  });
  assert.equal(decision.rerun, true);
  assert.deepEqual(decision.starved, ['native-scripts', 'native-tests', 'browser']);
});

test('a real test failure is never rerun, even next to a job without a runner', () => {
  const onlyFailure = decideRerun({
    run: run({ id: 48014811185 }),
    jobs: [failed('browser'), passed('native-apps'), passed('native-tests'), passed('native-scripts')],
    newestRunId: 48014811185,
  });
  assert.equal(onlyFailure.rerun, false);
  const mixed = decideRerun({
    run: run(),
    jobs: [failed('browser'), starved('native-scripts')],
    newestRunId: 48170595963,
  });
  assert.equal(mixed.rerun, false);
  assert.match(mixed.reason, /browser \(failure\)/);
});

test('a job that was stopped after it started counts as a real problem', () => {
  const decision = decideRerun({
    run: run(),
    jobs: [stopped('native-apps'), starved('native-scripts')],
    newestRunId: 48170595963,
  });
  assert.equal(decision.rerun, false);
});

test('a run that a newer push replaced or a person cancelled is left alone', () => {
  const cancelled = decideRerun({
    run: run({ id: 48098188522, conclusion: 'cancelled' }),
    jobs: [starved('browser'), starved('native-apps'), starved('native-scripts'), starved('native-tests')],
    newestRunId: 48098188522,
  });
  assert.equal(cancelled.rerun, false);
  const replaced = decideRerun({
    run: run(),
    jobs: [passed('browser'), starved('native-scripts')],
    newestRunId: 48175262665,
  });
  assert.equal(replaced.rerun, false);
  assert.match(replaced.reason, /newer run/);
});

test('retries stop at the attempt limit', () => {
  const jobs = [passed('browser'), starved('native-scripts')];
  const second = decideRerun({ run: run({ run_attempt: MAX_ATTEMPTS - 1 }), jobs, newestRunId: 48170595963 });
  assert.equal(second.rerun, true);
  const last = decideRerun({ run: run({ run_attempt: MAX_ATTEMPTS }), jobs, newestRunId: 48170595963 });
  assert.equal(last.rerun, false);
});

test('green and unfinished runs are left alone', () => {
  const jobs = [passed('browser')];
  assert.equal(decideRerun({ run: run({ conclusion: 'success' }), jobs, newestRunId: 48170595963 }).rerun, false);
  assert.equal(
    decideRerun({ run: run({ status: 'in_progress', conclusion: null }), jobs, newestRunId: 48170595963 }).rerun,
    false,
  );
});

test('findNewestRunId isolates fork PRs sharing the same branch name via head_repository.full_name', () => {
  const forkARun = run({
    id: 100,
    event: 'pull_request',
    head_branch: 'main',
    head_repository: { full_name: 'alice/arya' },
  });
  const forkBRun = run({
    id: 200,
    event: 'pull_request',
    head_branch: 'main',
    head_repository: { full_name: 'bob/arya' },
  });
  const forkANewer = run({
    id: 150,
    event: 'pull_request',
    head_branch: 'main',
    head_repository: { full_name: 'alice/arya' },
  });

  // A newer run from another fork on the same branch name must not block fork A's rerun.
  assert.equal(findNewestRunId(forkARun, [forkBRun, forkARun]), 100);
  // A newer run from the same fork on the same branch supersedes fork A's earlier run.
  assert.equal(findNewestRunId(forkARun, [forkBRun, forkANewer, forkARun]), 150);
});
