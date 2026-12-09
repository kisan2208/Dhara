/**
 * Server-side photo verification.
 *
 * Why this exists: the client already runs ML Kit and sends `plantConfidence`,
 * but that number is produced by the app and can be anything a patched APK
 * wants it to be. It is a UX hint, not evidence. This module asks a vision
 * model on the server what is actually in the photo, and that answer is the one
 * credits are decided on.
 *
 * One provider: OpenRouter, model `vision.model` (default
 * nvidia/nemotron-3.5-super-vl:free). It is OpenAI-compatible, so swapping
 * models is a config change, not a code change.
 *
 * When the model cannot answer (no key, outage, daily free-tier cap, timeout)
 * [inspectPhoto] reports `status: 'unavailable'` and the caller applies
 * `vision.on_unavailable`: `approve` falls back to the GPS + pHash + ML Kit
 * checks that existed before, `review` holds the submission for a person.
 *
 * The pure functions ([parseVerdict], [decide], [onUnavailable]) carry all the
 * judgement and are unit tested without a network.
 */

import { normaliseHealth } from './health.js';
import { normaliseMaturity } from './maturity.js';

/**
 * Which inference provider to talk to, resolved from the environment.
 *
 * Both providers speak the same OpenAI-shaped chat-completions API, so only
 * three things actually differ: the URL, which variable holds the key, and one
 * request field that only OpenRouter understands. Everything else in this
 * module is provider-agnostic.
 *
 *   OPENROUTER_API_KEY  OpenRouter. The incumbent, and first in precedence so
 *                       an existing deployment keeps behaving exactly as it did.
 *   NVIDIA_API_KEY      NVIDIA's hosted catalogue (`nvapi-…` keys).
 *   VISION_BASE_URL     Overrides the URL, for a NIM container you run
 *                       yourself. That needs no key, so it is also the one way
 *                       to run the checks with no credentials at all.
 *   VISION_PROVIDER     Names the provider outright, for the case where more
 *                       than one key is present and precedence would guess.
 *
 * Resolved per call rather than once at import, because a function instance is
 * reused across executions and reading the environment at module load would
 * freeze whatever was set the first time.
 */
const PROVIDERS = {
  openrouter: {
    url: 'https://openrouter.ai/api/v1/chat/completions',
    keyVar: 'OPENROUTER_API_KEY',
    // nvidia/nemotron-3.5-super-vl, served free through OpenRouter.
    defaultModel: 'nvidia/nemotron-3.5-super-vl:free',
  },
  nvidia: {
    url: 'https://integrate.api.nvidia.com/v1/chat/completions',
    keyVar: 'NVIDIA_API_KEY',
    // The vision-language Nemotron on NVIDIA's own catalogue. Note the model
    // ids are not interchangeable with OpenRouter's slugs — no `:free`
    // suffix, and the names differ.
    defaultModel: 'nvidia/nemotron-nano-12b-v2-vl',
  },
};

export function resolveProvider() {
  const named = String(process.env.VISION_PROVIDER || '').toLowerCase();
  const name = PROVIDERS[named]
    ? named
    : process.env.OPENROUTER_API_KEY
      ? 'openrouter'
      : process.env.NVIDIA_API_KEY
        ? 'nvidia'
        : 'openrouter';

  const spec = PROVIDERS[name];
  return {
    name,
    // A self-hosted container is reached by URL and authenticates by not being
    // on the public internet, so the key stays optional there.
    url: process.env.VISION_BASE_URL
      ? `${String(process.env.VISION_BASE_URL).replace(/\/+$/, '')}/chat/completions`
      : spec.url,
    key: process.env[spec.keyVar] || null,
    keyVar: spec.keyVar,
    defaultModel: spec.defaultModel,
    // `reasoning` is an OpenRouter extension. vLLM, which backs NIM, rejects
    // unknown top-level fields, so sending it would fail every call.
    isOpenRouter: name === 'openrouter',
    selfHosted: Boolean(process.env.VISION_BASE_URL),
  };
}

