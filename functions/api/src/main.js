import { Rejected, loadConfig, requireUser, secretMatches, services } from './lib/context.js';
import { bootstrap } from './routes/profile.js';
import { history, plant, recover, register, verify } from './routes/tree.js';
import { claim, issue, lookup, mint } from './routes/transfer.js';
import { redeem, submitElectricity } from './routes/redeem.js';
import { refreshLeaderboard, sync } from './routes/badges.js';
import { submit as submitFeedback } from './routes/feedback.js';
import { ADMIN_ROUTES } from './routes/admin.js';
import { TASK_ROUTES, sweep } from './routes/tasks.js';
import { RECHECK_ROUTES, recheck } from './routes/recheck.js';
import * as footprint from './routes/footprint.js';
import { isAdminPath, requireAdmin } from './lib/admin.js';

/**
 * Single entry point for every privileged operation in Dhara.
 *
 * The client holds no API key. It calls this function with a short-lived JWT,
 * and every rule that decides whether credits are minted lives on this side of
 * the boundary.
 */

const ROUTES = {
  '/profile/bootstrap': bootstrap,
  // The two registration workflows. NEW_TREE_PLANTING verifies planting
  // evidence and pays the planting credit; EXISTING_TREE_REGISTRATION records
  // a tree that was already standing and pays nothing. Both then monitor
  // through the same /tree/verify.
  '/tree/plant': plant,
  '/tree/register': register,
  '/tree/verify': verify,
  '/tree/recover': recover,
  '/tree/history': history,
  '/transfer/issue': issue,
  '/transfer/claim': claim,
  '/item/lookup': lookup,
  '/item/mint': mint,
  '/redeem': redeem,
  '/electricity/submit': submitElectricity,
  '/badges/sync': sync,
  '/leaderboard/refresh': refreshLeaderboard,
  '/feedback/submit': submitFeedback,
  '/footprint/estimate': footprint.estimate,
  '/footprint/save': footprint.save,
  '/footprint/delete': footprint.remove,
  '/footprint/methodology': footprint.methodologyRoute,
  ...ADMIN_ROUTES,
  ...TASK_ROUTES,
  ...RECHECK_ROUTES,
};

export const isTaskPath = (path) => String(path).startsWith('/tasks/');
/**
 * Who may run scheduled maintenance.
 *
 * Two doors, both server-side, and no public one. The sweeper reads and writes
 * every member's trees, so a member's own session must never reach it.
 *
 *   1. Appwrite's own scheduler. It sets `x-appwrite-trigger: schedule`, and a
 *      caller cannot forge that: Appwrite refuses any request carrying a
 *      client-supplied `x-appwrite*` header before this function is invoked at
 *      all. That is the same property `requireUser` relies on for the JWT.
 *
 *   2. A shared secret in `x-dhara-task-key`, matched in constant time against
 *      the `TASK_SECRET` function variable. For an operator running a catch-up
 *      by hand. Fails closed when the variable is unset, so a deployment that
 *      forgot to set it is locked rather than open.
 *
 * Administrators get a third door through `/admin/trees/sweep`, which goes
 * through the ordinary admin gate and is audited.
 */
export function authorizeTask(req) {
  const headers = req.headers ?? {};
  if (headers['x-appwrite-trigger'] === 'schedule' && scheduleTriggerAccepted(headers)) {
    return true;
  }
  const secret = process.env.TASK_SECRET;
  // A short secret is guessable, so it is treated as no secret at all.
  if (typeof secret !== 'string' || secret.length < MIN_TASK_SECRET) return false;
  return secretMatches(headers['x-dhara-task-key'], secret);
}

const MIN_TASK_SECRET = 16;

/**
 * Whether the schedule header alone is enough.
 *
 * The header is the platform's claim that its own scheduler made the call, and
 * the code above relies on Appwrite refusing a caller-supplied `x-appwrite-*`
 * header. That property is the platform's, not something this repository can
 * prove, so the trust is narrowed in three ways:
 *
 *   - A scheduled run has no signed-in user. A request that also carries a
 *     session or a member's token is an ordinary call dressed up, and is refused.
 *   - It can be switched off outright with `TASK_ALLOW_SCHEDULE_TRIGGER=false`,
 *     leaving only the shared secret, for a deployment that runs the sweep from
 *     an external scheduler.
 *   - The secret path above fails closed unless the secret is long enough.
 */
function scheduleTriggerAccepted(headers) {
  if (String(process.env.TASK_ALLOW_SCHEDULE_TRIGGER ?? 'true').toLowerCase() === 'false') {
    return false;
  }
  return !(
    headers['x-appwrite-user-id'] ||
    headers['x-appwrite-user-jwt'] ||
    headers['x-dhara-jwt'] ||
    headers['X-Dhara-JWT']
  );
}

