// Runs the node:test suite and writes the counts status-report.mjs reads.
// The numbers come from the runner's own TAP summary, never from this file.
//   node scripts/test-run.mjs test/*.test.js
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const files = process.argv.slice(2);
const args = ['--test', '--test-reporter=tap', ...(files.length ? files : ['test/'])];
const run = spawnSync(process.execPath, args, { encoding: 'utf8', env: process.env });
const output = `${run.stdout || ''}\n${run.stderr || ''}`;
process.stdout.write(output);

const pass = Number((output.match(/^# pass (\d+)$/m) || [])[1] || 0);
const fail = Number((output.match(/^# fail (\d+)$/m) || [])[1] || 0);
const skipped = Number((output.match(/^# skipped (\d+)$/m) || [])[1] || 0);

writeFileSync(
    'test-results.json',
    JSON.stringify({ numPassedTests: pass, numFailedTests: fail, numSkippedTests: skipped, ranAt: new Date().toISOString() }, null, 2) + '\n'
);
console.log(`test-results.json: ${pass} passed, ${fail} failed, ${skipped} skipped`);
process.exit(run.status === null ? 1 : run.status);
