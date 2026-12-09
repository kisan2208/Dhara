/**
 * Measures the photo checks against labelled photographs.
 *
 *   cd scripts
 *   node evaluate_vision.mjs --manifest ../eval/manifest.json            # dry run
 *   node evaluate_vision.mjs --manifest ../eval/manifest.json --live     # calls the model
 *
 * Reads local image files and calls the same functions the server calls, so it
 * needs no Appwrite project and touches no member's data. `--live` is the only
 * thing that spends anything: without it the manifest is validated, the pairs
 * are built and the harness is exercised, but no request leaves the machine.
 *
 * What this is not: training. There is no model here to train. The photo checks
 * are prompts to a hosted general-purpose vision model, and this script finds
 * out how well that does on your photographs. If a dedicated re-identification
 * model is trained later, pointing this at its output is how you would find out
 * whether it beats the prompt — which is the only comparison that matters.
 *
 * The manifest format is documented in docs/dhara-ai-dataset-spec.md.
 */
import { config } from 'dotenv';
config({ path: new URL('../.env', import.meta.url).pathname });

import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { inspectPhoto } from '../functions/api/src/lib/vision.js';
import { comparePhotos } from '../functions/api/src/lib/identity.js';
import {
  CATEGORIES,
  formatRate,
  report,
  scoreDetection,
  scoreIdentity,
} from '../functions/api/src/lib/evaluation.js';

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const at = argv.indexOf(`--${name}`);
  if (at < 0) return fallback;
  const next = argv[at + 1];
  return next && !next.startsWith('--') ? next : true;
};

const manifestPath = flag('manifest');
const live = flag('live') === true;
const maxPairs = Number(flag('max-pairs', 200));
const workflowFilter = flag('workflow');

if (!manifestPath) {
  console.error('Usage: node evaluate_vision.mjs --manifest <path> [--live] [--max-pairs N] [--workflow NEW_TREE_PLANTING|EXISTING_TREE_REGISTRATION]');
  process.exit(1);
}

const bold = (s) => `\u001b[1m${s}\u001b[0m`;
const dim = (s) => `\u001b[90m${s}\u001b[0m`;
const red = (s) => `\u001b[31m${s}\u001b[0m`;
const green = (s) => `\u001b[32m${s}\u001b[0m`;
const amber = (s) => `\u001b[33m${s}\u001b[0m`;

let problems = 0;
const complain = (m) => {
  console.log(`  ${red('✖')} ${m}`);
  problems++;
};

// ---------------------------------------------------------------------------
// Reading local files through the interface the server uses
// ---------------------------------------------------------------------------

/**
 * Stands in for Appwrite Storage, reading from disk.
 *
 * The vision functions take `storage` and ask it for bytes by id. Supplying a
 * disk-backed one means the code under test is byte-for-byte the code that
 * runs in production — no evaluation-only branch that could drift from it.
 */
function diskStorage(files) {
  return {
    getFileDownload: async (_bucket, id) => {
      const path = files.get(id);
      if (!path) throw Object.assign(new Error(`no file for ${id}`), { code: 404 });
      const bytes = await readFile(path);
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
  };
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

function validate(manifest, root) {
  const photos = Array.isArray(manifest.photos) ? manifest.photos : [];
  if (!photos.length) complain('the manifest lists no photos');

  const seen = new Set();
  const files = new Map();

  for (const p of photos) {
    if (!p.id) { complain('a photo has no id'); continue; }
    if (seen.has(p.id)) complain(`duplicate photo id "${p.id}"`);
    seen.add(p.id);

    if (!p.file) { complain(`photo "${p.id}" has no file`); continue; }
    const path = resolve(root, p.file);
    if (!existsSync(path)) { complain(`photo "${p.id}": no file at ${path}`); continue; }
    files.set(p.id, path);

    if (p.category && !CATEGORIES.includes(p.category)) {
      complain(`photo "${p.id}" has category "${p.category}"; expected one of ${CATEGORIES.join(', ')}`);
    }
    if (p.split && !['train', 'test'].includes(p.split)) {
      complain(`photo "${p.id}" has split "${p.split}"; expected train or test`);
    }
    if (!p.treeIdentity && !manifest.pairs) {
      complain(`photo "${p.id}" has no treeIdentity, so no comparison pairs can be built`);
    }
  }

  return { photos: photos.filter((p) => files.has(p.id)), files };
}

/**
 * Builds same-tree and different-tree pairs from the identity labels.
 *
 * Far less labelling work than writing pairs by hand: tag each photograph with
 * which tree it is of, and every pair follows. Different-tree pairs are drawn
 * from within a species where possible, because two photographs of unrelated
 * species are a comparison no honest system would get wrong and scoring them
 * would flatter the result.
 */
export function buildPairs(photos, { max = 200 } = {}) {
  const byTree = new Map();
  for (const p of photos) {
    if (!p.treeIdentity) continue;
    const list = byTree.get(p.treeIdentity) ?? [];
    list.push(p);
    byTree.set(p.treeIdentity, list);
  }

  const same = [];
  for (const [, list] of byTree) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        same.push({ a: list[i], b: list[j], sameTree: true });
      }
    }
  }

  // Hard negatives first: a different tree of the same species in the same
  // category is the comparison that actually tests the method.
  const trees = [...byTree.entries()];
  const hard = [];
  const easy = [];
  for (let i = 0; i < trees.length; i++) {
    for (let j = i + 1; j < trees.length; j++) {
      const a = trees[i][1][0];
      const b = trees[j][1][0];
      const pair = { a, b, sameTree: false };
      const sameSpecies =
        a.expected?.species && a.expected.species === b.expected?.species;
      const sameCategory = a.category && a.category === b.category;
      if (sameSpecies && sameCategory) hard.push(pair);
      else easy.push(pair);
    }
  }

  const different = [...hard, ...easy];
  const half = Math.floor(max / 2);
  return [...same.slice(0, half), ...different.slice(0, max - Math.min(half, same.length))].map(
    (pair) => ({
      ...pair,
      // A pair is held out only if both photographs are.
      split: pair.a.split === 'train' || pair.b.split === 'train' ? 'train' : 'test',
      category: pair.a.category ?? pair.b.category ?? 'unknown',
      hardNegative: !pair.sameTree && hard.includes(pair),
    }),
  );
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

