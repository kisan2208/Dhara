/**
 * Deploys functions/api and sets its server-side variables.
 *
 *   cd scripts && npm run deploy
 *
 * Appwrite wants a gzipped tar of the function directory with the entrypoint
 * at a path relative to the archive root. node_modules is excluded: the
 * `commands` step installs dependencies on the build machine.
 */
import { config } from 'dotenv';
config({ path: new URL('../.env', import.meta.url).pathname });

import { Client, Functions } from 'node-appwrite';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const {
  APPWRITE_ENDPOINT,
  APPWRITE_PROJECT_ID,
  APPWRITE_API_KEY,
  OPENROUTER_API_KEY,
  NVIDIA_API_KEY,
  VISION_PROVIDER,
  VISION_BASE_URL,
  TASK_SECRET,
} =
  process.env;

if (!APPWRITE_ENDPOINT || !APPWRITE_PROJECT_ID || !APPWRITE_API_KEY) {
  console.error('Missing APPWRITE_* env vars. Fill in .env first.');
  process.exit(1);
}

const FUNCTION_ID = 'api';
const SOURCE = new URL('../functions/api', import.meta.url).pathname;

/**
 * When the missed-window sweep runs: 03:15 UTC daily.
 *
 * Daily rather than hourly because a missed period is a calendar-month event,
 * so finer granularity buys nothing and costs an execution every hour. Early
 * UTC morning is the quiet end of the Indian day, and the sweep is idempotent,
 * so a run that overlaps the previous one is harmless.
 */
const SWEEP_SCHEDULE = '15 3 * * *';

const client = new Client()
  .setEndpoint(APPWRITE_ENDPOINT)
  .setProject(APPWRITE_PROJECT_ID)
  .setKey(APPWRITE_API_KEY);

const functions = new Functions(client);

const ok = (m) => console.log(`  \u001b[32m+\u001b[0m ${m}`);
const warn = (m) => console.log(`  \u001b[33m!\u001b[0m ${m}`);

/**
 * Upserts a function variable.
 *
 * Appwrite has no upsert, and a duplicate key is a 409, so an existing
 * variable is deleted and recreated rather than left stale.
 */
/**
 * What is actually lost when a variable is missing.
 *
 * Previously every missing variable reported "AI checks will no-op", which is
 * true of one of them. A deployment without TASK_SECRET was told its AI was
 * broken, and the thing that really was broken — nobody can trigger the
 * scheduled tasks by hand — went unmentioned.
 */
const MISSING_COST = {
  OPENROUTER_API_KEY: 'not using OpenRouter',
  NVIDIA_API_KEY: 'not using NVIDIA NIM',
  VISION_PROVIDER: 'provider picked from whichever key is set',
  VISION_BASE_URL: 'using the provider\'s hosted API, not a local container',
  TASK_SECRET: 'the sweep and recheck cannot be triggered by hand, only by Appwrite\'s schedule',
  APPWRITE_API_KEY: 'the function cannot reach the database at all',
};

async function setVariable(key, value) {
  if (!value) {
    const cost = MISSING_COST[key];
    warn(`${key} not set in .env — skipping${cost ? ` (${cost})` : ''}`);
    return;
  }
  try {
    const existing = await functions.listVariables(FUNCTION_ID);
    const hit = existing.variables.find((v) => v.key === key);
    if (hit) await functions.deleteVariable(FUNCTION_ID, hit.$id);
  } catch (e) {
    warn(`could not list variables: ${e.message}`);
  }
  try {
    await functions.createVariable(FUNCTION_ID, key, value, true);
    ok(`variable ${key} (secret)`);
  } catch (e) {
    warn(`variable ${key} -> [${e.code}] ${e.message}`);
  }
}

async function removeVariable(key) {
  try {
    const existing = await functions.listVariables(FUNCTION_ID);
    const hit = existing.variables.find((v) => v.key === key);
    if (!hit) return;
    await functions.deleteVariable(FUNCTION_ID, hit.$id);
    ok(`removed stale variable ${key}`);
  } catch (e) {
    warn(`could not remove ${key}: ${e.message}`);
  }
}

/**
 * Puts the daily sweep on the function's schedule.
 *
 * Every current setting is read back and passed explicitly alongside the new
 * schedule. `functions.update` is a PUT over the whole resource, so relying on
 * omitted arguments to mean "leave alone" would risk clearing the entrypoint,
 * the build command or the execute permissions — which would take the whole API
 * down, not just the sweep.
 *
 * A failure here is a warning, not a fatal error: the code deploy is the
 * important part, and the schedule can be set in the console in two clicks.
 */