/**
 * Everything that has to happen on a schedule, in the order it has to happen.
 *
 * Appwrite invokes a scheduled execution with no meaningful path, so the
 * function has exactly one scheduled entry point and anything nightly must be
 * composed here rather than given a schedule of its own. Both halves stay
 * separately addressable — /tasks/sweep and /tasks/recheck — for a catch-up by
 * hand.
 *
 * The sweep goes first because it is the half that cannot be deferred: a
 * check-in window that closed has to be recorded before the next one opens. It
 * also moves no credits, so nothing below can cost it anything.
 *
 * The recheck is wrapped rather than awaited plainly. It talks to an outside
 * model, which is the most likely thing in the run to fail, and a failure
 * there must not discard the sweep's report — that report is how an operator
 * knows the missed-window pass happened at all.
 */
export async function maintenance(ctx) {
  const swept = await sweep(ctx);
  let rechecked;
  try {
    rechecked = await recheck(ctx);
  } catch (e) {
    ctx.log(`maintenance: recheck failed: ${e?.message}`);
    rechecked = { ok: false, error: String(e?.message ?? e).slice(0, 200) };
  }
  return { ...swept, recheck: rechecked };
}

function normalisePath(raw) {
  if (!raw) return '/';
  // Strip query string and any trailing slash, then collapse repeats.
  const path = String(raw).split('?')[0].replace(/\/+$/, '') || '/';
  return path.startsWith('/') ? path : `/${path}`;
}

function parseBody(req) {
  // Appwrite may hand back a parsed object or a raw string depending on the
  // content type the client sent.
  if (req.bodyJson && typeof req.bodyJson === 'object') return req.bodyJson;
  if (req.body && typeof req.body === 'object') return req.body;

  const raw = typeof req.bodyRaw === 'string' ? req.bodyRaw : req.body;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      return {};
    }
  }
  return {};
}

export default async ({ req, res, log, error }) => {
  const path = normalisePath(req.path);

  if (path === '/health') {
    return res.json({ ok: true, data: { status: 'up', time: new Date().toISOString() } });
  }

  // Scheduled maintenance, before anything that expects a signed-in caller.
  //
  // A scheduled execution carries no JWT and no meaningful path — Appwrite
  // invokes the function with `/` — so it is recognised by its trigger and
  // routed here rather than through the table below.
  const scheduled = req.headers?.['x-appwrite-trigger'] === 'schedule';
  if (scheduled || isTaskPath(path)) {
    if (!authorizeTask(req)) {
      // Same answer whether the secret is wrong or simply not configured, so
      // the response says nothing about how the gate is set up.
      log(`task refused: ${path}`);
      return res.json(
        { ok: false, error: { code: 'forbidden', message: 'Not available.' } },
        403,
      );
    }

    const handler = scheduled && !isTaskPath(path) ? maintenance : ROUTES[path];
    if (!handler) {
      return res.json(
        { ok: false, error: { code: 'not_found', message: `Unknown task ${path}` } },
        404,
      );
    }

    try {
      const { databases, users, client, storage } = services(req);
      const config = await loadConfig(databases);
      const data = await handler({
        databases,
        users,
        client,
        storage,
        body: parseBody(req),
        config,
        log,
      });
      return res.json({ ok: true, data: data ?? {} });
    } catch (e) {
      if (e instanceof Rejected) {
        // Keeps the diagnostic. A scheduled run has nobody reading a friendly
        // message, and "server_misconfigured" in the execution log is the
        // difference between finding a missing function variable in a minute
        // and guessing at it.
        error(`task rejected ${path}: ${e.code} ${e.message}`);
        return res.json({ ok: false, error: { code: e.code, message: e.message } }, 200);
      }
      error(`task fault ${path}: ${e?.message}\n${e?.stack ?? ''}`);
      return res.json(
        { ok: false, error: { code: 'server_error', message: 'Task failed.' } },
        200,
      );
    }
  }

  const handler = ROUTES[path];
  if (!handler) {
    return res.json(
      { ok: false, error: { code: 'not_found', message: `Unknown route ${path}` } },
      404,
    );
  }

  try {
    const user = await requireUser(req);
    // One gate for the whole /admin/ prefix, ahead of any handler or database
    // read, so no individual admin route can forget to check.
    if (isAdminPath(path)) requireAdmin(user);
    const { databases, users, client, storage } = services(req);
    const config = await loadConfig(databases);
    const body = parseBody(req);

    const data = await handler({
      databases,
      users,
      client,
      storage,
      user,
      body,
      config,
      log,
    });
    return res.json({ ok: true, data: data ?? {} });
  } catch (e) {
    if (e instanceof Rejected) {
      // Expected business rejection: the client shows e.message verbatim.
      log(`rejected ${path}: ${e.code} ${e.message}`);
      return res.json(
        { ok: false, error: { code: e.code, message: e.message, details: e.details } },
        200,
      );
    }

    // Unexpected fault. Log the detail, tell the user nothing specific.
    error(`fault ${path}: ${e?.message}\n${e?.stack ?? ''}`);
    return res.json(
      {
        ok: false,
        error: {
          code: 'server_error',
          message: 'Something went wrong on our side. Please try again.',
        },
      },
      200,
    );
  }
};