const WORKFLOW_INTENT = {
  NEW_TREE_PLANTING: 'plant',
  EXISTING_TREE_REGISTRATION: 'register',
};

async function run() {
  const root = dirname(resolve(manifestPath));
  let manifest;
  try {
    manifest = JSON.parse(await readFile(resolve(manifestPath), 'utf8'));
  } catch (e) {
    console.error(`Could not read the manifest: ${e.message}`);
    process.exit(1);
  }

  console.log(bold('\nDhara photo-check evaluation'));
  console.log(dim(`  manifest  ${resolve(manifestPath)}`));
  console.log(dim(`  mode      ${live ? 'live — the model will be called' : 'dry run — nothing is sent'}`));

  console.log(bold('\nManifest'));
  const { photos, files } = validate(manifest, root);
  if (!problems) console.log(`  ${green('✔')} ${photos.length} photo(s), all present and labelled`);

  const heldOut = photos.filter((p) => p.split !== 'train').length;
  console.log(dim(`  ${heldOut} held out for scoring, ${photos.length - heldOut} marked as tuning data`));

  const byCategory = Object.fromEntries(
    CATEGORIES.map((c) => [c, photos.filter((p) => (p.category ?? 'unknown') === c).length]),
  );
  console.log(dim(`  by category: ${Object.entries(byCategory).map(([k, v]) => `${k} ${v}`).join(', ')}`));

  // The sapling-bias check, stated before any result: a set that is all
  // saplings cannot tell you anything about mature trees, however good the
  // numbers look.
  const sapling = byCategory.sapling + byCategory.young;
  const grown = byCategory.mature + byCategory.old;
  if (photos.length && grown === 0) {
    console.log(`  ${amber('!')} no mature or old trees in this set — results will say nothing about them`);
  } else if (photos.length && sapling > grown * 4) {
    console.log(`  ${amber('!')} ${sapling} young against ${grown} grown: heavily weighted toward saplings`);
  }

  const pairs = Array.isArray(manifest.pairs) && manifest.pairs.length
    ? manifest.pairs
        .map((p) => ({
          ...p,
          a: photos.find((x) => x.id === p.a),
          b: photos.find((x) => x.id === p.b),
        }))
        .filter((p) => p.a && p.b)
    : buildPairs(photos, { max: maxPairs });

  console.log(
    dim(
      `  ${pairs.length} comparison pair(s): `
        + `${pairs.filter((p) => p.sameTree).length} same-tree, `
        + `${pairs.filter((p) => !p.sameTree).length} different-tree `
        + `(${pairs.filter((p) => p.hardNegative).length} same species and age)`,
    ),
  );

  if (problems) {
    console.log(`\n${red(`${problems} manifest problem(s). Fix those first.`)}`);
    process.exit(1);
  }

  if (!live) {
    console.log(
      `\n${amber('Dry run.')} The manifest is valid and the pairs are built. `
        + `Add --live to call the model.\n`,
    );
    return;
  }

  if (!process.env.OPENROUTER_API_KEY) {
    console.log(`\n${red('OPENROUTER_API_KEY is not set, so nothing can be measured.')}`);
    process.exit(1);
  }

  const storage = diskStorage(files);
  const cfg = { 'vision.retry_delay_ms': 1500, ...(manifest.config ?? {}) };
  const workflows = workflowFilter ? [workflowFilter] : Object.keys(WORKFLOW_INTENT);

  for (const workflow of workflows) {
    const intent = WORKFLOW_INTENT[workflow];
    if (!intent) {
      console.log(`  ${red('✖')} unknown workflow "${workflow}"`);
      continue;
    }

    console.log(bold(`\n${workflow}`));
    console.log(dim(`  asking the model the "${intent}" questions`));

    // --- One photograph at a time: detection, species, condition, age ---
    const detectionCases = [];
    let n = 0;
    for (const photo of photos) {
      n++;
      process.stdout.write(`\r  reading photo ${n}/${photos.length}   `);
      const { verdict, meta } = await inspectPhoto({
        storage,
        bucketId: 'eval',
        fileId: photo.id,
        declaredSpecies: photo.declaredSpecies ?? '',
        intent,
        config: cfg,
        log: () => {},
      });
      detectionCases.push({
        expected: photo.expected ?? {},
        observed: verdict
          ? {
              isPlant: verdict.isPlant,
              species: verdict.species,
              health: photo.expected?.health ? undefined : undefined,
              maturity: verdict.maturity,
            }
          : {},
        category: photo.category ?? 'unknown',
        split: photo.split,
        unavailable: meta.status !== 'ok',
      });
    }
    process.stdout.write('\r' + ' '.repeat(40) + '\r');

    const unavailable = detectionCases.filter((c) => c.unavailable).length;
    if (unavailable) {
      console.log(
        `  ${amber('!')} the model could not answer for ${unavailable} of ${photos.length} photos; `
          + 'those are excluded',
      );
    }

    // --- Pairs: is it the same tree ---
    const identityCases = [];
    n = 0;
    for (const pair of pairs) {
      n++;
      process.stdout.write(`\r  comparing pair ${n}/${pairs.length}   `);
      const { comparison, meta } = await comparePhotos({
        storage,
        bucketId: 'eval',
        currentFileId: pair.b.id,
        originalFileId: pair.a.id,
        speciesName: pair.a.expected?.species ?? '',
        config: cfg,
        log: () => {},
      });
      if (meta.status !== 'ok') continue;
      identityCases.push({
        sameTree: pair.sameTree,
        verdict: comparison.verdict,
        confidence: comparison.confidence,
        category: pair.category,
        split: pair.split,
        hardNegative: pair.hardNegative,
      });
    }
    process.stdout.write('\r' + ' '.repeat(40) + '\r');

    const identity = scoreIdentity(identityCases);
    const detection = scoreDetection(detectionCases.filter((c) => !c.unavailable));
    const r = report({ workflow, identity, detection });

    console.log(bold('\n  Same-tree comparison'));
    console.log(`    false match (a different tree accepted) ${formatRate(identity.falseMatch)}`);
    console.log(`    false reject (the real tree accused)    ${formatRate(identity.falseReject)}`);
    console.log(`    recognised outright                     ${formatRate(identity.recall)}`);
    console.log(`    referred to a person                    ${formatRate(identity.referred)}`);
    console.log(`    photo unusable for comparison           ${formatRate(identity.unusableImages)}`);

    console.log(bold('\n  By tree category'));
    for (const category of CATEGORIES) {
      const c = identity.byCategory[category];
      if (!c.cases) {
        console.log(`    ${category.padEnd(8)} ${dim('no cases')}`);
        continue;
      }
      console.log(
        `    ${category.padEnd(8)} false match ${formatRate(c.falseMatch)}, `
          + `recognised ${formatRate(c.recall)}`,
      );
    }

    console.log(bold('\n  Single photograph'));
    console.log(`    saw a real tree when there was one      ${formatRate(detection.detection)}`);
    console.log(`    saw a tree when there was none          ${formatRate(detection.falsePositiveDetection)}`);
    console.log(`    species identified                      ${formatRate(detection.speciesExact)}`);
    console.log(`    species right or honestly unknown       ${formatRate(detection.speciesHonest)}`);
    console.log(`    ${red('species stated and wrong')}                ${formatRate(detection.speciesWrong)}`);
    console.log(`    age read correctly                      ${formatRate(detection.maturity)}`);
    console.log(`    ${red('dormant tree read as dead')}               ${formatRate(detection.dormantReadAsDead)}`);

    if (r.claims.length) {
      console.log(bold('\n  What this supports'));
      for (const c of r.claims) console.log(`    · ${c}`);
    }
    console.log(bold('\n  What it does not'));
    for (const c of r.caveats) console.log(`    ${amber('·')} ${c}`);
  }

  console.log('');
}

await run();