/**
 * The questions to ask about one photograph.
 *
 * [intent] decides which questions make sense, and getting this wrong is not a
 * small matter. The original version of this prompt told the model "this is a
 * newly planted sapling, so freshly disturbed soil is expected" and asked
 * whether the ground showed signs of recent planting — for every submission.
 * Pointed at a mature tree somebody is registering, that question has no good
 * answer: the honest "no" read as failed planting evidence, and a tree that has
 * stood for thirty years looked like a fraudulent plant.
 *
 *   plant     A sapling the member says they have just planted. Fresh soil and
 *             a small stem are expected, and their absence is worth noting.
 *   register  A tree that was already standing. Nothing about the ground is
 *             expected, the size is whatever it is, and the species may not be
 *             identifiable at all.
 *   verify    A check-in on a tree already on the books, of either origin.
 *
 * `isFreshlyPlanted` is asked only for `plant`. Asking a question whose answer
 * cannot inform the decision spends tokens and invites the model to invent one.
 */
export function buildPrompt(declaredSpecies, isVerify = false, intent = null) {
  // Back-compatible with the two-argument form: callers that passed only
  // `isVerify` still get the behaviour they had.
  const kind = intent ?? (isVerify ? 'verify' : 'plant');
  const planting = kind === 'plant';
  const registering = kind === 'register';

  const context = planting
    ? 'This is a newly planted sapling, so a small stem and freshly disturbed soil are expected.'
    : registering
      ? [
          'This is a tree that was already growing when the member registered it.',
          'It may be any size or age, from a young tree to a very old one. Do NOT',
          'expect disturbed soil, a stake, or any sign of recent planting — their',
          'absence is normal and is not a problem.',
        ].join('\n')
      : 'This is a periodic check-in on a tree already in the programme, so an established plant is expected.';

  return [
    registering
      ? 'You are checking a photograph of an existing tree submitted to an environmental monitoring programme.'
      : 'You are verifying a photo submitted to a tree-planting rewards programme.',
    'Real credits are paid out on your answer, so be strict but fair.',
    '',
    declaredSpecies
      ? `The member says this is a ${declaredSpecies}.`
      : 'The member has not named a species.',
    context,
    '',
    'Answer these:',
    '- isPlant: is there a real, living plant or tree in frame?',
    '- isRealPhoto: is this a photograph of a real scene, rather than a photo',
    '  of a screen, a printed picture, or a digitally generated image?',
    ...(planting
      ? ['- isFreshlyPlanted: does the ground show signs of recent planting?']
      : []),
    '- maturity: one of "sapling", "young", "mature", "old", "unknown" —',
    '  roughly how old the tree looks. Use "unknown" freely; a close-up of',
    '  foliage with no trunk or ground in frame cannot support a judgement.',
    '- health: one of "healthy", "needs_care", "damaged", "leafless_dormant",',
    '  "dead_suspected", "uncertain", describing what you can see.',
    '  Use "leafless_dormant" when the tree is bare of leaves but the trunk and',
    '  branches look like a living tree — that is the normal winter and dry',
    '  season state of many species, and is NOT the same as dead.',
    '  Use "dead_suspected" only when there is no sign of life in the structure',
    '  itself. Use "uncertain" when the photo cannot support a reading.',
    '- healthConfidence: 0 to 1, how certain you are of that condition.',
    '- healthEvidence: up to four short notes on what you actually see —',
    '  leaves, stem, trunk, branches, dryness, visible damage.',
    '- species: what species does the tree appear to be? Use the empty string',
    '  if you genuinely cannot tell. A wrong species is worse than no species:',
    '  it is recorded against this tree for its whole life.',
    '- speciesMatches: is that consistent with what the member said? Use null',
    '  if they named nothing, or if you could not identify the species.',
    // Confidence is in the assessment, not in the photo being genuine. Asking
    // for genuineness instead inverts the scale: a blatant fake comes back as
    // 0, which reads as "no idea" and would hold it for review rather than
    // rejecting it. The booleans above carry the verdict; this says how much
    // to trust them.
    '- confidence: 0 to 1, how certain you are of the answers above.',
    '  Use a high value when the photo is clear and your reading is obvious,',
    '  whether that reading is good or bad for the user. Use a low value only',
    '  when the photo is genuinely ambiguous — blurry, dark, or badly framed.',
    '- concerns: short notes on anything that looks wrong. Empty if nothing.',
    '',
    'A plant that is simply different from the declared species is an honest',
    'mistake, not fraud. A photo of a screen is fraud.',
    registering
      ? 'A tree being old, hollow, leafless or damaged is not a problem either — '
        + 'the programme monitors trees in every condition, and recording an '
        + 'ailing tree accurately is the point.'
      : '',
    '',
    'Reply with ONLY a JSON object with exactly these keys: isPlant,',
    `isRealPhoto,${planting ? ' isFreshlyPlanted,' : ''} maturity, health,`,
    'healthConfidence, healthEvidence, species, speciesMatches, confidence,',
    'concerns. No markdown, no commentary.',
  ]
    .filter((line) => line !== '')
    .join('\n');
}