async function setSchedule(fn) {
  if (fn.schedule === SWEEP_SCHEDULE) {
    ok(`schedule already "${SWEEP_SCHEDULE}" (daily missed-window sweep)`);
    return;
  }
  try {
    await functions.update(
      FUNCTION_ID,
      fn.name,
      fn.runtime,
      fn.execute,
      fn.events,
      SWEEP_SCHEDULE,
      fn.timeout,
      fn.enabled,
      fn.logging,
      fn.entrypoint,
      fn.commands,
      fn.scopes,
    );
    ok(`schedule set to "${SWEEP_SCHEDULE}" (daily missed-window sweep)`);
  } catch (e) {
    warn(`could not set the schedule -> [${e.code}] ${e.message}`);

    // A plan without cron cannot be talked round in the console either, so
    // pointing there would send an operator to repeat the same refusal. On
    // that plan the only way to run the nightly work is to call it from
    // outside, which is exactly what TASK_SECRET exists for.
    const planLimited = e.code === 403 || /plan|cron/i.test(String(e.message));
    if (planLimited) {
      warn('this plan has no cron, so the console will refuse it too. Nothing runs');
      warn('nightly until you trigger it from outside. Set TASK_SECRET in .env,');
      warn('redeploy, then call it on a schedule you control:');
      warn(
        `  curl -X POST '${APPWRITE_ENDPOINT}/functions/${FUNCTION_ID}/executions' \\`,
      );
      warn(`    -H 'X-Appwrite-Project: ${APPWRITE_PROJECT_ID}' \\`);
      warn("    -H 'content-type: application/json' \\");
      warn(
        '    -d \'{"path":"/tasks/sweep","method":"POST","headers":{"x-dhara-task-key":"<TASK_SECRET>"}}\'',
      );
      warn('run /tasks/recheck the same way, or both at once with no path at all.');
    } else {
      warn(
        `set it by hand: Console -> Functions -> ${FUNCTION_ID} -> Settings -> ` +
          `Schedule (CRON) -> ${SWEEP_SCHEDULE}`,
      );
    }
  }
}

async function main() {
  console.log(`\u001b[1mDeploying ${FUNCTION_ID}\u001b[0m -> ${APPWRITE_PROJECT_ID}\n`);

  let fn;
  try {
    fn = await functions.get(FUNCTION_ID);
    ok(`function ${FUNCTION_ID} found (runtime ${fn.runtime})`);
  } catch (e) {
    console.error(
      `\nFunction "${FUNCTION_ID}" does not exist (${e.code}). Create it in the ` +
        'console first: Functions -> Create, ID "api", runtime Node 22, ' +
        'entrypoint src/main.js, execute access "Any".',
    );
    process.exit(1);
  }

  await setVariable('APPWRITE_API_KEY', APPWRITE_API_KEY);
  // Two providers, same API shape. Whichever key is present decides; see
  // resolveProvider in functions/api/src/lib/vision.js.
  await setVariable('OPENROUTER_API_KEY', OPENROUTER_API_KEY);
  await setVariable('NVIDIA_API_KEY', NVIDIA_API_KEY);
  await setVariable('VISION_PROVIDER', VISION_PROVIDER);
  await setVariable('VISION_BASE_URL', VISION_BASE_URL);
  if (!OPENROUTER_API_KEY && !NVIDIA_API_KEY && !VISION_BASE_URL) {
    warn('no vision provider configured — photo checks will no-op and submissions');
    warn('will ride on GPS, pHash and ML Kit alone. Set NVIDIA_API_KEY (nvapi-…)');
    warn('or OPENROUTER_API_KEY in .env, then redeploy.');
  }
  // Lets an operator trigger the missed-window sweep by hand. The scheduled
  // run does not need it — Appwrite's own trigger is recognised instead — so a
  // deployment without it still sweeps, it just cannot be poked manually.
  await setVariable('TASK_SECRET', TASK_SECRET);
  if (!TASK_SECRET) {
    warn('generate one with: openssl rand -hex 32');
  }

  // Providers that were removed. Left in place they would sit in the function's
  // environment as dead secrets.
  await removeVariable('GEMINI_API_KEY');
  await removeVariable('OPENCODE_API_KEY');

  await setSchedule(fn);

  const archive = join(tmpdir(), `dhara-api-${Date.now()}.tar.gz`);
  execFileSync('tar', ['--exclude=node_modules', '-czf', archive, '-C', SOURCE, '.']);

  const bytes = readFileSync(archive);
  ok(`packed ${(bytes.length / 1024).toFixed(0)} KB`);

  try {
    const deployment = await functions.createDeployment(
      FUNCTION_ID,
      new File([bytes], 'code.tar.gz', { type: 'application/gzip' }),
      true,
      'src/main.js',
      'npm install',
    );
    ok(`deployment ${deployment.$id} (${deployment.status})`);
    console.log(
      '\n\u001b[32mUploaded.\u001b[0m Appwrite is building it now — watch the ' +
        'console for "ready" (usually under a minute).',
    );
  } catch (e) {
    warn(`deployment failed -> [${e.code}] ${e.message}`);
    process.exit(1);
  } finally {
    rmSync(archive, { force: true });
  }
}

main().catch((e) => {
  console.error('\nFATAL', e);
  process.exit(1);
});
