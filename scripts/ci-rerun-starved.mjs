#!/usr/bin/env node
// Reruns the jobs of a Verify run that GitHub never gave a runner.
//
// A hosted macOS job that waits about 15 minutes without a runner is cancelled with zero steps
// ("The job was not acquired by Runner of type hosted even after multiple attempts"), and the
// run then ends as a failure although no check ran. This script reruns only those runs. A run
// with a real failure, a run that a newer push replaced and a run that already had its retries
// are left alone.
//
// Usage: node scripts/ci-rerun-starved.mjs --repo owner/name --run-id 123 [--dry-run]
// It reads and reruns through the `gh` CLI, so GH_TOKEN needs `actions: write`.

import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const MAX_ATTEMPTS = 3;

const isStarved = (job) =>
  job.conclusion === 'cancelled' && (job.steps?.length ?? 0) === 0 && !job.runner_name;

/**
 * @param {{ run: object, jobs: object[], newestRunId: number|null, maxAttempts?: number }} input
 *   `run` and `jobs` are the REST API objects for the finished run and its latest attempt.
 *   `newestRunId` is the id of the newest run of the same workflow, branch and event.
 * @returns {{ rerun: boolean, reason: string, starved: string[] }}
 */
export function decideRerun({ run, jobs, newestRunId, maxAttempts = MAX_ATTEMPTS }) {
  const starved = jobs.filter(isStarved).map((job) => job.name);
  const skip = (reason) => ({ rerun: false, reason, starved });
  if (run.status !== 'completed') return skip('The run has not finished.');
  // A run that a newer push or a person cancelled ends as "cancelled", not "failure".
  if (run.conclusion !== 'failure') return skip(`The run ended as ${run.conclusion}.`);
  if (starved.length === 0) return skip('Every job that did not pass got a runner.');
  const real = jobs.filter(
    (job) => !isStarved(job) && !['success', 'skipped', 'neutral'].includes(job.conclusion),
  );
  if (real.length > 0) {
    const names = real.map((job) => `${job.name} (${job.conclusion})`).join(', ');
    return skip(`Other jobs failed after they started: ${names}.`);
  }
  if ((run.run_attempt ?? 1) >= maxAttempts) {
    return skip(`Attempt ${run.run_attempt} is the last one allowed.`);
  }
  // Rerunning a replaced run would enter the same concurrency group and cancel the newer run.
  if (newestRunId !== run.id) return skip('A newer run exists for this branch.');
  return {
    rerun: true,
    reason: `No runner was assigned to: ${starved.join(', ')}.`,
    starved,
  };
}

export function findNewestRunId(run, workflowRuns = []) {
  const headRepo = run.head_repository?.full_name ?? null;
  const match = workflowRuns.find((candidate) => {
    if (candidate.head_branch !== run.head_branch) return false;
    if (candidate.event !== run.event) return false;
    if (headRepo !== null) return (candidate.head_repository?.full_name ?? null) === headRepo;
    return true;
  });
  return match?.id ?? null;
}

function gh(args) {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
}

function parseArguments(argv) {
  const options = { dryRun: false };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--dry-run') options.dryRun = true;
    else if (argument === '--repo') options.repo = argv[(index += 1)];
    else if (argument === '--run-id') options.runId = argv[(index += 1)];
    else throw new Error(`Unknown argument: ${argument}`);
  }
  if (!/^[\w.-]+\/[\w.-]+$/.test(options.repo ?? '')) throw new Error('Pass --repo owner/name.');
  if (!/^\d+$/.test(options.runId ?? '')) throw new Error('Pass --run-id with a numeric run id.');
  return options;
}

function main() {
  const { repo, runId, dryRun } = parseArguments(process.argv.slice(2));
  const run = JSON.parse(gh(['api', `repos/${repo}/actions/runs/${runId}`]));
  const { jobs } = JSON.parse(
    gh(['api', `repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`]),
  );
  // The branch name comes from the pull request author, so it only ever travels as a
  // URL-encoded query value, never through a shell. Fetch a page of runs and match
  // head_repository.full_name so fork PRs using common branch names (like "main") do not collide.
  const query = new URLSearchParams({
    branch: run.head_branch ?? '',
    event: run.event,
    per_page: '30',
  });
  const newest = JSON.parse(
    gh(['api', `repos/${repo}/actions/workflows/${run.workflow_id}/runs?${query}`]),
  );
  const newestRunId = findNewestRunId(run, newest.workflow_runs ?? []);
  const decision = decideRerun({ run, jobs, newestRunId });
  console.log(`${decision.rerun ? 'Rerun' : 'No rerun'} for run ${runId}: ${decision.reason}`);
  if (decision.rerun && !dryRun) {
    gh(['run', 'rerun', runId, '--failed', '--repo', repo]);
    console.log(`Started attempt ${(run.run_attempt ?? 1) + 1} for the jobs that did not pass.`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