/** Models like to wrap JSON in a markdown fence even when told not to. */
export function unfence(text) {
  const s = String(text ?? '');
  const m = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  return (m ? m[1] : s).trim();
}

/**
 * Turns whatever came back into a usable verdict.
 *
 * Tolerant on purpose: a missing or malformed field degrades to "unknown"
 * rather than throwing. A parse failure here would otherwise reject a
 * legitimate submission for a reason that has nothing to do with the photo.
 */
export function parseVerdict(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(unfence(raw));
    } catch {
      return null;
    }
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;

  const bool = (v) => (typeof v === 'boolean' ? v : null);
  const n = Number(data.confidence);

  return {
    isPlant: bool(data.isPlant),
    isRealPhoto: bool(data.isRealPhoto),
    isFreshlyPlanted: bool(data.isFreshlyPlanted),
    species: typeof data.species === 'string' ? data.species.slice(0, 64) : '',
    speciesMatches: bool(data.speciesMatches),
    // Normalised through lib/maturity.js, so an off-script word becomes
    // 'unknown' rather than being stored as the model wrote it. Absent on an
    // older answer, which reads as '' — "not asked" — rather than 'unknown'.
    maturity: data.maturity === undefined ? '' : normaliseMaturity(data.maturity),
    // The condition read off this single photograph. Absent reads as '' —
    // "not asked" — which is distinct from 'uncertain', meaning asked and
    // unreadable. Registration depends on this: a tree that joins the
    // programme already standing has no later comparison to lean on, so if
    // the model is not asked here its condition is only ever the member's own
    // word for it.
    health: data.health === undefined ? '' : normaliseHealth(data.health),
    healthConfidence: (() => {
      const h = Number(data.healthConfidence);
      return Number.isFinite(h) ? Math.min(1, Math.max(0, h)) : 0;
    })(),
    healthEvidence: Array.isArray(data.healthEvidence)
      ? data.healthEvidence
          .filter((c) => typeof c === 'string' && c.trim())
          .map((c) => c.trim().slice(0, 160))
          .slice(0, 4)
      : [],
    confidence: Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0,
    concerns: Array.isArray(data.concerns)
      ? data.concerns.filter((c) => typeof c === 'string').slice(0, 6)
      : [],
  };
}

/**
 * Maps a verdict onto what to do about it.
 *
 * `reject` is reserved for the cases the model is confident are not genuine
 * photographs. Everything else that looks off becomes `review`: the submission
 * still counts, credits are simply withheld until a person looks. Treating
 * uncertainty as rejection is how honest users get punished for a bad angle.
 *
 * @returns {{action: 'approve'|'review'|'reject', reasons: string[], confidence: number}}
 */
export function decide(verdict, config = {}) {
  if (!verdict) return { action: 'approve', reasons: [], confidence: 0 };

  const min = numOr(config['vision.ai_confidence_min'], 0.6);
  const hardReject = config['vision.ai_hard_reject'] !== false;
  const reasons = [];

  // A photo of a screen is the cheat this check exists to catch. Confidence is
  // read as confidence in the judgement.
  if (verdict.isRealPhoto === false && verdict.confidence >= min && hardReject) {
    return {
      action: 'reject',
      reasons: ['ai_screen_photo'],
      confidence: verdict.confidence,
    };
  }

  if (verdict.isPlant === false) {
    if (verdict.confidence >= min && hardReject) {
      return {
        action: 'reject',
        reasons: ['ai_not_a_plant'],
        confidence: verdict.confidence,
      };
    }
    reasons.push('ai_not_a_plant');
  }

  // Never a rejection: picking the wrong species from the list is a mistake
  // anyone makes, and the tree is still real.
  if (verdict.speciesMatches === false) reasons.push('ai_species_mismatch');

  if (verdict.isRealPhoto === false) reasons.push('ai_screen_photo');

  if (verdict.confidence < min) reasons.push('ai_low_confidence');

  return {
    action: reasons.length ? 'review' : 'approve',
    reasons: [...new Set(reasons)],
    confidence: verdict.confidence,
  };
}

