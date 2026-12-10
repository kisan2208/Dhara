# Dhara Green Credits

Plant trees, return packaging, earn real rewards. A Flutter app, a single
server-authoritative Appwrite Function, and a React admin panel.

Full technical reference: `docs/dhara-technical-documentation.md`.

## Layout

| Path | What it is |
| --- | --- |
| `lib/` | The Flutter app. Reads the database directly; every privileged write goes through the function. |
| `functions/api/` | The one Appwrite Function. Every rule that mints or moves a credit lives here. |
| `admin/` | The admin panel. Holds no server key; calls the same function. |
| `scripts/` | Provisioning, seeding, deployment and live end-to-end checks. |
| `test/` | Flutter tests. |

## Setup

```sh
cp .env.example .env            # then fill it in
cd scripts && npm ci
npm run provision               # creates collections, attributes, indexes, buckets
npm run seed                    # catalogue data and config defaults
npm run deploy                  # uploads the function and sets its variables
```

`provision` and `seed` are both safe to re-run: existing resources are detected
and skipped, and `seed` preserves any `app_config` value an administrator has
changed from the panel, writing only keys that are missing.

**Order matters.** Run `provision` before `deploy`. The function writes
attributes that `provision` creates, so deploying first leaves tree check-ins
failing until the schema catches up.

### Required manual steps

Two things cannot be done from a script:

1. **Create the function.** Console → Functions → Create, ID `api`, runtime
   Node 22, entrypoint `src/main.js`, execute access "Any". `deploy` refuses to
   run until it exists.
2. **Grant an administrator.** `cd scripts && node make_admin.mjs <email>`. Admin
   status is an Appwrite user label, which only a server key can set, and that is
   what makes it safe for the function to trust.

`deploy` sets the nightly maintenance run on the function's CRON schedule
(`15 3 * * *`). If that call fails it says so and prints the console path to set
it by hand — the code deploy still succeeds.

The nightly run has two halves. The **missed-window sweep** records the check-in
windows that closed with nothing submitted and sends the reminders that are due;
it moves no credits. The **recheck** re-asks the vision model about check-ins
that were held *only* because it was unreachable, and approves the ones that now
pass — the one path that pays a member without a person agreeing to it, so it
touches nothing with a real finding against it, never rejects anything, and logs
every approval against `system` rather than an administrator. Turn it off with
`vision.recheck_enabled`.

## Running the checks

```sh
flutter analyze && flutter test              # app
cd functions/api && npm ci && npm test       # server
cd admin && npm ci && npm test && npm run build
```

The server suite includes a contract test that reads `scripts/schema.mjs`, so
`cd scripts && npm ci` has to have been run for it to pass.

### Live checks

These talk to the real project and need `.env` filled in. Each works on a
throwaway account and deletes everything it creates, including on failure.

```sh
cd scripts
node e2e_admin.mjs        <admin-email>   # admin read routes
node e2e_admin_write.mjs  <admin-email>   # admin write routes and payout idempotency
node e2e_tree_tracking.mjs <admin-email>  # tracking, missed periods, recovery
node e2e_vision.mjs                       # the photo model, against the real provider
node e2e_footprint.mjs                    # carbon footprint
node e2e_report.mjs                       # impact report
```

`e2e_tree_tracking.mjs` is the one to run after a schema change: it checks the
new attributes are actually provisioned before anything else, and fails with the
command to fix it if they are not.

## What is where

| Question | File |
| --- | --- |
| How many credits does X pay? | `scripts/schema.mjs` → `CONFIG_SEED` |
| Can a credit be paid twice? | `functions/api/src/lib/ledger.js` → `award` |
| What makes a photo acceptable? | `functions/api/src/routes/tree.js` → `screenPhoto` |
| When is a check-in due, and what was missed? | `functions/api/src/lib/tree_schedule.js` |
| How is a missed month counted exactly once? | `functions/api/src/lib/missed.js` |
| Is this the same tree? | `functions/api/src/lib/identity.js` |
| What runs on a schedule, and who may run it? | `functions/api/src/routes/tasks.js`, `main.js` → `authorizeTask`, `maintenance` |
| When may a machine approve a check-in? | `functions/api/src/routes/recheck.js` → `retryable` |
| How does a member get somewhere to plant? | `functions/api/src/lib/planting.js` → `TRANSITIONS` |
| Who may answer a planting request? | `functions/api/src/lib/ngo.js` → `requireNgo` |
| Who is an administrator? | `functions/api/src/lib/admin.js` |
| Which screen does a route show? | `lib/ui/router.dart` |
| Every server route the app calls | `lib/core/services/api.dart` |

## Secrets

`.env` is gitignored and nothing in it belongs in the app, the admin site or a
commit. `APPWRITE_ENDPOINT` and `APPWRITE_PROJECT_ID` are the exceptions: both
ship in the APK by design.

`TASK_SECRET` is optional. It lets an operator trigger the missed-window sweep
by hand; the scheduled run does not need it, because Appwrite's own trigger is
recognised instead. With the variable unset, manual triggering is refused rather
than left open.