/**
 * What to do when the model could not give an opinion.
 *
 * `approve` (the default) keeps honest users moving: the submission rides on
 * the GPS, pHash and ML Kit checks. The cost is that a cheater who lands in an
 * outage window is not checked. `review` closes that gap by holding everything,
 * at the price of every outage filling the admin queue. It is a config switch
 * because the right answer depends on how reliable the provider turns out to
 * be.
 */
export function onUnavailable(config = {}) {
  const hold = String(config['vision.on_unavailable'] ?? 'approve') === 'review';
  return {
    action: hold ? 'review' : 'approve',
    reasons: hold ? ['ai_unavailable'] : [],
    confidence: 0,
  };
}

/** Compact note stored on the row so a reviewer can see what the model said. */
export function summarise(verdict) {
  if (!verdict) return '';
  const parts = [
    `conf=${verdict.confidence.toFixed(2)}`,
    `plant=${verdict.isPlant ?? '?'}`,
    `real=${verdict.isRealPhoto ?? '?'}`,
  ];
  if (verdict.species) parts.push(`species=${verdict.species}`);
  if (verdict.speciesMatches !== null) parts.push(`match=${verdict.speciesMatches}`);
  if (verdict.maturity) parts.push(`maturity=${verdict.maturity}`);
  if (verdict.health) {
    parts.push(`health=${verdict.health}`);
    parts.push(`healthConf=${verdict.healthConfidence.toFixed(2)}`);
  }
  if (verdict.healthEvidence?.length) parts.push(`cond=${verdict.healthEvidence.join('; ')}`);
  if (verdict.concerns.length) parts.push(`concerns=${verdict.concerns.join('; ')}`);
  return parts.join(' ').slice(0, 1024);
}

function numOr(value, fallback) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  return Number.isFinite(n) ? n : fallback;
}

export { numOr as modelNum };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function mimeOf(bytes) {
  // PNG magic number; everything the app uploads is re-encoded as JPEG.
  return bytes[0] === 0x89 && bytes[1] === 0x50 ? 'image/png' : 'image/jpeg';
}

/** A 429 that is the daily free-tier cap will not clear in a second. */
function isDailyCap(status, bodyText) {
  return status === 429 && /per-day|daily|free-models-per-day/i.test(bodyText);
}

/** The API key, or null. Kept in one place so no caller logs it by accident. */
export function modelKey() {
  const p = resolveProvider();
  // A container you run yourself needs no key, so its absence is not a reason
  // to skip the call.
  return p.key || (p.selfHosted ? 'self-hosted' : null);
}

/** Provider name recorded on every `ai_inspections` row. */
export function providerName() {
  return resolveProvider().name;
}

/**
 * One completion request, with the retry and give-up rules every photo check
 * shares.
 *
 * Extracted so the identity comparison in lib/identity.js does not carry a
 * second copy of this loop — two copies of "which failures are worth retrying"
 * is how one of them ends up retrying a daily cap forever. Behaviour is exactly
 * what inspectPhoto did inline: one retry for a transient failure, a per-attempt
 * timeout so a slow first try cannot starve the second, and no retry for a
 * daily cap or a 4xx of our own making.
 *
 * Never throws. Returns whatever [parse] made of the answer, or null, and
 * records the reason in [meta].
 */
export async function requestCompletion({
  payload,
  model,
  timeoutMs,
  retryDelayMs,
  parse,
  meta,
  log = () => {},
}) {
  const provider = resolveProvider();
  const key = modelKey();
  if (!key) {
    meta.error = `${provider.keyVar} not set`;
    log(`vision: ${meta.error}`);
    return null;
  }

  // A model id carrying OpenRouter's `:free` suffix will be refused by any
  // other provider. Worth naming, because the failure otherwise arrives as an
  // opaque 400 and the cause is one stale config value.
  if (!provider.isOpenRouter && /:free$/.test(String(model))) {
    log(
      `vision: "${model}" is an OpenRouter slug but the provider is ${provider.name}; ` +
        `set vision.model to a ${provider.name} id such as "${provider.defaultModel}"`,
    );
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    meta.attempts = attempt;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(provider.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${key}`,
          // Attribution header OpenRouter reads for its dashboard. Other
          // providers have no use for it.
          ...(provider.isOpenRouter ? { 'x-title': 'Dhara' } : {}),
        },
        signal: controller.signal,
        body: payload,
      });

      const text = await res.text();

      if (!res.ok) {
        meta.error = `HTTP ${res.status}`;
        log(`vision: ${model} returned ${res.status}`);
        const transient =
          [429, 500, 502, 503, 504].includes(res.status) && !isDailyCap(res.status, text);
        if (transient && attempt === 1) {
          await sleep(retryDelayMs);
          continue;
        }
        if (isDailyCap(res.status, text)) meta.error = 'daily free-model cap reached';
        break;
      }

      let content = '';
      try {
        content = JSON.parse(text)?.choices?.[0]?.message?.content ?? '';
      } catch {
        // Falls through to the empty-content handling below.
      }

      const parsed = parse(content);
      if (parsed) return parsed;

      meta.error = content ? 'unparseable model output' : 'empty model output';
      log(`vision: ${model} ${meta.error}`);
      if (attempt === 1) {
        await sleep(retryDelayMs);
        continue;
      }
      break;
    } catch (e) {
      meta.error = e.name === 'AbortError' ? 'timed out' : e.message;
      log(`vision: ${model} ${meta.error}`);
      if (attempt === 1) {
        await sleep(retryDelayMs);
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

/**
 * Downloads the uploaded photo and asks the model about it.
 *
 * Never throws. Result shape:
 *   { verdict, meta: { status, provider, model, latencyMs, attempts, error } }
 * where status is 'ok', 'skipped' (turned off in config) or 'unavailable'.
 */
export async function inspectPhoto({
  storage,
  bucketId,
  fileId,
  declaredSpecies = '',
  isVerify = false,
  // 'plant' | 'register' | 'verify'. Decides which questions are asked; see
  // buildPrompt. Falls back to the isVerify flag for older callers.
  intent = null,
  config = {},
  log = () => {},
}) {
  const provider = resolveProvider();
  const model = String(config['vision.model'] || provider.defaultModel);
  const meta = {
    status: 'unavailable',
    provider: provider.name,
    model,
    latencyMs: 0,
    attempts: 0,
    error: '',
  };

  if (config['vision.ai_enabled'] === false) {
    meta.status = 'skipped';
    return { verdict: null, meta };
  }

  if (!modelKey()) {
    meta.error = `${provider.keyVar} not set`;
    log(`vision: ${meta.error}`);
    return { verdict: null, meta };
  }

  const timeoutMs = numOr(config['vision.timeout_ms'], 12000);
  const retryDelayMs = numOr(config['vision.retry_delay_ms'], 1200);
  const started = Date.now();

  let payload;
  try {
    const raw = new Uint8Array(await storage.getFileDownload(bucketId, fileId));
    const b64 = Buffer.from(raw).toString('base64');
    payload = JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 1200,
      // Reasoning models spend the whole token budget thinking and return an
      // empty answer (nemotron-3.5-super-vl: 2000 reasoning tokens, no
      // content, 20 s). A photo check gains nothing from it.
      // OpenRouter extension. vLLM, which backs NIM, refuses unknown
      // top-level fields, so it is sent only where it is understood.
      ...(provider.isOpenRouter ? { reasoning: { enabled: false } } : {}),
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: buildPrompt(declaredSpecies, isVerify, intent) },
            {
              type: 'image_url',
              image_url: { url: `data:${mimeOf(raw)};base64,${b64}` },
            },
          ],
        },
      ],
    });
  } catch (e) {
    meta.error = `could not read photo: ${e.message}`;
    log(`vision: ${meta.error}`);
    return { verdict: null, meta };
  }

  const verdict = await requestCompletion({
    payload,
    model,
    timeoutMs,
    retryDelayMs,
    parse: parseVerdict,
    meta,
    log,
  });

  meta.latencyMs = Date.now() - started;
  if (verdict) {
    meta.status = 'ok';
    meta.error = '';
  }
  return { verdict, meta };
}
