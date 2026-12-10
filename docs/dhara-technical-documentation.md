# Part I — Orientation

## 1. What Dhara is

Dhara Green Credits is an Android application, built with Flutter, that pays people
in redeemable credits for two verifiable environmental actions:

1. **Planting and keeping a tree alive.** A member registers a sapling with a
   photograph and a GPS fix, then returns once a month, stands next to it, and
   photographs it again. Credits vest across twelve monthly check-ins rather than
   being paid up front.
2. **Returning drink packaging for recycling.** Every bottle, can and carton
   carries its own serialized code. Credits are paid when the member physically
   hands the item back, not when they buy it.

Credits are spent in a reward catalogue whose headline items are real electricity
bill offsets, applied to an electricity consumer number that the member has
verified by photographing a bill.

A third feature, a personal carbon footprint calculator, is deliberately
**disconnected from the credit economy**. A self-reported figure cannot be
verified, so it earns nothing.

The `pubspec.yaml` description states the proposition in one line:

> Dhara Green Credits — plant trees, return packaging, earn real rewards.

### 1.1 The central engineering problem

Everything of interest in this codebase follows from one fact: **the application
pays out things of real monetary value on the strength of a photograph taken by a
member on a device the project does not control.**

That makes the Android APK hostile input. It can be decompiled, patched and
replayed. Consequently:

- The client holds **no API key** and **never asserts who it is**.
- Every operation that mints, moves or spends a credit executes inside a single
  server-side Appwrite Function, which resolves the caller's identity from a
  short-lived JWT.
- The client duplicates several server checks (GPS accuracy, distance to tree,
  custody legality) purely so it can show a helpful message before uploading a
  photo. Those client checks are advisory. The server repeats all of them.
- Payout is slow by design. Vesting over twelve months means a fabricated tree
  must be maintained as a fiction for a year to earn out, which is a far stronger
  deterrent than any image classifier.

### 1.2 Document scope and conventions

This document describes the system as committed in the repository. Every number,
identifier, collection name, threshold and formula quoted here was read from the
source; the file and the construct it came from are named so any statement can be
checked.

| Convention | Meaning |
| --- | --- |
| `monospace` | An identifier, path, route, or literal value exactly as it appears in code |
| Client | The Flutter application in `lib/` |
| Server / the function | The Appwrite Function in `functions/api/` whose ID is `api` |
| Panel | The React admin single-page application in `admin/` |
| Config key | A row in the `app_config` collection, e.g. `tree.plant_credits` |

<!--pagebreak-->

## 2. System architecture

### 2.1 Components

```mermaid
flowchart TB
  subgraph Device["Android device (untrusted)"]
    FL["Flutter app<br/>Riverpod + go_router"]
    MLKIT["ML Kit<br/>on-device labelling + OCR"]
    PH["pHash<br/>DCT perceptual hash"]
    GPS["Geolocator<br/>GPS + mock detection"]
  end

  subgraph Appwrite["Appwrite Cloud (sgp)"]
    ACC["Account service<br/>sessions, JWT, OTP email"]
    FN["Function 'api'<br/>Node 22 · the only writer"]
    DB[("Database 'dhara'<br/>23 collections")]
    ST[("Storage<br/>5 buckets")]
  end

  subgraph External["Third parties"]
    OR["OpenRouter<br/>vision model"]
    OM["Open-Meteo<br/>air quality + forecast"]
  end

  PANEL["Admin SPA<br/>React + Vite"]

  FL -->|"email/password, OTP"| ACC
  FL -->|"createJWT"| ACC
  FL -->|"direct reads only"| DB
  FL -->|"upload photo"| ST
  FL -->|"createExecution + x-dhara-jwt"| FN
  MLKIT --> FL
  PH --> FL
  GPS --> FL

  FN -->|"server API key"| DB
  FN -->|"server API key"| ST
  FN -->|"photo verdict"| OR
  FL -->|"coords snapped to 0.1 deg"| OM

  PANEL -->|"session + admin label"| ACC
  PANEL -->|"/admin/* routes"| FN
```

### 2.2 The two paths into the data

This is the single most important structural idea in the system. Data flows
**out** of the database straight to the client, but flows **in** only through the
function.

| Direction | Mechanism | Why |
| --- | --- | --- |
| Reads | `lib/data/repository.dart` calls the Appwrite Databases API directly | Every privileged collection is created with `documentSecurity: true` and no collection-level write permission. The function grants `Permission.read(Role.user(ownerId))` on each document it creates. A client query can therefore only ever return rows the caller is permitted to see, so no server round trip is needed to make a read safe. |
| Writes | `lib/core/services/api.dart` calls the one function, which holds the API key | Credit rules must not be enforceable from a device the project does not control. |

The repository file states this explicitly in its own header comment, and also
records a platform compromise worth knowing about:

```dart
// This Appwrite server still routes documents through /collections/:id/documents
// — the newer /tables/:id/rows endpoints return 404 — so the deprecated
// Databases API is the correct one to call here. Confining every read to this
// file keeps that single compromise in one place instead of spreading
// suppressions across the controllers.
// ignore_for_file: deprecated_member_use
```

### 2.3 Request lifecycle, end to end

A single call — registering a planted tree — touches every layer:

```mermaid
sequenceDiagram
  autonumber
  participant U as Member
  participant S as PlantScreen
  participant V as Vision (ML Kit)
  participant M as MediaService
  participant ST as Storage bucket
  participant A as Api (JWT gateway)
  participant F as Function 'api'
  participant OR as OpenRouter
  participant DB as Database

  U->>S: capture photo, confirm species
  S->>V: checkPlant(path)
  V-->>S: PlantCheck(confidence, labels)
  S->>M: processAndUpload(path)
  Note over M: isolate: decode → resize 1440px<br/>→ JPEG q82 → pHash
  M->>ST: createFile(read = owner only)
  ST-->>M: fileId
  S->>A: plantTree(...fileId, phash, fix)
  A->>A: createJWT (cached 14 min)
  A->>F: POST /tree/plant + x-dhara-jwt
  F->>F: requireUser(jwt) → resolve identity
  F->>DB: loadConfig(app_config)
  F->>F: screenSubmission: mock? accuracy? pHash dup?
  F->>ST: download photo bytes
  F->>OR: inspect photo (base64, strict JSON)
  OR-->>F: verdict
  F->>F: decide(verdict) → approve / review / reject
  F->>DB: geohash-7 neighbour scan (3 m spacing)
  F->>DB: create tree document
  F->>DB: award 5 credits (ledger insert, unique key)
  F->>DB: notification row
  F-->>A: {ok:true, data:{tree, creditsAwarded, needsReview}}
  A-->>S: TreeSubmission
  S->>U: confetti, or "held for review"
```

<!--pagebreak-->

## 3. Technology stack

### 3.1 Client runtime

| Item | Value | Source |
| --- | --- | --- |
| Framework | Flutter, Material 3 | `pubspec.yaml` |
| Dart SDK constraint | `^3.12.2` | `pubspec.yaml` |
| App version | `1.0.0+1` | `pubspec.yaml` |
| Package name | `dhara` | `pubspec.yaml` |
| Publishing | `publish_to: 'none'` (private) | `pubspec.yaml` |
| Orientation | Portrait only, locked in `main()` | `lib/main.dart` |
| Theme | Light only, Material 3, seeded from `AppColors.green` | `lib/core/theme/app_theme.dart` |
| Typeface | Plus Jakarta Sans via `google_fonts` | `lib/core/theme/app_theme.dart` |

### 3.2 Client dependencies, grouped by the job they do

| Package | Version | Role in Dhara |
| --- | --- | --- |
| `appwrite` | `^26.2.0` | Account, Databases, Storage, Functions SDK |
| `flutter_riverpod` | `^3.4.3` | All application state; `AsyncNotifier` throughout |
| `go_router` | `^18.0.1` | Routing and the signed-in/signed-out redirect guard |
| `geolocator` | `^14.0.3` | GPS fixes, `isMocked` spoofing signal, distance maths |
| `geocoding` | `^5.0.0` | Reverse geocoding to a cosmetic address label |
| `permission_handler` | `^13.0.2` | Runtime permission flows |
| `camera` | `^0.12.1` | In-app capture; gallery picking is deliberately absent |
| `image` | `^4.9.2` | Decode, downscale, re-encode; feeds the pHash |
| `crypto` | `^3.0.7` | Hashing utilities |
| `google_mlkit_image_labeling` | `^0.16.1` | On-device "is this a plant?" pre-check |
| `google_mlkit_text_recognition` | `^0.17.1` | On-device OCR of electricity bills |
| `mobile_scanner` | `^7.4.1` | Scanning item codes and handover tokens |
| `qr_flutter` | `^4.1.0` | Rendering the sender's handover token as a QR code |
| `flutter_map` + `latlong2` | `^8.3.2`, `^0.10.1` | Tree map |
| `fl_chart` | `^1.2.0` | Growth and footprint charts |
| `http` | `^1.6.0` | Open-Meteo calls (air quality, forecast) |
| `flutter_secure_storage` | `^11.1.0` | Secure local storage |
| `shared_preferences` | `^2.5.5` | Local preferences |
| `connectivity_plus` | `^7.3.1` | Network state |
| `device_info_plus` | `^13.2.0` | Device model attached to feedback reports |
| `package_info_plus` | `^10.2.1` | App version attached to feedback reports |
| `path_provider` | `^2.1.6` | Photo cache directory |
| `cached_network_image` | `^4.0.0` | Image caching |
| `equatable` | `^2.1.0` | Value equality on every data model |
| `intl` | `^0.20.2` | Date and number formatting |
| `flutter_animate`, `shimmer`, `confetti`, `flutter_svg` | — | Motion, loading skeletons, reward celebration, vector assets |

Dev dependencies: `flutter_test`, `flutter_lints ^6.0.0`, `flutter_launcher_icons
^0.14.4`, `flutter_native_splash ^2.4.8`.

### 3.3 Server runtime

| Item | Value |
| --- | --- |
| Platform | Appwrite Cloud, Singapore region (`https://sgp.cloud.appwrite.io/v1`) |
| Project ID | `6aa42571001d94653e55` |
| Function ID | `api` |
| Runtime | Node 22 |
| Entrypoint | `src/main.js` |
| Build command | `npm install` |
| Dependency | `node-appwrite@17.0.0` (positional arguments, not an options object) |
| Execute access | `Any` (identity is enforced inside the function, not by Appwrite's gate) |
| Database ID | `dhara` |

### 3.4 Admin panel

| Item | Value |
| --- | --- |
| Stack | React + TypeScript, built by Vite |
| Location | `admin/` |
| Pages | `Login`, `Dashboard`, `Queue`, `Trees`, `Users`, `Flags`, `Feedback`, `Redemptions`, `Report`, `Audit`, `AiConfig` |
| Authentication | Ordinary Appwrite email session, plus the `admin` user label |
| Data access | Exclusively through `/admin/*` routes on the function; it holds no API key either |
| Deployment | `scripts/deploy_admin.mjs` |

<!--pagebreak-->

## 4. Repository layout

```text
Dhara/
├── lib/                          Flutter application
│   ├── main.dart                 Bootstrap: orientation, system UI, ProviderScope
│   ├── core/
│   │   ├── config/env.dart       Appwrite IDs, collection IDs, bucket IDs, tunables
│   │   ├── theme/                app_theme.dart, app_colors.dart
│   │   ├── services/             appwrite, api, location, media, vision,
│   │   │                         air_quality, weather
│   │   └── utils/                phash, tree_co2, growth, formatters, geo,
│   │                             validators, errors, haptics
│   ├── data/
│   │   ├── repository.dart       Every direct database read
│   │   └── models/               tree, profile, item, reward, feedback, footprint
│   ├── state/                    Nine Riverpod controllers
│   └── ui/
│       ├── router.dart           Route table + auth redirect guard
│       ├── screens/              auth, home, trees, scan, rewards,
│       │                         leaderboard, footprint, profile
│       └── widgets/              Shared presentation components
├── functions/api/                The only privileged writer
│   └── src/
│       ├── main.js               Route table, auth gate, response envelope
│       ├── lib/                  context, ledger, vision, admin, config_spec,
│       │                         footprint, footprint_factors, inspections, report
│       └── routes/               profile, tree, transfer, redeem, badges,
│                                 feedback, footprint, admin_read, admin_write
├── admin/                        React + Vite admin SPA
├── scripts/                      Provisioning, seeding, deployment, probes, E2E
│   ├── schema.mjs                Collections, buckets, and all seed data
│   ├── provision.mjs             Creates database, collections, indexes, buckets
│   ├── seed.mjs                  Writes app_config, species, rewards, badges
│   ├── deploy.mjs                Packs and deploys the api function
│   └── deploy_admin.mjs          Builds and deploys the admin site
├── test/                         Flutter unit and widget tests
├── android/                      Manifest, permissions, Gradle
├── assets/brand/                 Logo, icon, splash artwork
├── appwrite.config.json          { "projectId": "6aa42571001d94653e55" }
└── .env.example                  Template; .env is gitignored
```

Server-side unit tests live beside the code they cover, as `*.test.js` files:
`admin.test.js`, `admin_read.test.js`, `admin_write.test.js`, `footprint.test.js`
(two of them, one in `lib/` and one in `routes/`), `inspections.test.js`,
`report.test.js`, `vision.test.js`.

<!--pagebreak-->

# Part II — Security and trust model

## 5. The client/server boundary

### 5.1 What the client is permitted to do

| Capability | Permitted | Enforcement |
| --- | --- | --- |
| Create its own account, log in, request an OTP | Yes | Appwrite Account service |
| Read its own rows in privileged collections | Yes | Per-document `Permission.read(Role.user(id))` |
| Read catalogue collections (`species`, `rewards`, `badges`, `leaderboard`, `app_config`) | Yes | Collection-level `Permission.read(Role.users())` |
| Upload a file into a bucket | Yes | Bucket-level `Permission.create(Role.users())` |
| Write any row in any privileged collection | **No** | Those collections are provisioned with an empty permission array |
| Know the Appwrite API key | **No** | The key exists only in `.env` and as a function variable |
| Assert its own user ID in a request body | **No** — such a field would be ignored | Every handler reads `user.$id` from the resolved JWT |

### 5.2 The three permission profiles

`scripts/schema.mjs` defines exactly three shapes and applies one to every
collection:

```javascript
const SERVER_ONLY = { permissions: [], documentSecurity: true };
const CATALOG = {
  permissions: [Permission.read(Role.users())],
  documentSecurity: false,
};
const PUBLIC_READ = {
  permissions: [Permission.read(Role.users())],
  documentSecurity: true,
};
```

| Profile | Meaning | Collections |
| --- | --- | --- |
| `SERVER_ONLY` | No collection-level permission at all. Only the function's API key can write. Readable solely through per-document grants. | `profiles`, `trees`, `tree_verifications`, `custody_events`, `transfer_tokens`, `credit_ledger`, `redemptions`, `electricity_accounts`, `user_badges`, `notifications`, `photo_hashes`, `fraud_flags`, `feedback`, `ai_inspections`, `admin_actions`, `footprints`, `partner_roles` |
| `CATALOG` | Every signed-in user may read every row; nobody may write. | `species`, `rewards`, `badges`, `leaderboard`, `app_config` |
| `PUBLIC_READ` | Readable by signed-in users, with document security also on. | `items` |

`items` is the only collection using `PUBLIC_READ`. That is deliberate: any member
must be able to scan a stranger's bottle code and see where that item is in its
journey, so the row cannot be private to its current holder.

## 6. Identity: how the server knows who is calling

### 6.1 Client side — `lib/core/services/api.dart`

The client mints a JWT from its Appwrite session and caches it for fourteen
minutes. Appwrite JWTs last fifteen, so refreshing a minute early avoids racing
the expiry boundary mid-request:

```dart
Future<String> _freshJwt() async {
  final now = DateTime.now();
  final cached = _jwt;
  final expiry = _jwtExpiry;
  if (cached != null && expiry != null && now.isBefore(expiry)) {
    return cached;
  }
  final token = await _ref.read(accountProvider).createJWT();
  _jwt = token.jwt;
  _jwtExpiry = now.add(const Duration(minutes: 14));
  return token.jwt;
}
```

The token travels in a custom header, and the reason is a genuine platform trap
worth recording:

```dart
// Deliberately not 'x-appwrite-jwt': Appwrite rejects any
// caller-supplied header starting with "x-appwrite" and fails the
// execution with a 500 before the function runs. Every call through
// here was dead until this was renamed.
headers: {
  'x-dhara-jwt': jwt,
  'content-type': 'application/json',
},
```

`invalidateJwt()` is called on every authentication transition — sign-in, OTP
verification, sign-out, session discard — so a stale token is never reused across
identities.

### 6.2 Server side — `functions/api/src/lib/context.js`

```javascript
export async function requireUser(req) {
  const jwt =
    req.headers['x-appwrite-user-jwt'] ||
    req.headers['x-dhara-jwt'] ||
    req.headers['X-Dhara-JWT'];

  if (!jwt) throw new Rejected('unauthenticated', 'Please sign in again.');

  const scoped = new Client()
    .setEndpoint(endpoint())
    .setProject(projectId())
    .setJWT(jwt);

  let user;
  try {
    user = await new Account(scoped).get();
  } catch {
    throw new Rejected('unauthenticated', 'Session expired. Sign in again.');
  }
  if (!user?.$id) {
    throw new Rejected('unauthenticated', 'Session expired. Sign in again.');
  }
  return user;
}
```

Two headers are accepted. `x-appwrite-user-jwt` is injected by Appwrite itself for
an authenticated caller and is preferred; `x-dhara-jwt` is the client's explicit
fallback. The fallback is safe precisely because a caller *cannot* forge the
first one — Appwrite refuses any inbound header beginning `x-appwrite`.

The function obtains full privileges separately, and prefers the explicit variable
over Appwrite's injected dynamic key:

```javascript
export function adminClient(req) {
  // The explicit variable is preferred over Appwrite's injected dynamic key:
  // the dynamic key only carries the scopes configured on the function, and a
  // silent scope gap here would surface as confusing 401s deep in a route.
  const key = process.env.APPWRITE_API_KEY || req?.headers?.['x-appwrite-key'];
  if (!key) throw new Rejected('server_misconfigured', 'Server key missing.');
  return new Client().setEndpoint(endpoint()).setProject(projectId()).setKey(key);
}
```

### 6.3 Ownership checks never trust the body

The verify route demonstrates the pattern. The tree is fetched by ID, then its
owner is compared against the JWT-resolved user, and a mismatch is both refused
and recorded as a fraud signal:

```javascript
// Ownership is checked against the JWT-resolved user, never a body field.
if (tree.ownerId !== user.$id) {
  await flag(databases, {
    userId: user.$id,
    kind: 'manual_report',
    severity: 'high',
    detail: `attempted verify of foreign tree ${treeId}`,
    refType: 'tree',
    refId: treeId,
    trustScoreDelta: -20,
  });
  throw new Rejected('not_your_tree', 'That tree belongs to someone else.');
}
```

<!--pagebreak-->

## 7. Admin authorisation

### 7.1 The label gate

Admin status is the Appwrite user label `admin`. Labels are settable only with a
server-side API key, via `scripts/make_admin.mjs`. A signed-in user cannot grant
one to themselves, which is what makes the label trustworthy as an authorisation
source.

`functions/api/src/lib/admin.js`:

```javascript
export const ADMIN_LABEL = 'admin';

export const isAdminPath = (path) => String(path).startsWith('/admin/');

export function isAdmin(user) {
  return Array.isArray(user?.labels) && user.labels.includes(ADMIN_LABEL);
}

export function requireAdmin(user) {
  if (!isAdmin(user)) {
    // Same message whether the account is a normal user or something odd, so
    // the response says nothing about which accounts are admins.
    throw new Rejected('forbidden', 'This area is for administrators only.');
  }
  return user;
}
```

The gate is applied **once**, in `main.js`, by path prefix — not inside each
handler:

```javascript
const user = await requireUser(req);
// One gate for the whole /admin/ prefix, ahead of any handler or database
// read, so no individual admin route can forget to check.
if (isAdminPath(path)) requireAdmin(user);
```

`routes/admin.js` notes the structural obligation this creates, which a test
enforces: an admin handler must never be mounted outside the `/admin/` prefix, or
it would silently lose its protection.

### 7.2 Audit trail

`logAction` writes an append-only `admin_actions` row. Unlike telemetry, it is
awaited and allowed to throw, because an administrative change with no audit row
should not appear to have succeeded:

```javascript
export async function logAction(
  databases,
  admin,
  { action, targetType = '', targetId = '', detail = '' },
) {
  const cut = (v, n) => String(v ?? '').slice(0, n);
  return databases.createDocument(DB, COL.adminActions, ID.unique(), {
    adminId: cut(admin.$id, 64),
    adminEmail: cut(admin.email, 128),
    action: cut(action, 48),
    targetType: cut(targetType, 32),
    targetId: cut(targetId, 64),
    detail: cut(typeof detail === 'string' ? detail : JSON.stringify(detail), 1024),
    createdAt: nowIso(),
  });
}
```

Recorded action strings: `review.approve`, `review.reject`, `user.ban`,
`user.unban`, `flag.resolve`, `feedback.reply`, `redemption.processing`,
`redemption.fulfilled`, `redemption.failed`, `redemption.cancelled`,
`config.set`.

### 7.3 Protections on admin power

| Protection | Mechanism |
| --- | --- |
| Admins cannot be suspended from the panel | `setBan` fetches the target's labels and refuses if `admin` is present, so nobody can strand the panel with no one able to undo it |
| Approvals cannot pay twice | Admin approval reuses the *same* idempotency keys as the user path: `tree_plant:<id>`, `tree_verify:<treeId>:<monthKey>` |
| A decision cannot be made twice | `decide` refuses unless the document is still in its waiting state (`pending_review` / `manual_review`) |
| Rejections require a human-readable reason | `requireReason` enforces at least 3 characters and the text is sent to the member |
| A refund can only ever happen once | Terminal redemption states accept no further transition, plus key `redeem_refund:<id>` |
| Config cannot be set to arbitrary keys or values | `CONFIG_SPEC` whitelist with per-key type and range validation |
| Sensitive fields never reach the panel | `HIDDEN = new Set(['fcmToken', 'deviceFingerprint'])` stripped by `sanitize()` |
| The panel cannot read arbitrary collections | The `LISTS` registry is also the allow-list for collection, filter field and search field |
| Individual carbon footprints are never exposed | The report publishes an average only with at least 5 contributing members |

<!--pagebreak-->

# Part III — The Flutter client

## 8. Bootstrap — `lib/main.dart`

The entire startup sequence is 48 lines, and every step has a stated reason.

```dart
Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();

  // Portrait only: every flow here involves holding the phone up to a tree or a
  // barcode, and a rotating camera preview mid-capture is disorienting.
  await SystemChrome.setPreferredOrientations([
    DeviceOrientation.portraitUp,
    DeviceOrientation.portraitDown,
  ]);

  SystemChrome.setSystemUIOverlayStyle(
    const SystemUiOverlayStyle(
      statusBarColor: Colors.transparent,
      systemNavigationBarColor: Colors.transparent,
    ),
  );
  SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);

  runApp(const ProviderScope(child: DharaApp()));
}
```

Order of operations:

1. `ensureInitialized()` — required before any platform channel call.
2. Orientation locked to portrait (both ways up).
3. Status bar and navigation bar made transparent, edge-to-edge mode enabled.
4. `ProviderScope` installed at the root; there is exactly one, and no overrides
   in production.

`DharaApp` is a `ConsumerWidget` wrapping `MaterialApp.router`:

```dart
return MaterialApp.router(
  title: 'Dhara Green Credits',
  debugShowCheckedModeBanner: false,
  theme: AppTheme.light(),
  routerConfig: ref.watch(routerProvider),
  // Honour the user's font size preference, but bound it: the dashboard has
  // dense numeric tiles that overflow at the largest system settings.
  builder: (context, child) => MediaQuery.withClampedTextScaling(
    minScaleFactor: 0.9,
    maxScaleFactor: 1.3,
    child: child ?? const SizedBox.shrink(),
  ),
);
```

Two things are worth noting by their absence:

- **No dark theme.** `AppTheme` exposes only `light()`.
- **No global error handler.** `FlutterError.onError` and
  `PlatformDispatcher.onError` are not set, so an uncaught framework error is
  not routed anywhere custom.

Text scaling is clamped to the range 0.9–1.3 rather than honoured without limit,
because the dashboard's dense numeric tiles overflow at the largest Android
accessibility settings.

## 9. Configuration — `lib/core/config/env.dart`

All client configuration is compile-time `static const`. There is no `dart-define`
indirection and no `.env` loading on the client. The file's header states the
relationship to the server plainly:

```dart
// Central Appwrite + tuning constants.
//
// Values mirror scripts/schema.mjs (collection / bucket IDs) and
// scripts/seed.mjs CONFIG_SEED (tunable defaults). The server remains the
// authority — these are client-side mirrors for reads and UX hints only.
```

### 9.1 `Env`

| Constant | Value |
| --- | --- |
| `endpoint` | `https://sgp.cloud.appwrite.io/v1` |
| `projectId` | `6aa42571001d94653e55` |
| `databaseId` | `dhara` |
| `apiFunctionId` | `api` |

These are safe to ship in the APK. `.env.example` labels them explicitly: *"Safe
to expose: shipped in the Flutter app by design."*

### 9.2 `Col` — the 15 collection IDs the client reads

`profiles`, `trees`, `tree_verifications`, `species`, `items`, `custody_events`,
`rewards`, `redemptions`, `credit_ledger`, `electricity_accounts`, `leaderboard`,
`badges`, `user_badges`, `feedback`, `footprints`.

The database has 23 collections. The client knows about 15 — the eight it never
reads directly (`transfer_tokens`, `notifications`, `photo_hashes`,
`fraud_flags`, `ai_inspections`, `admin_actions`, `app_config`, `partner_roles`)
are intentionally absent from the client's vocabulary.

### 9.3 `Buckets` — 5 storage buckets

`tree_photos`, `bill_docs`, `avatars`, `reward_images`, `feedback_media`.

### 9.4 `Tunables` — client-side mirrors

| Constant | Value | Mirrors config key |
| --- | --- | --- |
| `verifyRadiusM` | `30.0` | `tree.verify_radius_m` |
| `minTreeSpacingM` | `3.0` | `tree.min_spacing_m` |
| `maxGpsAccuracyM` | `20.0` | `tree.max_gps_accuracy_m` |
| `vestingMonths` | `12` | `tree.vesting_months` |

These exist so the UI can say "stand within 30 m" before a request is made. If an
administrator changes `tree.verify_radius_m` in the panel, the server honours the
new value immediately while the client's copy becomes a stale hint until the next
app release. That is an accepted trade, because the client value never decides an
outcome.

## 10. Theme — `lib/core/theme/app_theme.dart`

A single static `AppTheme.light()` returns one fully specified `ThemeData`.

- **Colour scheme**: `ColorScheme.fromSeed(seedColor: AppColors.green)` with
  explicit overrides for `primary`, `onPrimary`, `secondary` (`AppColors.lime`),
  `onSecondary` (`AppColors.forestInk`), `surface`, `onSurface` (`AppColors.ink`)
  and `error` (`AppColors.danger`).
- **Scaffold background**: `AppColors.canvas`.
- **Splash**: `InkSparkle.splashFactory`.
- **Typography**: `GoogleFonts.plusJakartaSansTextTheme()` applied with
  `bodyColor: AppColors.ink` and `displayColor: AppColors.forest`, then seven
  individual styles overridden — `displaySmall` (w800, letterSpacing −1.0),
  `headlineMedium` (w800, −0.8), `headlineSmall` (w700, −0.5), `titleLarge`
  (w700, −0.3), `titleMedium` (w600), `bodyMedium` (line height 1.45), and
  `labelLarge` (w700, +0.1).
- **Single radius token**: `_radius = 20.0`, used for cards. Buttons and inputs
  use 16, chips 12, snackbars 14, dialogs 24, bottom sheets 28 (top corners).
- **Fifteen component sub-themes**: app bar, card, filled button, outlined
  button, text button, input decoration, chip, snackbar, bottom sheet, dialog,
  divider, progress indicator, page transitions, plus visual density and splash.
- **Button sizing**: filled and outlined buttons both use
  `minimumSize: Size.fromHeight(56)`, giving a consistent 56 px tap target.
- **Page transitions**: `PredictiveBackPageTransitionsBuilder()` on Android, to
  support Android 14+ predictive back.

## 11. Routing — `lib/ui/router.dart`

### 11.1 The route table

Six top-level routes, all defined as constants on the `Routes` class:

| Constant | Path | Screen |
| --- | --- | --- |
| `splash` | `/` | `SplashScreen` |
| `welcome` | `/welcome` | `WelcomeScreen` |
| `signup` | `/signup` | `SignupScreen` |
| `login` | `/login` | `LoginScreen` |
| `verify` | `/verify` | `OtpScreen` |
| `home` | `/home` | `DashboardShell` |

`Routes._public = {welcome, signup, login}` — the set reachable only while signed
out. Note that `/verify` is deliberately *not* public: it is reachable only in the
`AuthAwaitingOtp` state.

Everything inside the application lives under the single `/home` route, inside
`DashboardShell`, which owns the bottom navigation. There are no nested
`GoRoute`s or `ShellRoute`s, and no deep-link configuration.

### 11.2 Bridging Riverpod to go_router

`go_router` only re-evaluates `redirect` when its `refreshListenable` fires, so a
`ChangeNotifier` adapter is required. Without it, a user who signed in would
remain parked on the login screen:

```dart
class _AuthRefresh extends ChangeNotifier {
  _AuthRefresh(Ref ref) {
    ref.listen(authControllerProvider, (_, _) => notifyListeners());
  }
}
```

### 11.3 The redirect guard

```dart
redirect: (context, state) {
  final auth = ref.read(authControllerProvider);
  final at = state.matchedLocation;

  // Session restore has not finished. Everything waits on the splash.
  if (!auth.hasValue) {
    return at == Routes.splash ? null : Routes.splash;
  }

  return switch (auth.value!) {
    // Mid-signup: the code screen is the only way forward or back, so the
    // user cannot slip into the app with an unconfirmed address.
    AuthAwaitingOtp() => at == Routes.verify ? null : Routes.verify,

    AuthSignedOut() =>
      Routes._public.contains(at) ? null : Routes.welcome,

    AuthSignedIn() =>
      Routes._public.contains(at) || at == Routes.splash || at == Routes.verify
          ? Routes.home
          : null,
  };
},
```

As a state chart:

```mermaid
stateDiagram-v2
  [*] --> Splash: initialLocation '/'

  Splash: AsyncValue has no value yet
  note right of Splash
    Every location redirects to '/'
    until session restore settles
  end note

  Splash --> SignedOut: AuthSignedOut
  Splash --> AwaitingOtp: AuthAwaitingOtp
  Splash --> Home: AuthSignedIn

  SignedOut: welcome / signup / login
  note right of SignedOut
    Anything outside the public set
    redirects to /welcome
  end note

  AwaitingOtp: /verify only
  note right of AwaitingOtp
    Trapped on purpose. Forward and
    back both resolve to /verify
  end note

  Home: /home (DashboardShell)
  note right of Home
    splash, verify and the public set
    all redirect to /home
  end note

  SignedOut --> AwaitingOtp: signUp()
  AwaitingOtp --> Home: verifyOtp()
  AwaitingOtp --> SignedOut: abandonOtp()
  SignedOut --> Home: signIn()
  Home --> SignedOut: signOut()
```

The guard is exhaustive over the sealed `AuthState` hierarchy, so the Dart
analyser rejects any new auth state that the router does not handle.

<!--pagebreak-->

## 12. Authentication — `lib/state/auth_controller.dart`

### 12.1 The state model

`AuthState` is a sealed class with three subtypes:

| State | Fields | Meaning |
| --- | --- | --- |
| `AuthSignedOut` | `String? message` | No valid session. Optional message explains why, if the user was ejected. |
| `AuthAwaitingOtp` | `userId`, `email`, `name` | Account created, email not yet confirmed. The IDs are retained so the OTP screen can resend and verify without asking again. |
| `AuthSignedIn` | `models.User user`, `Profile profile` | Live session with a loaded profile row. |

### 12.2 A deliberate departure from idiomatic Riverpod

Controller actions never leave the notifier in a loading or error state. The
reason is documented on `AuthFailure`:

```dart
/// Raised by controller actions so form screens can show a message.
///
/// Actions never leave the notifier in a loading or error state: the router
/// reads `state.value` to decide what to show, and both `AsyncValue.error` and
/// `AsyncValue.loading` clear that value. Doing either mid-action would bounce
/// the user to the splash or login screen while their request is in flight.
/// Screens show their own progress indicator instead.
```

The mechanism is `_fail`, which restores a known-good state *before* throwing:

```dart
Never _fail(Object error, AuthState fallback) {
  state = AsyncValue.data(fallback);
  throw AuthFailure(friendlyMessage(error));
}
```

It routes through `friendlyMessage` rather than `friendlyError` so that a server
rejection keeps its own wording; `friendlyError` only understands Appwrite
exceptions and would flatten an `ApiFailure` into a generic apology.

### 12.3 Session restore, and the trap it avoids

`build()` calls `_restore()`. A 401 simply means no session. Any other failure
*after* a session proves real triggers a deliberate session discard:

```dart
// Past this point the session is real. If loading the profile fails, the
// SDK is left holding a live session while the router shows a signed-out
// UI — and the next sign-in is refused with user_session_already_exists,
// which no password can get past. Drop the session so the login screen the
// user is sent to actually works.
try {
  return await _resolveSignedIn(user);
} catch (e) {
  await _discardSession();
  return AuthSignedOut(message: friendlyMessage(e));
}
```

### 12.4 Profile bootstrap on first login

`_loadOrCreateProfile` reads the profile row; if absent, it asks the server to
mint one, then falls back to re-reading if the response did not echo the row:

1. `repo.profile(user.$id)` — return it if found.
2. `api.bootstrapProfile(name: ...)` — the server creates the row and the
   referral code. The name falls back to `'Friend'` if the Appwrite user has none.
3. If the response contains a `profile` map, parse it.
4. Otherwise re-read from the repository.
5. If still absent, throw `AuthFailure('Could not finish setting up your account.')`.

### 12.5 The full method surface

| Method | Flow |
| --- | --- |
| `signUp({name, email, password})` | `account.create(ID.unique(), ...)` → `account.createEmailToken(userId, email)` → state becomes `AuthAwaitingOtp`. Email and name are trimmed. |
| `verifyOtp(code)` | Requires `AuthAwaitingOtp`, else throws *"Start again to receive a new code."* → `account.createSession(userId, secret: code.trim())` → `invalidateJwt()` → `account.get()` → `AuthSignedIn`. On failure the user stays on the OTP screen so the code can be retried. |
| `resendOtp()` | No-op unless `AuthAwaitingOtp`; re-issues `createEmailToken`. |
| `signIn({email, password})` | `createEmailPasswordSession`, with a specific recovery path (below) → `invalidateJwt()` → `account.get()` → `AuthSignedIn`. |
| `sendPasswordReset(email)` | `account.createRecovery(email, url: 'https://cloud.appwrite.io/auth/recovery')`. Appwrite requires a URL; recovery completes on the hosted page until a deep-link handler ships. |
| `signOut()` | `deleteSession('current')` (failure tolerated) → `invalidateJwt()` → `AuthSignedOut`. |
| `abandonOtp()` | Drops straight to `AuthSignedOut`. |
| `refreshProfile()` | Re-reads the profile row after credits change. A failure is swallowed: *"A failed refresh must never sign the user out."* |

### 12.6 Two Appwrite behaviours handled explicitly

**Stale session blocking login.** Appwrite refuses a second session *before*
checking the password, so the user would see a credentials error for something
unrelated to their credentials. The controller clears and retries exactly once:

```dart
} on AppwriteException catch (e) {
  // A session this controller already gave up on can still be live in the
  // SDK. Appwrite refuses a second one, and refuses it before checking
  // the password — so the user sees a credentials error for something
  // that has nothing to do with their credentials. Clear it and retry
  // once; a genuinely wrong password still fails on the retry.
  if (e.type != 'user_session_already_exists') rethrow;
  await _discardSession();
  await _account.createEmailPasswordSession(
    email: email.trim(),
    password: password,
  );
}
```

**`emailVerification` stays false after OTP.** Login is deliberately *not* gated
on that flag:

```dart
// Deliberately not gated on `user.emailVerification`. Appwrite leaves that
// flag false after an OTP session is created, so branching to the OTP
// screen here would trap every returning user in a loop they could never
// finish. The emailed code is the gate at signup; password login is the
// "log in normally" path afterwards.
```

### 12.7 Derived providers

```dart
final authControllerProvider =
    AsyncNotifierProvider<AuthController, AuthState>(AuthController.new);

final currentProfileProvider = Provider<Profile?>((ref) {
  final state = ref.watch(authControllerProvider).value;
  return state is AuthSignedIn ? state.profile : null;
});

final currentUserIdProvider = Provider<String?>((ref) {
  final state = ref.watch(authControllerProvider).value;
  return state is AuthSignedIn ? state.user.$id : null;
});
```

`currentUserIdProvider` is the dependency that every other controller watches to
decide whether it has anything to load. Signing out therefore empties every
feature controller automatically.

<!--pagebreak-->

## 13. State management: the nine controllers

All nine live in `lib/state/`. The dependency graph:

```mermaid
flowchart TD
  AUTH["auth_controller<br/>AuthController · AsyncNotifier&lt;AuthState&gt;"]
  UID["currentUserIdProvider"]
  PROF["currentProfileProvider"]

  AUTH --> UID
  AUTH --> PROF

  TREES["trees_controller<br/>List&lt;Tree&gt;"]
  ITEMS["items_controller<br/>List&lt;TrackedItem&gt;"]
  REW["rewards_controller<br/>Notifier&lt;void&gt;"]
  LEAD["leaderboard_controller<br/>+ badges"]
  FOOT["footprint_controller"]
  FB["feedback_controller"]
  AIR["air_controller"]
  WX["weather_controller"]

  UID --> TREES
  UID --> ITEMS
  UID --> REW
  UID --> LEAD
  UID --> FOOT
  UID --> FB

  TREES -.->|"refreshProfile()"| AUTH
  ITEMS -.->|"refreshProfile()"| AUTH
  REW -.->|"refreshProfile()"| AUTH
  LEAD -.->|"refreshProfile()"| AUTH

  AIR --> WXNOTE[" "]
  style WXNOTE fill:none,stroke:none
```

Controllers that move credits call
`ref.read(authControllerProvider.notifier).refreshProfile()` afterwards, because
the balance shown in the UI comes from the cached profile row.

### 13.1 `TreesController` — `AsyncNotifier<List<Tree>>`

**Build.** Watches `currentUserIdProvider`; returns `const []` when signed out,
otherwise `repository.myTrees(userId)`.

**`plant({photoPath, fix, speciesCode, nickname, heightCm})` → `TreeSubmission`**

1. Read `currentUserIdProvider`; throw `ApiFailure('not_signed_in', ...)` if null.
2. `vision.checkPlant(photoPath)` — on-device ML Kit labelling.
3. `mediaService.processAndUpload(path, userId, prefix: 'plant')` — resize, hash,
   upload. The comment explains the ordering: *"The photo is uploaded before the
   API call because the server needs a stored file to hash and audit. If the call
   is then rejected the orphaned file is harmless: it is private to the user and
   never referenced."*
4. `api.plantTree(...)` with 16 fields: species, nickname, lat, lng, accuracy,
   photo file ID, pHash, mocked flag, address label, plant confidence, height,
   labels, altitude, altitude accuracy, heading, speed, fix timestamp.
5. `_settle()` — refresh the tree list, then refresh the profile.
6. Map the response into `TreeSubmission`.

**`verify({treeId, photoPath, fix, heightCm})` → `TreeSubmission`**

The same shape, plus `ref.invalidate(treeVerificationsProvider(treeId))` and the
additional response fields `streakBonus`, `streak`, `vestedCount`,
`vestingMonths`. The doc comment notes: *"The 30 m proof-of-presence rule is
enforced server-side; the client checks distance first only to avoid a pointless
upload."*

**`TreeSubmission`** distinguishes two very different outcomes:

```dart
/// `needsReview` is not a failure: the submission was accepted but routed to
/// manual review, so credits are withheld rather than denied. The UI has to
/// distinguish that from an outright rejection, which arrives as [ApiFailure].
```

Fields: `creditsAwarded`, `needsReview`, `reasons`, `streakBonus`, `streak`,
`balance`, `vestedCount`, `vestingMonths`, `treeId`; getters `totalCredits`
(= awarded + bonus) and `isFullyVested`.

**Derived providers**

| Provider | Type | Purpose |
| --- | --- | --- |
| `speciesProvider` | `FutureProvider<List<Species>>` | The species catalogue |
| `treeVerificationsProvider` | `FutureProvider.family<List<TreeVerification>, String>` | Check-in history for one tree |
| `treesControllerProvider` | `AsyncNotifierProvider` | The member's trees |
| `treeByIdProvider` | `Provider.family<Tree?, String>` | A selector over the loaded list, *not* a second fetch, so the detail screen updates itself when a check-in refreshes the list |
| `treesDueProvider` | `Provider<List<Tree>>` | Trees whose window is open now, soonest deadline first, nulls sorted last |

### 13.2 `ItemsController` — `AsyncNotifier<List<TrackedItem>>`

**Build.** `repository.myItems(userId)` — items where `holderId` is the caller,
ordered by `$updatedAt` descending.

**`issue(List<String> codes)` → `HandoverToken`.** Takes a best-effort
`quickFix()` location, calls `/transfer/issue`, refreshes. *"Location is
best-effort: a handover still works indoors without GPS, and the server simply
skips the proximity check when coordinates are absent."* The returned token
defaults to a 90-second expiry if the server's `expiresAt` cannot be parsed.

**`claim(String token)` → `ClaimResult`.** Calls `/transfer/claim`, refreshes the
item list *and* the profile — because claiming can pay the **sender** on a return
leg while the receiver's own holdings have also changed.

**`awaitHandover(token, {interval = 3s})` → `bool`.** Polls until the items leave
this user's hands. This exists because credits for a return are minted when the
*receiver* claims, so the sender's screen has no other way to learn the handover
completed. It contains a guard worth highlighting:

```dart
final watching = token.items.toSet();
// With no codes to watch, the "no longer held" test below is trivially
// true, which would report a completed handover that never happened.
if (watching.isEmpty) return false;
```

Transient network errors inside the loop are swallowed so polling continues until
the token expires.

**`lookup(String code)` → `ItemJourney`.** Calls `/item/lookup` and maps the item,
ownership flags, role, next legal state and custody history.

**Response parsing robustness.** `_skippedCodes` handles three different shapes
the server may return for a skipped item, and explains why none may be dropped:

```dart
/// Skipped entries arrive as a plain code, `{code, reason}`, or — when the item
/// could not be loaded at all — `{itemId, reason}`. Every entry must survive
/// into the list: a silently dropped one reads to the user as a successful
/// transfer of an item that never moved.
```

**Derived providers.** `itemsControllerProvider`, `returnableItemsProvider`
(items where `CustodyRules.next(state) != null`), and `itemJourneyProvider`
(`FutureProvider.family`).

### 13.3 `RewardsController` — `Notifier<void>`

A stateless action controller; all read state lives in sibling `FutureProvider`s.

**`redeem({reward, payload})` → `RedeemResult`.** Calls `/redeem`, then
invalidates `myRedemptionsProvider`, `creditHistoryProvider` and
`rewardsProvider` (stock changed) and refreshes the profile. The doc comment
records the security property: *"The server re-derives the balance from the ledger
before deducting, so a stale cached balance on this side cannot be used to
overspend."*

**`submitBill({photoPath, consumerNo, provider, providerCode, holderName, stateName})`
→ `BillSubmission`.**

1. `vision.readText(photoPath)` — on-device OCR.
2. Upload to `Buckets.billDocs` with `maxEdge: 2000` — larger than a tree photo,
   *"so a human reviewer can still read the stored copy if this lands in manual
   review."*
3. `api.submitElectricityAccount(...)` with the typed number and the OCR text.
4. Invalidate `electricityAccountProvider`, refresh the profile.

The OCR text travels with the request *as evidence for the server's own
comparison*, not as the verification itself.

**`guessConsumerNumber(photoPath)`.** Best-effort prefill via
`Vision.guessConsumerNumber`.

**Supporting types**

- `ElectricityAccount` — `consumerNo`, `provider`, `status`, `matchScore`,
  `rejectReason`; getters `isVerified`, `isPending`, `isRejected`, and `masked`,
  which shows only the last four digits.
- `BillSubmission` — `verified`, `message`, `matchScore`, `alreadyLinked`.
- `RedeemResult` — `creditsSpent`, `balance`, `voucherCode`, `status`.

**Derived providers.** `rewardsProvider`, `myRedemptionsProvider`,
`creditHistoryProvider`, `electricityAccountProvider`.

### 13.4 `leaderboard_controller.dart`

Contains the period selector, the board, and all badge state.

- `LeaderboardPeriod` enum — `allTime` (`all_time`) and `monthly` (`monthly`).
- `LeaderboardPeriodController extends Notifier<LeaderboardPeriod>` — a plain
  `Notifier` rather than `StateProvider`, *"which Riverpod 3 has moved to
  `legacy.dart`."*
- `leaderboardProvider` — asks the server to refresh the snapshot, tolerates a
  refresh failure (*"showing a slightly stale board beats showing an error
  screen"*), then reads `repository.leaderboard(period:)`.
- `myRankProvider` — finds the signed-in user in the loaded board.
- `badgesProvider`, `earnedBadgesProvider`.
- `BadgesController.sync()` — calls `/badges/sync`; if anything unlocked,
  invalidates `badgesProvider` and refreshes the profile. Returns
  `BadgeSyncResult(unlocked, balance)`.

The reason ranking cannot happen on the client is stated directly: *"`profiles` is
readable only by its owner, so ranking cannot be computed on the client."*

### 13.5 `footprint_controller.dart`

Defines an abstract `FootprintService` so the screens can be tested without a
network, with `ApiFootprintService` as the real implementation over four routes:
`/footprint/estimate`, `/footprint/save`, `/footprint/delete`,
`/footprint/methodology`. All four use `postIdempotent`.

The key architectural statement: *"The app does no emissions maths itself: it
sends what the person typed and shows what comes back, so there is one
implementation of the calculation."*

`footprintHistoryProvider` and `methodologyProvider` both set `retry: (_, _) =>
null`, with the reason given:

```dart
/// `retry: null`: Riverpod 3 would otherwise re-run a failing provider up to ten
/// times with backoff, leaving a card on "loading" for ~40 s when offline.
```

### 13.6 `feedback_controller.dart`

`AsyncNotifier<void>` with one method, `submit({category, message,
screenshotPath, refType, refId})`:

1. Require a signed-in user.
2. If a screenshot was supplied, upload it to `Buckets.feedbackMedia` with
   `maxEdge: 1080`. A failure here is swallowed — *"Send the words without the
   picture"* — because losing an entire report over an attachment is the wrong
   trade.
3. `_gather()` collects `appVersion` (`version+buildNumber` via
   `PackageInfo`), `platform`, and `deviceModel`
   (`manufacturer model (SDK n)` on Android, `machine (iOS version)` on iOS).
   Every lookup is individually wrapped: *"failing to read a model name must not
   stop a user telling us something."*
4. `api.submitFeedback(...)`.

### 13.7 `air_controller.dart`

Three providers, all read-only context for the dashboard:

- `airQualityServiceProvider` — constructs `AirQualityService`, disposes the HTTP
  client via `ref.onDispose`.
- `passiveLocationProvider` — `locationService.passiveFix()`. *"Passive on
  purpose: it never shows a permission dialog, so opening the dashboard cannot
  ambush someone who has not asked for anything."* Null means permission was
  never granted, and the card then offers a button instead.
- `airQualityProvider` — awaits the passive fix, returns null without one,
  otherwise fetches.

Both `FutureProvider`s set `retry: (_, _) => null` for the same forty-second
reason given above.

### 13.8 `weather_controller.dart`

Two providers. `forecastProvider` is a `FutureProvider.family` keyed by a Dart
record `({double lat, double lng})`, *"so trees in the same neighbourhood share
one request"* — the coordinates having already been snapped to 0.1° by the
service. Also `retry: null`.

<!--pagebreak-->

## 14. Data layer

### 14.1 `Repository` — every direct read in one file

`Repository` wraps a single `Databases` instance and exposes fifteen read
methods. A private `_list` helper centralises `listDocuments`.

| Method | Collection | Query | Limit |
| --- | --- | --- | --- |
| `myTrees(userId)` | `trees` | `equal('ownerId')`, `orderDesc('plantedAt')` | 100 |
| `treeById(treeId)` | `trees` | `getDocument`; 404 → `null` | — |
| `verifications(treeId)` | `tree_verifications` | `equal('treeId')`, `orderDesc('verifiedAt')` | 24 |
| `species()` | `species` | `equal('isActive', true)`, `orderAsc('sortOrder')` | 100 |
| `myItems(userId)` | `items` | `equal('holderId')`, `orderDesc($updatedAt)` | 100 |
| `custodyHistory(itemId)` | `custody_events` | `equal('itemId')`, `orderDesc('occurredAt')` | 50 |
| `rewards()` | `rewards` | `equal('isActive', true)`, `orderAsc('sortOrder')` | 100 |
| `myRedemptions(userId)` | `redemptions` | `equal('userId')`, `orderDesc('requestedAt')` | 50 |
| `ledger(userId)` | `credit_ledger` | `equal('userId')`, `orderDesc('occurredAt')` | 60 |
| `primaryElectricityAccount(userId)` | `electricity_accounts` | `equal('userId')`, `orderDesc('submittedAt')` | 1 |
| `myFootprints(userId)` | `footprints` | `equal('userId')`, `orderDesc('monthKey')` | 24 |
| `leaderboard({period})` | `leaderboard` | `equal('period')`, `orderAsc('rank')` | 100 |
| `badges(userId)` | `badges` + `user_badges` | Two parallel queries joined in Dart | 100 each |
| `profile(userId)` | `profiles` | `getDocument(documentId: userId)`; 404 → `null` | — |

Two methods swallow a 404 into `null` (`treeById`, `profile`) because "absent" is
a normal outcome, not an error. Everything else rethrows.

`badges(userId)` is the only join. It runs the catalogue query and the earned
query with `Future.wait`, builds a `Map<String, DateTime>` of earned dates keyed
by badge code, then maps every catalogue row through
`BadgeItem.fromMap(data, earnedAt: earnedAt[code])`. The reason is a product
decision: *"The badge catalog joined with what the caller has already earned, so
the UI can show locked badges with live progress rather than hiding them."*

`primaryElectricityAccount` returns the raw `Map<String, dynamic>` rather than a
typed model, and `ElectricityAccount.fromMap` in the rewards controller does the
parsing.

### 14.2 Models

All models extend `Equatable`, and all use the same three private coercion
helpers (`_int`, `_dbl`, `_date`) so a malformed or missing field degrades to a
default rather than throwing. Each model's `props` list is deliberately narrow —
only the fields whose change should trigger a rebuild.

#### `Tree` — `lib/data/models/tree.dart`

`TreeStatus` enum, with a wire value and a display label each:

| Wire | Label | `countsAsLiving` |
| --- | --- | --- |
| `pending_review` | In review | no |
| `alive` | Alive | **yes** |
| `at_risk` | Needs check-in | **yes** |
| `missed` | Check-in missed | no |
| `dead` | Lost | no |
| `rejected` | Rejected | no |

`Tree` carries 27 fields. Beyond the obvious ones, it stores the full GPS reading
for audit:

```dart
/// The rest of the GPS reading taken when the tree was registered.
///
/// Zero means "the device did not report it", not a measured zero — see
/// [hasAltitude]. These are kept for the audit trail rather than any
/// calculation; nothing in the credit maths reads them.
final double altitudeM;
final double altitudeAccuracyM;
final double headingDeg;
final double speedMps;

/// The device clock at the moment of the fix. Distinct from [plantedAt], which
/// is the server's time and stays the authority.
final DateTime? fixCapturedAt;
```

Computed getters:

| Getter | Logic |
| --- | --- |
| `displayName` | `nickname` if non-blank, else `speciesName` |
| `vestingProgress` | `(verificationCount / vestingMonths).clamp(0,1)` |
| `isFullyVested` | `verificationCount >= vestingMonths` |
| `isVerifiable` | Status must be living or `missed`; now must be at or after `nextVerifyAfter` and not past `verifyWindowEnd` |
| `untilVerifyOpens` | Duration to `nextVerifyAfter`, null if already open |
| `untilWindowCloses` | Duration to `verifyWindowEnd`, null unless verifiable |
| `ageInDays` | Days since `plantedAt` |
| `hasAltitude` | `altitudeM != 0 \|\| altitudeAccuracyM > 0` |

The vesting comment states the anti-fraud intent: *"Credits only vest as the tree
survives, so a fraudster would have to maintain a fake tree for a full year to
earn out."*

Also in this file: `Species` (code, name, scientificName, emoji,
co2PerYearGrams, creditsPerVerification defaulting to 10, matureHeightCm,
careTip), `VerificationStatus` (`approved` / `rejected` / `manual_review`), and
`TreeVerification`.

#### `Profile` — `lib/data/models/profile.dart`

Mirrors the `profiles` collection: identity, four credit counters, XP and level,
four activity counters, streaks, `trustScore`, ban state, electricity
verification.

The level curve is duplicated client-side as a top-level constant, with the
mirror relationship stated:

```dart
/// Level thresholds mirror `xp.level_curve` in app_config.
const kLevelCurve = <int>[0, 100, 250, 500, 900, 1500, 2400, 3600, 5200, 7200, 9800];
```

Level progress getters: `xpForNextLevel`, `xpAtLevelStart`, `levelProgress`
(clamped 0–1), `isMaxLevel`. Plus `levelTitle`, a switch over level 1–10 with a
fallback:

| Level | Title | Level | Title |
| --- | --- | --- | --- |
| 1 | Seedling | 6 | Woodland Guide |
| 2 | Sprout | 7 | Forest Friend |
| 3 | Sapling | 8 | Canopy Guard |
| 4 | Young Tree | 9 | Earth Steward |
| 5 | Grove Keeper | 10 | Green Legend |
| 11+ | Dhara Champion | | |

#### `item.dart` — the custody domain

This file holds the client's mirror of the custody state machine. Four enums and
three classes.

`PartyRole`: `factory`, `wholesaler`, `retailer`, `consumer`.

`ItemState` — nine states, each carrying its wire value, label and the role that
holds it:

| Wire | Label | Holder | `journeyProgress` |
| --- | --- | --- | --- |
| `at_factory` | At factory | factory | 0.00 |
| `with_wholesaler` | With wholesaler | wholesaler | 0.16 |
| `with_retailer` | With retailer | retailer | 0.32 |
| `with_consumer` | With you | consumer | 0.50 |
| `returned_to_retailer` | Returned to retailer | retailer | 0.66 |
| `returned_to_wholesaler` | Back to wholesaler | wholesaler | 0.80 |
| `returned_to_factory` | Back at factory | factory | 0.92 |
| `recycled` | Recycled | factory | 1.00 |
| `voided` | Void | factory | 0.00 |

`ProductType` — wire value, label, emoji and **default credit value**:

| Wire | Label | Default credits |
| --- | --- | --- |
| `pet_bottle` | PET bottle | 2 |
| `glass_bottle` | Glass bottle | 3 |
| `aluminium_can` | Aluminium can | 3 |
| `tetra_carton` | Tetra carton | 2 |
| `ewaste` | E-waste | 8 |
| `other` | Packaging | 1 |

`CustodyRules` is the client mirror, and declares its own subordinate status:

```dart
/// The single source of truth for legal custody moves.
///
/// Mirrored byte-for-byte in the `transfer` Appwrite Function — the client copy
/// exists only to fail fast and show a helpful message. The server decides.
```

Its API: `next(from)`, `senderRole(from)`, `receiverRole(from)`,
`directionFor(from)`, `awardsConsumerCredit(from)`, `isTerminal(s)`, and
`explain(from, actor)` which produces the user-facing sentence.

`TrackedItem` getters: `title` (product name, else `label · sizeMl`, else label)
and `effectiveCredits` (`creditValue` if > 0, else the product type's default).

#### `reward.dart`

`RewardType` — seven types with labels and emoji: `electricity_bill`,
`movie_voucher`, `mobile_recharge`, `shopping_voucher`, `metro_pass`,
`tree_donation`, `cash_transfer`.

`Reward.blockedReason({availableCredits, level, electricityVerified})` returns
the single most relevant blocker, in a deliberate order:

```dart
if (!isActive) return 'Not available right now';
if (!inStock) return 'Out of stock';
if (level < minLevel) return 'Unlocks at level $minLevel';
if (requiresElectricityAccount && !electricityVerified) {
  return 'Verify your electricity account first';
}
if (availableCredits < creditsCost) {
  return '${creditsCost - availableCredits} more credits needed';
}
return null;
```

`RedemptionStatus` — `pending`, `processing`, `fulfilled` ("Delivered"),
`failed`, `cancelled`; `isOpen` covers the first two.

`CreditEntry` maps every ledger `source` to a label and an emoji:

| Source | Label | Source | Label |
| --- | --- | --- | --- |
| `tree_plant` | Tree planted | `streak_bonus` | Streak bonus |
| `tree_verify` | Monthly check-in | `badge_bonus` | Badge unlocked |
| `tree_vesting` | Tree vesting bonus | `redemption` | Redeemed |
| `bottle_return` | Packaging returned | `reversal` | Reversed |
| `referral` | Referral bonus | `admin_adjustment` | Adjustment |

`BadgeItem.progressFrom({...seven stats})` switches on `metric` to pick the
relevant counter and returns `(current / threshold).clamp(0,1)`.

`LeaderboardEntry` has two factories: `fromMap` for a snapshot row and
`fromProfile(map, rank)` for deriving an entry directly from a profile when no
snapshot exists yet.

<!--pagebreak-->

## 15. Core services

### 15.1 `appwrite.dart` — SDK wiring

A single `Appwrite` class constructs the `Client` from `Env`, and exposes
`Account`, `Databases`, `Storage` and `Functions`. Five providers expose them:
`appwriteProvider`, `accountProvider`, `databasesProvider`, `storageProvider`,
`functionsProvider`. The header states the boundary again:

```dart
/// design. Every credit-minting write goes through an Appwrite Function that
/// holds the API key server-side.
```

### 15.2 `api.dart` — the function gateway

Already covered for JWT handling in §6.1. Two further aspects:

**The response envelope.** Every call unwraps `{ok, data}` or `{ok, error}`:

- Empty `responseBody` → `ApiFailure('function_error', ...)`.
- Non-object JSON → `ApiFailure('bad_response', 'Unexpected server response.')`.
- `ok: true` → returns `data` as a map (or `{}`).
- `ok: false` → throws `ApiFailure(code, message, details)`.

**`postIdempotent`** retries exactly once, and only on `function_error`:

```dart
/// The first call into a freshly started function runtime can fail at the
/// platform level with an empty reply (seen right after a deploy: HTTP 500
/// "general_unknown" and no function logs), and the very next call works.
/// For a read or an idempotent write a second try is harmless.
///
/// Never use this for anything that moves credits. If the first call had
/// actually landed, a blind retry could repeat the payout.
```

It is used for the four footprint routes and nothing else. Every credit-moving
call uses plain `post`.

The complete client-side route surface:

| Method | Route |
| --- | --- |
| `bootstrapProfile` | `/profile/bootstrap` |
| `plantTree` | `/tree/plant` |
| `verifyTree` | `/tree/verify` |
| `issueTransfer` | `/transfer/issue` |
| `claimTransfer` | `/transfer/claim` |
| `lookupItem` | `/item/lookup` |
| `mintItems` | `/item/mint` |
| `redeem` | `/redeem` |
| `submitElectricityAccount` | `/electricity/submit` |
| `submitFeedback` | `/feedback/submit` |
| `syncBadges` | `/badges/sync` |
| `refreshLeaderboard` | `/leaderboard/refresh` |

`fixCapturedAt` is serialised as `toUtc().toIso8601String()` with the reason
given: *"UTC: this is stored as an instant, and a local-time string would be
ambiguous without also shipping the offset."*

### 15.3 `location.dart` — GPS with the checks the tree flow needs

The class doc names the two things that matter beyond reading a coordinate:

```dart
///   - [Position.isMocked] tells us a spoofing app supplied the fix. That is
///     the single cheapest and strongest anti-fraud signal available on
///     Android, and the server treats it as disqualifying.
///   - Accuracy is sampled repeatedly. A first GPS fix is often 50-100 m out,
///     which would fail a 30 m radius check for an honest user standing right
///     next to their tree.
```

**`LocationProblem`** — seven values: `serviceDisabled`, `permissionDenied`,
`permissionDeniedForever`, `timeout`, `mocked`, `inaccurate`, `unknown`.

**`LocationFix`** — eleven fields, built from a platform `Position` by a single
factory, with a stated reason for the centralisation: the same copy used to be
hand-written in three methods, and a field added to one and forgotten in another
is drift that only surfaces in an audit. `capturedAt` is kept distinct from
`DateTime.now()` because a fix can be served from a cache seconds old, *"and a
stamp claiming a time the reading does not have would be a lie in an audit
trail."*

**`LocationBackend`** is an abstract seam over Geolocator's static methods,
existing purely for testability: *"Putting them behind this seam is what lets
every failure path — a refused permission, a fix that never arrives, two requests
racing — be exercised without a phone."* `GeolocatorBackend` is the production
implementation.

**Shared permission request.** A real concurrency bug is solved by sharing one
in-flight future across all callers:

```dart
/// The plant screen starts a live position stream and a precise fix in the
/// same frame, and on a first run both found permission undecided and both
/// asked the OS for it. Android allows one request at a time and the plugin
/// throws `PermissionRequestInProgressException` for the second, so one of the
/// two silently failed — and when it was the stream, the map had no position
/// and sat on "Finding you" with nothing to say why. Sharing one in-flight
/// request means everyone waits for the same answer.
static Future<void>? _permissionInFlight;
```

`_ensureReady()` additionally catches `PermissionRequestInProgressException`,
waits 600 ms, and re-reads the result rather than asking again.

**The five position-reading methods**, each tuned to its job:

| Method | Accuracy | Timeout | Prompts? | Used for |
| --- | --- | --- | --- | --- |
| `bestFix({targetAccuracyM = 15, maxSamples = 5, budget = 18s, sampleGap = 700ms})` | `bestForNavigation` | 20 s per sample | Yes | The submitted reading for plant and verify |
| `quickFix()` | `medium` | 8 s | Yes | Tagging a handover; returns `null` on any failure |
| `lastKnown()` | cached | — | **No** | Placing the map immediately; display only, never submitted |
| `passiveFix({timeout = 8s})` | `low` | 8 s | **No** | Dashboard air-quality context |
| `watch({distanceFilterM = 2})` | `high` | — | Yes (settled first) | Live map tracking |

`bestFix` is the heart of it. It loops until it has enough samples, runs out of
budget, or hits the target accuracy, keeping the most accurate fix seen. A mocked
fix aborts immediately:

```dart
// Reject a spoofed fix immediately: no later sample can restore trust in
// a device that is actively faking its position.
if (position.isMocked) {
  throw const LocationFailure(
    LocationProblem.mocked,
    'Your device is reporting a fake location. Turn off any GPS spoofing '
    'app. (Android emulators report a simulated location, so use a real '
    'phone for this step.)',
  );
}
```

`watch` asks for `high` rather than navigation-grade accuracy deliberately: *"the
submitted reading comes from [bestFix], and the more demanding setting only made
this stream slower to produce its first point indoors."*

**`describe(lat, lng)`** reverse-geocodes to a short label such as
"Koramangala, Bengaluru" by joining `subLocality`, `locality` and
`administrativeArea`, de-duplicated. It is explicitly cosmetic: *"the server
never trusts a client-supplied address, so a failure here degrades to null rather
than blocking the flow."*

Also exposed: `distanceTo(lat, lng)` (a live distance stream for the "walk
closer" indicator), `openSettings()`, `openLocationSettings()`, and
`distanceBetween(...)`.

### 15.4 `media.dart` — photo processing and upload

The governing constraint is stated up front:

```dart
/// Photos are always captured in-app through the camera, never picked from the
/// gallery. That single constraint removes the easiest cheat (downloading a
/// picture of a tree), and the perceptual hash catches the rest.
```

**Processing runs on a background isolate** via `compute`, because a 12 MP
capture is around 4 MB and decoding it on the UI isolate drops frames. The
pipeline in `_processPhoto`:

1. `img.decodeImage(bytes)` — throws `FormatException('Could not read that
   photo.')` on failure.
2. Downscale so the longest edge is at most `maxEdge`, using
   `Interpolation.average`. Images already smaller are left alone.
3. `img.encodeJpg(resized, quality: quality)`.
4. `PHash.ofBytes(jpeg)` — computed from the **resized** image *"so the value is
   stable regardless of the device's capture resolution."*

Defaults are `maxEdge: 1440`, `quality: 82`. Call sites override `maxEdge`: 2000
for bills, 1080 for feedback screenshots.

**Upload** uses `InputFile.fromBytes` (no temp file to clean up), a filename of
`<prefix>_<millis>.jpg`, and crucially `permissions: [Permission.read(Role.user(userId))]`
— the uploader is the only reader. Progress is normalised from Appwrite's 0–100
to 0–1.

**Viewing** must go through the authenticated SDK (`getFileView`) because the
buckets are private; a plain image URL will not work. `cached()` writes to
`getApplicationCacheDirectory()` as `<bucketId>_<fileId>.jpg`, and
`photoBytesProvider` is a `FutureProvider.family` keyed by `"bucket/fileId"`.

### 15.5 `vision.dart` — on-device checks

The scope of this file is honestly bounded in its own doc comment:

```dart
/// The pretrained ML Kit image labeller is deliberate: it costs nothing, runs
/// offline, and rules out the obvious cheats (a photo of a wall, a screenshot,
/// a pet). Training a custom classifier only becomes worthwhile once there are
/// a few thousand reviewed submissions to learn from, and even then the real
/// deterrent is credit vesting rather than the model.
```

`ImageLabeler` is created with `confidenceThreshold: 0.4` — a generous floor,
because *"ML Kit's own labels are the coarse filter, and the server applies the
real cutoff from app_config."* The recogniser uses `TextRecognitionScript.latin`.
Both are lazily created and closed by `dispose()`, wired to `ref.onDispose`.

**The 25 plant labels**: `plant`, `tree`, `leaf`, `flower`, `grass`, `forest`,
`woody plant`, `flowerpot`, `houseplant`, `garden`, `vegetation`, `branch`,
`shrub`, `soil`, `bud`, `sapling`, `moss`, `fern`, `palm tree`, `bamboo`,
`lawn`, `plantation`, `jungle`, `nature`, `flora`.

**The 12 screen labels**: `screenshot`, `monitor`, `television`, `computer`,
`laptop`, `display`, `mobile phone`, `screen`, `website`, `text`, `document`,
`paper`.

**`checkPlant(path)`** processes the image, then walks every label tracking the
best plant score and the best screen score. The veto rule:

```dart
// A photo of a screen showing a tree is not a planted tree. When the
// screen signal is stronger than the plant signal, treat it as a fail.
if (screenScore > 0.6 && screenScore > best) {
  return PlantCheck(
    confidence: 0,
    labels: names,
    isPlant: false,
    topLabel: 'screen',
  );
}
```

Both conditions must hold: the screen signal must exceed 0.6 **and** exceed the
plant signal. Any exception returns `PlantCheck.empty`, because *"A vision
failure must not block a genuine submission; the server still applies its own
checks and can route to manual review."*

**`readText(path)`** returns the OCR text, or `''` on failure.

**`guessConsumerNumber(ocrText)`** is a static helper that splits the text into
lines and tries this pattern against each:

```dart
final labelled = RegExp(
  r'(consumer|account|service|k\.?no|ca)\s*(no|number|id)?\s*[:.\-]?\s*([A-Z0-9\-]{6,20})',
  caseSensitive: false,
);
```

Group 3 is accepted only if it contains at least one digit, and is upper-cased.
It is prefill only — *"The server still verifies what the user submits."*

### 15.6 `air_quality.dart`

**Provider.** Open-Meteo, host `air-quality-api.open-meteo.com`, path
`/v1/air-quality`, **no API key**. The licensing position is recorded:

```dart
/// No API key. The free tier is licensed for non-commercial use and requires
/// attribution (CC BY 4.0); an app that pays out real rewards should move to
/// their commercial plan, which is a change of host and a key here and nothing
/// else.
```

**Privacy by coordinate rounding.** Coordinates are snapped to 0.1° — roughly
11 km — before leaving the device:

```dart
/// Privacy: coordinates are rounded to 0.1 degree (about 11 km) before they
/// leave the device. That is the resolution of the underlying model anyway, so
/// nothing is lost, and the service never learns where in a district someone is
/// standing. It also means nearby calls share one cache entry.

static double snap(double degrees) => (degrees * 10).round() / 10;
static String cacheKey(double lat, double lng) => '${snap(lat)},${snap(lng)}';
```

**Requested fields.** `us_aqi`, `pm2_5`, `pm10`, `ozone`, `nitrogen_dioxide`,
`carbon_dioxide`, with `timezone=auto`.

**Caching and coalescing.** TTL 15 minutes, request timeout 8 seconds. Only
successes are cached, *"so a failure is retried on the next ask instead of being
served back for a quarter of an hour."* Concurrent callers share one in-flight
request, and the cleanup contains a genuinely subtle fix:

```dart
// The cleanup is a block, not `=> _inFlight.remove(key)`: `whenComplete`
// waits for any Future its callback returns, and `remove` hands back this
// very request, so the arrow form made it wait on itself and never finish.
return _inFlight[key] ??= _load(snap(lat), snap(lng), key).whenComplete(() {
  _inFlight.remove(key);
});
```

**Plausibility windows.** Each field is accepted only inside a physical range,
and anything outside becomes `null` rather than an error:

| Field | Range |
| --- | --- |
| `us_aqi` | 0 – 500 |
| `pm2_5` | 0 – 2000 µg/m³ |
| `pm10` | 0 – 5000 µg/m³ |
| `ozone` | 0 – 2000 |
| `nitrogen_dioxide` | 0 – 5000 |
| `carbon_dioxide` | 250 – 1500 ppm |

The CO₂ window has its own justification: *"Ambient CO2 anywhere on Earth is a
few hundred ppm. A value outside this window is a model fault, and showing it
would be worse than showing nothing."*

**`AirBand`** implements the published US EPA breakpoints, each band carrying a
label and a sentence of advice:

| Band | US AQI | Label |
| --- | --- | --- |
| `good` | 0 – 50 | Good |
| `moderate` | 51 – 100 | Moderate |
| `sensitive` | 101 – 150 | Unhealthy for sensitive groups |
| `unhealthy` | 151 – 200 | Unhealthy |
| `veryUnhealthy` | 201 – 300 | Very unhealthy |
| `hazardous` | 301+ | Hazardous |

The `veryUnhealthy` advice is tailored to the app's purpose: *"Avoid outdoor
exertion. Planting is best left for a clearer day."*

Error messages are specific: a 429 becomes *"The air quality service is busy. Try
again in a moment."*, any other non-200 reports the status code, a timeout and a
connection failure each have their own wording, and a recognisable response with
no usable figures becomes *"There is no air data for this place yet."*

### 15.7 `weather.dart`

Same arrangement as air quality: Open-Meteo, host `api.open-meteo.com`, path
`/v1/forecast`, no key, 0.1° snapping, in-flight coalescing with the identical
`whenComplete` note. TTL is **30 minutes**, timeout 8 seconds.

**Query.** `daily=precipitation_sum,temperature_2m_max`, `past_days=3`,
`forecast_days=4`, `timezone=auto` — giving three days of history, today, and
three days ahead.

**What is cached is the raw response, not the parsed forecast**, for a precise
reason:

```dart
/// The raw response is what is kept, not the parsed forecast: "today" moves, so
/// the position of today in the list is worked out again on every read.
```

And when a cached window no longer contains today — it is past midnight at the
place — the parse throws `FormatException` and the code falls through to a fresh
fetch.

**Finding "today" correctly.** `Forecast.fromOpenMeteo(json, nowUtc)` adds the
API's own `utc_offset_seconds` to the current UTC time before formatting the
date key, *"so a phone in another time zone still reads the right day."*

**Plausibility windows.** Rainfall 0–1500 mm, max temperature −60 to 60 °C.

**Null-safe aggregation.** `rainBetween(from, to)` and `maxTempBetween(from, to)`
both return `null` when no day in the range has a reading, *"so 'no data' is
never mistaken for 'no rain'."*

**`CareThresholds`** — the watering rules, with the honesty caveat attached:

```dart
/// Rules of thumb for watering a *young* tree, chosen to be cautious rather
/// than clever. They are general, not species-specific, and the screen says so.
```

| Constant | Value | Meaning |
| --- | --- | --- |
| `rainComingMm` | 5.0 | Rain over today and tomorrow that makes watering pointless |
| `soakedMm` | 10.0 | Rain over the last three days after which soil is likely still moist |
| `dryMm` | 2.0 | Below this, over both windows, it is dry |
| `hotC` | 35.0 | A day this hot dries the soil quickly |

**`careAdvice(forecast)`** evaluates in priority order and returns one of five
`CareKind` values, or `null` when the forecast has too little in it *"to say
anything honest"*:

1. `soon >= 5 mm` → `rainComing`, "Rain is on the way".
2. `recent >= 10 mm` → `soaked`, "The soil should still be moist".
3. Both windows read **and** both below 2 mm → `hotAndDry` if a high of ≥ 35 °C
   is forecast, otherwise `dry`. The dry claim is only made when both windows
   were actually read: *"'Dry' is a claim about two windows. Say it only when
   both were read."*
4. Either window read → `mixed`, "Some rain around".
5. Neither read → `null`.

<!--pagebreak-->

## 16. Utilities — `lib/core/utils/`

### 16.1 `phash.dart` — the duplicate-photo defence

This is the single most important anti-fraud primitive on the client, and the
cheapest. Its purpose is stated precisely:

```dart
/// This is the cheapest defence against the most common cheat: submitting the
/// same photo (or one pulled off the internet) for a different tree or month.
/// A pHash survives resizing, re-compression and small brightness shifts, so
/// near-duplicates still collide.
///
/// Output is 64 bits rendered as 16 hex chars.
```

Constants: `_size = 32` (working resolution), `_lowFreq = 8` (the DCT block
kept).

**Algorithm — `PHash.ofBytes(bytes)`**

```mermaid
flowchart LR
  A["JPEG bytes"] --> B["decodeImage"]
  B --> C["grayscale"]
  C --> D["copyResize 32x32<br/>Interpolation.average"]
  D --> E["2D DCT<br/>rows then columns"]
  E --> F["take 8x8 block<br/>drop DC term (0,0)"]
  F --> G["63 coefficients"]
  G --> H["median"]
  H --> I["bit = coeff > median"]
  I --> J["16 hex chars<br/>final nibble padded"]
```

Step by step:

1. Decode; a failure throws `FormatException('Unsupported or corrupt image')`.
2. Convert to grayscale, resize to exactly 32 × 32 using averaging
   interpolation.
3. Read the red channel of each pixel into a 32 × 32 matrix of doubles (the
   image is already grayscale, so all channels agree).
4. Apply a separable 2D DCT. The implementation precomputes the cosine table and
   transforms rows then columns — *"O(n^3) instead of the naive O(n^4)"* — scaling
   the zero-frequency term by `sqrt1_2`.
5. Collect the top-left 8 × 8 block **excluding** the DC term at (0,0), *"it only
   encodes average brightness"*. That yields 63 coefficients.
6. Compute the median of those 63 values.
7. Emit one bit per coefficient: 1 if above the median, 0 otherwise, packed four
   bits at a time into hex characters. Since 63 is not a multiple of 4, the final
   nibble is left-shifted to pad, *"so the hash is a stable width"* — giving
   16 hex characters.

**Comparison.** `hamming(a, b)` XORs each hex digit pair and counts set bits,
returning 64 if the lengths differ. The interpretation is documented: *"0 means
identical, >10 means unrelated images."* The server's duplicate threshold is 8.

**Bucketing.** `prefix(hash)` returns the first four characters, used *"as a
coarse bucket key so we can shortlist candidates server-side before doing exact
Hamming comparisons."* This is what keeps duplicate detection a bounded query
rather than a full-table scan.

Note that the hash is computed on the **resized** JPEG inside `MediaService`, so
the same photograph always produces the same hash regardless of the capturing
device's sensor resolution.

### 16.2 `tree_co2.dart` — CO₂ attribution

`computeTreeCo2(species, trees)` returns a `TreeCo2` or `null`. The honesty
caveat leads the file:

```dart
/// These are typical figures for a *mature* tree of each species, as stored in
/// the `species` collection. They are estimates, not measurements: real uptake
/// depends on age, climate, soil and care, and a sapling absorbs far less than
/// a grown tree in its first years. The UI says so wherever it shows them.
```

The logic:

1. Filter to "real" species — those whose code is not `other` and whose
   `co2PerYearGrams > 0`. The `other` entry is excluded because *"it is a
   placeholder for 'I don't know what this is', so it says nothing about what a
   typical tree does."* Returns `null` if nothing is left.
2. `avgGrams` is the unweighted mean over those species.
3. Build a code → grams map.
4. For each of the member's trees, skip unless `status.countsAsLiving` — *"A tree
   still in review, or one that has died, is not absorbing anything the member
   can claim."* Add its species figure, falling back to the average for an
   unknown species *"rather than to zero, which would quietly undercount."*

`TreeCo2` exposes `avgKgPerYear`, `myKgPerYear`, `myLivingTrees`, and
`avgGramsPerDay` (= `avgKgPerYear * 1000 / 365`).

Two formatters live here. `formatKg` drops the decimal above 10 kg because *"a
decimal on an estimate that rough suggests precision it does not have."*
`formatCo2` switches to tonnes above 1000 kg, since *"'1881 kg' is harder to read
than '1.9 t'."*

### 16.3 `growth.dart` — height history

`growthPoints(rows)` filters verification rows to those that are **approved**
*and* have `heightCm > 0`, sorts by date, then collapses multiple readings on the
same calendar day to the later one. Three rules, each with a reason:

```dart
/// Only approved check-ins count: a held or rejected one has not been accepted
/// as true. A zero height means "not entered", not a tree of no height. Two
/// readings on the same calendar day collapse to the later one, so a retry does
/// not draw a spike.
```

`growthSummary(points)` returns `null` below two points. Otherwise it reports the
difference, the span (`"since the first check-in"` under 1.5 months, else
`"over N months"`), and a per-month rate when the span justifies one. A negative
difference is reported honestly rather than hidden, because *"Heights are typed
in by the owner"*:

> Recorded 4 cm shorter over 5 months. Heights are measured by hand, so small
> differences are normal.

### 16.4 `formatters.dart` — the `Fmt` class

Locale is `en_IN` throughout, with `₹` and no decimal digits for currency.

| Member | Behaviour |
| --- | --- |
| `credits(num)` | Indian decimal grouping |
| `rupees(num)` | `₹` prefix, whole rupees |
| `date` / `fullDate` / `monthName` | `d MMM`, `d MMM yyyy`, `MMMM yyyy` |
| `stamp(DateTime)` | `d MMM yyyy, HH:mm:ss` plus a UTC offset |
| `utcOffset(DateTime)` | `UTC+05:30`, computed from `timeZoneOffset` |
| `latDms` / `lngDms` | Degrees-minutes-seconds with hemisphere |
| `co2(int grams)` | g below 1000, kg below 1 000 000, else t |
| `height(int cm)` | cm below 100, else metres to 2 dp |
| `relative(DateTime)` | Handles both past and future ("in 3 days", "yesterday") |
| `countdown(Duration)` | `mm:ss`, or `h:mm:ss` past an hour; "expired" if negative |
| `monthKey([when])` | `YYYY-MM` in **UTC** — matches the server |
| `initials(String)` | First and last initial |
| `ordinal(int)` | `1st`, `2nd`, `3rd`, `11th`, `21st` |
| `maskConsumerNo(String)` | Bullets except the last four characters |

Two implementation details are worth preserving. The timestamp includes seconds
and the zone because it labels evidence:

```dart
/// Seconds and the offset are both deliberate. This labels evidence, and
/// "14:32" with no zone is ambiguous the moment the record is read anywhere
/// else. The offset is computed from [DateTime.timeZoneOffset] rather than a
/// DateFormat pattern because Dart's intl does not implement the timezone
/// pattern characters.
```

And the DMS conversion rounds *before* splitting, to make carries work:

```dart
// Rounded to tenths of an arcsecond *before* being split into parts.
// Rounding each part on its own lets 59.97" print as "60.0", which is not
// valid notation — the carry into minutes, and on into degrees, has to
// happen while this is still a single number.
var tenths = (value.abs() * 36000).round();
```

Latitude pads degrees to 2 digits and longitude to 3, so stacked coordinate lines
align. `initials` iterates runes rather than indexing characters, *"so a leading
emoji or Devanagari glyph is not split into a broken surrogate half."*

### 16.5 `geo.dart` — the `Geo` class

- `earthRadiusM = 6371000.0`.
- `distanceM(...)` — haversine. *"Accurate enough at the 30 m scale we care
  about, and far cheaper than Vincenty."*
- `encode(lat, lng, {precision = 9})` — standard base-32 geohash, interleaving
  longitude and latitude bits. The comment notes *"Geohash lets us prefix-query
  nearby trees without PostGIS"* and that precision 8 is roughly 38 m × 19 m.
- `neighbourPrefixes(lat, lng, {precision = 6})` — the cell plus its eight
  neighbours, offsetting by `0.0009°` (~100 m) in each direction, *"so a tree
  sitting just across a cell boundary is still found."*
- `prettyDistance(metres)` — metres below 1 km, else kilometres to 1 dp.

The same haversine and geohash algorithms are reimplemented server-side in
`context.js`; both produce identical results for the same inputs.

### 16.6 `validators.dart` — the `Validate` class

Purpose: *"These mirror Appwrite's own server-side rules so the user gets an
inline message instead of a round-trip and a raw API error."*

| Validator | Rule |
| --- | --- |
| `name` | Required, 2–128 characters after trimming |
| `email` | `^[^@\s]+@[^@\s.]+\.[^@\s]{2,}$` — deliberately permissive |
| `password` | Required, 8–265 characters (Appwrite's minimum is 8) |
| `loginPassword` | Presence only |
| `consumerNo` | 6–20 characters, `^[A-Z0-9-]+$` after normalisation |

The permissive email pattern has a reason: *"the emailed code is the real proof
the address works, so an over-strict pattern here only rejects valid addresses."*

`normalizeConsumerNo` is the critical one, because it must agree with the server
character for character:

```dart
/// Normalises a consumer number the same way the server does: trimmed,
/// uppercased, with all whitespace removed.
///
/// Both sides must agree character for character. Submitting the raw text
/// while validating something else would let a value pass here and fail on
/// the server, or match the bill photo on one side but not the other.
static String normalizeConsumerNo(String? value) =>
    (value ?? '').trim().toUpperCase().replaceAll(RegExp(r'\s+'), '');
```

The server performs `str(body.consumerNo, 40).toUpperCase().replace(/\s+/g, '')`
— the same three operations. The validator even explains why slashes and dots are
rejected client-side: they appear on some printed bills but the server refuses
them, so saying so inline avoids a wasted round trip.

### 16.7 `errors.dart`

One function, `friendlyMessage(Object?)`, which is the single "what do I show the
user?" entry point. It unwraps the app's own exception types first and only falls
back to Appwrite translation:

```dart
return switch (error) {
  ApiFailure(:final message) => message,
  LocationFailure(:final message) => message,
  // Raised by photo processing when a capture cannot be decoded.
  FormatException(:final message) =>
    message.isEmpty ? 'That photo could not be read.' : message,
  _ => friendlyError(error),
};
```

The ordering matters: the server writes messages for humans — it explains exactly
why a check-in was rejected — and passing those through `friendlyError` (which
only understands Appwrite exceptions) would replace them with a generic apology.

### 16.8 `haptics.dart`

Centralised so feedback is consistent. Four primitives (`tap`, `press`, `thud`,
`select`) plus four composites built from timed bursts, because *"Android has no
native 'success'/'error' pattern"*:

| Pattern | Sequence |
| --- | --- |
| `success()` | light → 90 ms → medium |
| `error()` | heavy → 110 ms → heavy (two sharp taps, used for a rejected scan) |
| `celebrate()` | light → 80 ms → medium → 80 ms → heavy (rising, for credits and level-ups) |
| `warn()` | medium → 70 ms → light (falling) |

<!--pagebreak-->

## 17. Screens and navigation

### 17.1 `DashboardShell` — the signed-in container

Five tabs inside an `IndexedStack` behind a custom floating bar:

| Index | Label | Active icon | Screen |
| --- | --- | --- | --- |
| 0 | Home | `home_rounded` | `HomeScreen` |
| 1 | Trees | `park_rounded` | `TreesScreen` |
| 2 | Scan | `qr_code_scanner_rounded` | `ScanScreen` |
| 3 | Rewards | `redeem_rounded` | `RewardsScreen` |
| 4 | You | `person_rounded` | `ProfileScreen` |

`IndexedStack` rather than a swapped child, for a stated reason: *"keeps each
tab's scroll position and in-flight futures alive when switching, which matters
because several tabs hold camera or location state that is expensive to
rebuild."*

**Back-button behaviour.** `PopScope` with `canPop: _index == 0` returns to Home
from any sub-tab instead of closing the app.

**The floating-bar inset problem.** The shell sets `extendBody: true`, so the bar
paints *over* each tab. A tab with its own bare `Scaffold` measures from the
screen edge and cannot know the bar is there. The shell therefore exports a
helper, and the comment records the bug that motivated it:

```dart
/// The shell sets `extendBody: true`, so the bar is painted *over* each tab
/// rather than beside it. A tab with its own bare [Scaffold] measures from the
/// screen edge and has no idea the bar is there — which is how the trees tab's
/// "Plant a tree" button ended up positioned entirely behind it and invisible.
/// Anything pinned to the bottom of a tab needs this.
double dashboardBottomInset(BuildContext context) =>
    _barHeight + _barMargin + MediaQuery.viewPaddingOf(context).bottom * 0.4;
```

with `_barHeight = 78.0` and `_barMargin = 12.0`. Erring high is the safe
direction: a few extra points of gap is invisible, a few points short clips
content.

**Bar styling.** `AppColors.forestInk` background, 26 px radius, a 24 px blur
shadow, and per-tab animation over 240 ms: an `AnimatedSlide` lift of −0.12 with
`easeOutBack`, an `AnimatedContainer` background tint of `AppColors.lime` at 18 %
alpha, and an `AnimatedDefaultTextStyle` shifting from 10.5 px / w600 to 11 px /
w800. The lift-plus-colour approach *"reads as 'selected' without moving
neighbouring tabs around."* Tab selection fires `Haptics.select()`.

**Shared pull-to-refresh.** `refreshDashboard(ref)` invalidates eight providers
(`rewardsProvider`, `creditHistoryProvider`, `badgesProvider`,
`leaderboardProvider`, `passiveLocationProvider`, `airQualityProvider`,
`speciesProvider`, `footprintHistoryProvider`) and then awaits refreshes of the
trees and items controllers. Invalidating the location providers is deliberate:
*"A pull to refresh is also how someone who just switched location on gets the
air card to notice."*

### 17.2 Screen directories

| Directory | Contents |
| --- | --- |
| `screens/auth/` | `SplashScreen`, `WelcomeScreen`, `SignupScreen`, `LoginScreen`, `OtpScreen` |
| `screens/home/` | `DashboardShell`, `HomeScreen` |
| `screens/trees/` | Tree list, tree detail, the plant flow, the check-in flow, map |
| `screens/scan/` | `ScanScreen` — item lookup, handover issue and claim |
| `screens/rewards/` | Reward catalogue, redemption, electricity bill linking |
| `screens/leaderboard/` | Leaderboard, `BadgesScreen` |
| `screens/footprint/` | `FootprintScreen`, `MethodologyScreen` |
| `screens/profile/` | `ProfileScreen`, credit history, feedback |

### 17.3 `HomeScreen` — ordered by urgency

The dashboard's ordering principle is explicit: *"Ordered by urgency rather than
by module, so a check-in whose window is about to close is the first thing on
screen."*

It takes two callbacks from the shell (`onSeeAllTrees`, `onScan`) so its
call-to-action buttons can switch tabs rather than push routes. Private
components: `_Header` (with `_StreakChip`), `_BalanceCard`, `_LevelBar`.

### 17.4 `BadgesScreen` — locked badges stay visible

```dart
/// Locked badges are deliberately visible. A hidden goal cannot motivate
/// anyone, and the progress bar is the whole point of the screen.
```

This is why `Repository.badges()` performs the catalogue/earned join rather than
simply listing `user_badges`. Components: `_Header`, `_BadgeTile`, `_BadgeSheet`
(a `ConsumerWidget` detail sheet), `_SheetLine`.

### 17.5 `FootprintScreen` and `MethodologyScreen`

`FootprintScreen` is a `ConsumerStatefulWidget` that collects inputs and renders
whatever the server returns — it performs no arithmetic:

```dart
/// what the server returns, so there is one implementation of the calculation
/// and one list of sources.
```

Components: `_Heading`, `_Field`, `_Stepper`, `_StaleNote`.

`MethodologyScreen` renders the `/footprint/methodology` response, and the reason
it is served rather than hard-coded is a correctness guarantee: *"Served by the
same server that does the calculation, so this page cannot quote a different
factor from the one actually used."* Components: `_Body`, `_Title`, `_Block`,
`_Para`.

<!--pagebreak-->

# Part IV — The server: Appwrite Function `api`

## 18. Entry point — `functions/api/src/main.js`

### 18.1 Purpose

```javascript
/**
 * Single entry point for every privileged operation in Dhara.
 *
 * The client holds no API key. It calls this function with a short-lived JWT,
 * and every rule that decides whether credits are minted lives on this side of
 * the boundary.
 */
```

### 18.2 The complete route table

Member routes (16):

| Route | Handler | Module |
| --- | --- | --- |
| `/health` | inline, before auth | `main.js` |
| `/profile/bootstrap` | `bootstrap` | `routes/profile.js` |
| `/tree/plant` | `plant` | `routes/tree.js` |
| `/tree/verify` | `verify` | `routes/tree.js` |
| `/transfer/issue` | `issue` | `routes/transfer.js` |
| `/transfer/claim` | `claim` | `routes/transfer.js` |
| `/item/lookup` | `lookup` | `routes/transfer.js` |
| `/item/mint` | `mint` | `routes/transfer.js` |
| `/redeem` | `redeem` | `routes/redeem.js` |
| `/electricity/submit` | `submitElectricity` | `routes/redeem.js` |
| `/badges/sync` | `sync` | `routes/badges.js` |
| `/leaderboard/refresh` | `refreshLeaderboard` | `routes/badges.js` |
| `/feedback/submit` | `submit` | `routes/feedback.js` |
| `/footprint/estimate` | `estimate` | `routes/footprint.js` |
| `/footprint/save` | `save` | `routes/footprint.js` |
| `/footprint/delete` | `remove` | `routes/footprint.js` |
| `/footprint/methodology` | `methodologyRoute` | `routes/footprint.js` |

Admin routes (13), merged in from `routes/admin.js`:

| Route | Side | Handler |
| --- | --- | --- |
| `/admin/whoami` | read | `whoami` |
| `/admin/stats` | read | `stats` |
| `/admin/list` | read | `list` |
| `/admin/queue` | read | `queue` |
| `/admin/report` | read | `report` |
| `/admin/photo` | read | `photo` |
| `/admin/review/decide` | write | `decide` |
| `/admin/user/ban` | write | `setBan` |
| `/admin/flag/resolve` | write | `resolveFlag` |
| `/admin/feedback/reply` | write | `replyFeedback` |
| `/admin/redemption/update` | write | `updateRedemption` |
| `/admin/config/list` | write module | `configList` |
| `/admin/config/set` | write module | `configSet` |

### 18.3 Path normalisation and body parsing

```javascript
function normalisePath(raw) {
  if (!raw) return '/';
  // Strip query string and any trailing slash, then collapse repeats.
  const path = String(raw).split('?')[0].replace(/\/+$/, '') || '/';
  return path.startsWith('/') ? path : `/${path}`;
}
```

`parseBody` tolerates three shapes, because *"Appwrite may hand back a parsed
object or a raw string depending on the content type the client sent"*: it tries
`req.bodyJson`, then `req.body` if it is an object, then JSON-parses `req.bodyRaw`
or a string `req.body`. Anything unparseable becomes `{}` rather than an error.

### 18.4 Handler contract

Every handler receives one object and returns plain data:

```javascript
const data = await handler({
  databases, users, client, storage, user, body, config, log,
});
```

| Key | What it is |
| --- | --- |
| `databases`, `users`, `storage`, `client` | Privileged `node-appwrite` services built from the API key |
| `user` | The JWT-resolved Appwrite user — the only trustworthy identity |
| `body` | The parsed request body |
| `config` | The whole `app_config` collection, coerced to native types |
| `log` | Appwrite's log sink |

### 18.5 The response envelope

Three outcomes, and **two of them return HTTP 200**:

| Outcome | HTTP | Body |
| --- | --- | --- |
| Success | 200 | `{ok: true, data: {...}}` |
| Unknown route | 404 | `{ok: false, error: {code: 'not_found', message: 'Unknown route <path>'}}` |
| Business rejection (`Rejected`) | **200** | `{ok: false, error: {code, message, details}}` |
| Unexpected fault | **200** | `{ok: false, error: {code: 'server_error', message: 'Something went wrong on our side. Please try again.'}}` |

A business rejection deliberately returns 200 with `ok: false`. The client's
`Api.post` branches on the `ok` field, not the status code, which keeps a rule
violation distinguishable from a transport failure. The distinction in the catch
block is complete:

```javascript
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
```

A `Rejected` message is written for the member and shown verbatim. An unexpected
fault logs the stack server-side and tells the user nothing specific.

<!--pagebreak-->

## 19. Shared primitives — `functions/api/src/lib/context.js`

### 19.1 `COL` and `BUCKET`

`COL` names all 23 collections. `BUCKET` names only the four the function
touches: `tree_photos`, `bill_docs`, `avatars`, `feedback_media`
(`reward_images` is managed by provisioning, not at runtime).

### 19.2 `Rejected`

```javascript
export class Rejected extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.code = code;
    this.details = details;
  }
}
```

The convention: *"Anything that is not a `Rejected` is treated as an internal
fault and logged without leaking details."*

### 19.3 `loadConfig(databases)`

Pages through `app_config` (up to 5 pages of 100, using `Query.cursorAfter`) and
coerces each row by its declared `valueType`:

| `valueType` | Coercion |
| --- | --- |
| `int` | `parseInt(value, 10)` |
| `float` | `parseFloat(value)` |
| `bool` | `value === 'true' \|\| value === '1'` |
| `json` | `JSON.parse`, or `null` on failure |
| `string` | as-is |

This runs **once per request**, before the handler, so every rule in a single
request sees a consistent configuration snapshot.

### 19.4 Coercion helpers

| Helper | Behaviour |
| --- | --- |
| `num(value, fallback = 0)` | Parses to a finite number or returns the fallback |
| `str(value, max = 0)` | `String(...)`, trimmed, optionally truncated to `max` |
| `clamp(value, min, max)` | `Math.min(max, Math.max(min, value))` |
| `nowIso()` | `new Date().toISOString()` — the server clock, which is authoritative |
| `monthKey(date = new Date())` | `YYYY-MM` in **UTC** |

Every field read from a request body goes through `num` or `str` with an explicit
length cap. This is both validation and a schema-safety measure: a string longer
than an attribute's declared size fails the entire document write.

### 19.5 `distanceM` — haversine

```javascript
/** Great-circle metres. Used for the 30 m proof-of-presence check. */
export function distanceM(lat1, lng1, lat2, lng2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
```

### 19.6 `geohash` and `hamming`

`geohash(lat, lng, precision = 9)` is the same interleaved base-32 algorithm as
the client's `Geo.encode`, over the alphabet
`0123456789bcdefghjkmnpqrstuvwxyz`. Trees are stored at precision 9 and queried
by a precision-7 prefix.

`hamming(a, b)` counts differing bits between two hex pHash strings, returning 64
when either is missing or the lengths differ.

<!--pagebreak-->

## 20. The credit ledger — `functions/api/src/lib/ledger.js`

### 20.1 The exactly-once design

This is the most consequential piece of engineering in the system, and its
constraint is a platform limitation:

```javascript
/**
 * Credit ledger.
 *
 * This Appwrite server exposes neither multi-document transactions nor atomic
 * field increments, so exactly-once behaviour is built on the unique index over
 * `credit_ledger.idempotencyKey`:
 *
 *   1. Insert the ledger row first. A duplicate key is rejected with 409 by the
 *      database, which is the authoritative "this was already paid" signal.
 *   2. Only then refresh the cached totals on the profile.
 *
 * The ledger is the source of truth; `profiles.creditsAvailable` is a cache for
 * cheap reads. If step 2 fails midway the cache lags, and [recomputeBalance]
 * rebuilds it from the ledger. Never the other way round.
 */
```

The unique index `idx_idem` on `credit_ledger.idempotencyKey` **is** the mutex.
There is no lock, no transaction, and no compare-and-swap — the database's own
uniqueness constraint provides mutual exclusion.

```mermaid
flowchart TD
  A["award(delta, idempotencyKey)"] --> B["read profile"]
  B --> C{"isBanned?"}
  C -->|yes| CR["Rejected: account_suspended"]
  C -->|no| D{"delta < 0 and<br/>would overdraw?"}
  D -->|yes| DR["Rejected: insufficient_credits"]
  D -->|no| E["INSERT credit_ledger row<br/>(unique idempotencyKey)"]
  E -->|"409 conflict"| F["return applied:false<br/>duplicate:true<br/>balance = live"]
  E -->|"inserted"| G["commit point:<br/>the credit is now real"]
  G --> H["patch profile cache:<br/>balance, lifetime, XP, level, stats"]
  H -->|"succeeds"| I["return applied:true"]
  H -->|"fails"| J["log error, return applied:true<br/>cache lags; recomputeBalance repairs"]
```

### 20.2 `award(...)` in full

Parameters: `userId`, `delta`, `source`, `refId`, `idempotencyKey`, `note`,
`stats`, `config`.

Guards, in order:

1. Missing `idempotencyKey` → `Rejected('missing_idempotency_key')`.
2. Non-integer `delta` → `Rejected('invalid_delta')`.
3. `profile.isBanned` → `Rejected('account_suspended', 'This account is suspended.')`.
4. A negative delta that would take the balance below zero →
   `Rejected('insufficient_credits')` with `{available, required}` in `details`.

Then the ledger insert, with `Permission.read(Role.user(userId))` so the member
can see their own history. A 409 returns early:

```javascript
} catch (e) {
  if (e.code === 409) {
    // Already paid out. Report the live balance rather than replaying.
    return { applied: false, balance: available, duplicate: true };
  }
  throw e;
}
```

Then the cache refresh. For a positive delta it increments `creditsLifetime`,
adds XP at `XP_PER_CREDIT = 1`, and recomputes `level`. For a negative delta it
increments `creditsSpent`. Arbitrary counters arrive via `stats` and are floored
at zero. A failure here is logged but **not** propagated:

```javascript
} catch (e) {
  // The ledger row is committed, so the credit is real. Leave the cache stale
  // rather than failing the user's action; recomputeBalance repairs it.
  console.error('profile cache update failed', userId, e.message);
}
```

Return shape: `{applied, balance, entryId?}` — where `applied: false` means this
exact key had already been processed.

### 20.3 `refund(...)` — deliberately not `award`

```javascript
/**
 * Hands back credits that were spent, exactly once per `idempotencyKey`.
 *
 * Deliberately not [award]: that treats a positive delta as newly earned, which
 * would raise lifetime credits and XP and can push the user up a level for
 * money they already had. A refund only restores `creditsAvailable` and winds
 * back `creditsSpent`. It also works on a banned account, because returning a
 * user's own credits is not something a ban should withhold.
 */
```

Three differences from `award`: source is always `reversal`; it adjusts
`creditsAvailable` and `creditsSpent` only, never lifetime or XP; and it has no
ban check.

### 20.4 `tally(rows)` — the accounting rules

Pure, and therefore unit-testable. The treatment of reversals is the subtle part:

```javascript
/**
 * Pure so it can be tested. A `reversal` is not new income or new spending: a
 * positive one hands back credits that were spent (it shrinks `spent`), and a
 * negative one claws back credits that were earned (it shrinks `lifetime`).
 * Counting a refund as lifetime income would let a failed redemption inflate
 * XP-style totals, and the next balance repair would bake that in.
 */
```

| Row | `available` | `lifetime` | `spent` |
| --- | --- | --- | --- |
| Positive, any source but `reversal` | `+delta` | `+delta` | — |
| Negative, any source but `reversal` | `+delta` | — | `+abs(delta)` |
| Positive `reversal` | `+delta` | — | `−delta`, floored at 0 |
| Negative `reversal` | `+delta` | `+delta`, floored at 0 | — |

### 20.5 `recomputeBalance(databases, userId)`

Pages the member's entire ledger — up to 100 pages of 100 rows, ordered by `$id`
with `Query.cursorAfter` — and folds it through `tally`. Used to repair cache
drift and, critically, as the authoritative guard before a redemption.

### 20.6 XP and levels

```javascript
const XP_PER_CREDIT = 1;
const DEFAULT_CURVE = [0, 100, 250, 500, 900, 1500, 2400, 3600, 5200, 7200, 9800];

export function levelFor(xp, curve = DEFAULT_CURVE) {
  let level = 1;
  for (let i = 1; i < curve.length; i++) {
    if (xp >= curve[i]) level = i + 1;
    else break;
  }
  return level;
}
```

The curve is read from config (`xp.level_curve`) when it is a valid array, with
`DEFAULT_CURVE` as the fallback. The same array appears as `kLevelCurve` in
`lib/data/models/profile.dart`.

| Level | XP required | Level | XP required |
| --- | --- | --- | --- |
| 1 | 0 | 7 | 2400 |
| 2 | 100 | 8 | 3600 |
| 3 | 250 | 9 | 5200 |
| 4 | 500 | 10 | 7200 |
| 5 | 900 | 11 | 9800 |
| 6 | 1500 | | |

### 20.7 `bumpStats`, `flag`, `notify`

**`bumpStats(databases, userId, stats)`** adjusts profile counters without moving
credits, flooring each at zero. Used when a tree is submitted for review — the
plant counter rises but no credits are paid.

**`flag(...)`** records a `fraud_flags` row and optionally adjusts
`trustScore`, clamped to 0–100. Wrapped so it can never break the request:
*"Never let telemetry break the user's request."*

**`notify(...)`** writes a `notifications` row with
`Permission.read` **and** `Permission.update` for the owner — update so the
member can mark it read. Also fully swallowed on error.

### 20.8 `checkAndStorePhash(...)`

```javascript
/**
 * Records a perceptual hash and reports the closest prior match.
 *
 * Candidates are shortlisted by hash prefix so this stays a bounded query
 * instead of a full-table scan.
 */
```

1. Return `{duplicate: false, nearest: 64}` immediately if no hash was supplied.
2. Take the 4-character prefix and query up to 100 `photo_hashes` rows with that
   prefix.
3. Skip any row whose `refType` **and** `refId` both match the current
   submission — this is what lets a retry of the *same* submission through while
   keeping every other photo in the comparison.
4. Compute the Hamming distance to each candidate, tracking the nearest, its
   owner and its ref.
5. Store the new hash row.
6. Return `{duplicate: nearest <= threshold, nearest, matchOwner, matchRef, sameUser}`.

Both the lookup and the store are individually wrapped so a telemetry failure
cannot fail the submission. `sameUser` matters because it drives severity: a
member reusing their own photo is treated less harshly than one reusing someone
else's.

<!--pagebreak-->

## 21. The anti-fraud gate — `screenSubmission`

Both planting and monthly verification pass through one shared function in
`routes/tree.js`. Its contract:

```javascript
/**
 * Shared gate for both planting and monthly verification.
 *
 * Every one of these checks runs server-side. The client performs the same
 * checks first purely so it can show a helpful message before uploading.
 */
```

### 21.1 Order of checks, and why that order

```mermaid
flowchart TD
  START["screenSubmission"] --> L{"lat/lng finite<br/>and not 0,0?"}
  L -->|no| LR["REJECT no_location"]
  L -->|yes| M{"mocked === true?"}
  M -->|yes| MR["flag mock_location critical<br/>trust −25<br/>REJECT mock_location"]
  M -->|no| A{"accuracyM > 20?"}
  A -->|yes| AR["REJECT poor_gps_accuracy"]
  A -->|no| P["checkAndStorePhash"]
  P --> PD{"Hamming ≤ 8?"}
  PD -->|yes| PR["flag duplicate_photo<br/>own: high, trust −15<br/>other: critical, trust −30<br/>REJECT duplicate_photo"]
  PD -->|no| AI["inspectPhoto: download + OpenRouter"]
  AI --> DEC["decide / onUnavailable"]
  DEC --> LOG["recordInspection (unless skipped)"]
  LOG --> AJ{"action?"}
  AJ -->|reject| AJR["flag not_a_plant or manual_report<br/>severity high, trust −20<br/>REJECT ai_not_a_plant / ai_screen_photo"]
  AJ -->|review| RV["push reasons → needsReview"]
  AJ -->|approve| ML{"0 < clientConfidence < 0.55?"}
  RV --> ML
  ML -->|yes| MLF["flag not_a_plant medium<br/>add reason if no AI verdict"]
  ML -->|no| OK["return reasons, phashNearest,<br/>aiVerdict, aiConfidence, aiModel"]
  MLF --> OK
```

The ordering is economic as well as logical. The pHash check runs **before** the
model because *"it is a local database lookup — no point paying for an inference
on a photo that is already disqualified."*

### 21.2 Each check in detail

**Location sanity.** A non-finite coordinate, or exactly (0, 0), is refused:

```javascript
if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) {
  throw new Rejected('no_location', 'We could not read your location. Try again outdoors.');
}
```

**Mock location — disqualifying on its own.**

```javascript
// A mocked fix is disqualifying on its own: it means a spoofing app is
// active, so no other signal from this device can be trusted.
if (mocked) {
  await flag(databases, {
    userId: user.$id, kind: 'mock_location', severity: 'critical',
    detail: 'Mock location provider active',
    refType, refId, trustScoreDelta: -25,
  });
  throw new Rejected(
    'mock_location',
    'Your device is reporting a fake location. Turn off any GPS spoofing app and try again.',
  );
}
```

**GPS accuracy.** Threshold from `tree.max_gps_accuracy_m` (default 20 m). The
message tells the member both the requirement and their current reading:

```javascript
throw new Rejected('poor_gps_accuracy', `Waiting for a better GPS signal (need ${maxAccuracy} m or better, currently ${Math.round(accuracyM)} m). Step into the open.`);
```

**Duplicate photo.** Threshold from `fraud.phash_hamming_threshold` (default 8).
Severity and trust penalty depend on whether the match belongs to the same user:

| Match owner | Severity | Trust delta |
| --- | --- | --- |
| Same user | `high` | −15 |
| Different user | `critical` | −30 |

**The `refId` scoping trick.** This is what makes a retry possible without
disabling duplicate detection. For planting:

```javascript
// Every upload gets a distinct fileId, which keeps all earlier plant photos
// inside the duplicate comparison while still letting a retry of this exact
// upload through. A constant here would disable duplicate detection.
refId: photoFileId,
```

For verification it is scoped to the month instead:

```javascript
// Scoped to the month, so last month's photo of this same tree is still
// compared against (reuse is the cheat this check exists to catch) while a
// retry inside the current month is exempt.
refId: `${treeId}:${key}`,
```

**The AI verdict — the authority.**

```javascript
// Ask the server-side model what is actually in the photo. This is the
// authority: the client's own plantConfidence arrives from code the user
// controls, so it cannot be the thing that decides whether credits are paid.
```

The verdict maps to an action by `meta.status`:

| `meta.status` | Action source |
| --- | --- |
| `ok` | `decide(verdict, config)` |
| `skipped` (turned off in config) | `{action: 'approve', reasons: [], confidence: 0}` |
| `unavailable` | `onUnavailable(config)` |

Inspections are logged **before** any rejection is thrown, so refused photos are
recorded too. A skipped check made no call and is not logged.

**ML Kit confidence — demoted to a hint.** The on-device figure is now only a
review signal:

```javascript
// ML Kit label check: is there a plant in frame at all? Only a review signal
// now — the server's own verdict above is what carries weight.
if (plantConfidence > 0 && plantConfidence < minConfidence) {
  await flag(databases, { ..., kind: 'not_a_plant', severity: 'medium',
    detail: `client confidence ${plantConfidence.toFixed(2)}` });
  if (!verdict) reasons.push('We could not clearly see a plant in that photo.');
}
```

Note `plantConfidence > 0`: a zero means the client check did not run at all,
which is not evidence of anything. And the user-facing reason is added only when
there was no server verdict — otherwise the server's own judgement speaks.

### 21.3 Return value

```javascript
return {
  reasons,            // non-empty → needsReview
  phashNearest,       // stored on the verification row
  aiVerdict,          // summarise(verdict), ≤ 1024 chars
  aiConfidence,
  aiModel,            // only when status === 'ok'
};
```

A non-empty `reasons` array never means rejection — it means *hold for review*.
Rejection is always a thrown `Rejected`.

<!--pagebreak-->

## 22. Server-side vision — `functions/api/src/lib/vision.js`

### 22.1 Why it exists

```javascript
/**
 * Why this exists: the client already runs ML Kit and sends `plantConfidence`,
 * but that number is produced by the app and can be anything a patched APK
 * wants it to be. It is a UX hint, not evidence. This module asks a vision
 * model on the server what is actually in the photo, and that answer is the one
 * credits are decided on.
 */
```

| Property | Value |
| --- | --- |
| Provider | OpenRouter (`PROVIDER = 'openrouter'`) |
| Endpoint | `https://openrouter.ai/api/v1/chat/completions` |
| Default model | `nvidia/nemotron-3.5-super-vl:free` |
| Credential | `OPENROUTER_API_KEY`, a function variable |
| Timeout | `vision.timeout_ms`, default 12000 ms, **per attempt** |
| Attempts | 2 (one retry), with `vision.retry_delay_ms` default 1200 ms |
| Temperature | 0 |
| `max_tokens` | 1200 |
| `response_format` | `{type: 'json_object'}` |

Swapping models is a config change, not a code change, because the API is
OpenAI-compatible.

### 22.2 The prompt

`buildPrompt(declaredSpecies, isVerify)` asks for seven fields and frames the
stakes:

> You are verifying a photo submitted to a tree-planting rewards programme.
> Real credits are paid out on your answer, so be strict but fair.

It branches on the submission type — a new plant should show *"freshly disturbed
soil"*, a check-in should show *"an established plant"* — and it draws an explicit
line between error and fraud:

> A plant that is simply different from the declared species is an honest
> mistake, not fraud. A photo of a screen is fraud.

Requested fields: `isPlant`, `isRealPhoto`, `isFreshlyPlanted`, `species`,
`speciesMatches`, `confidence`, `concerns`.

The definition of `confidence` carries a subtle and important correction:

```javascript
// Confidence is in the assessment, not in the photo being genuine. Asking
// for genuineness instead inverts the scale: a blatant fake comes back as
// 0, which reads as "no idea" and would hold it for review rather than
// rejecting it. The booleans above carry the verdict; this says how much
// to trust them.
```

### 22.3 Parsing — tolerant by design

`unfence(text)` strips a markdown code fence, because *"Models like to wrap JSON
in a markdown fence even when told not to."*

`parseVerdict(raw)` returns `null` on unparseable input and otherwise coerces
every field. Booleans that are not booleans become `null` (meaning "unknown",
distinct from `false`), confidence is clamped to 0–1, `species` is truncated to
64 characters, and `concerns` is filtered to at most 6 strings. The rationale:

```javascript
/**
 * Tolerant on purpose: a missing or malformed field degrades to "unknown"
 * rather than throwing. A parse failure here would otherwise reject a
 * legitimate submission for a reason that has nothing to do with the photo.
 */
```

### 22.4 `decide(verdict, config)` — the decision table

```javascript
/**
 * `reject` is reserved for the cases the model is confident are not genuine
 * photographs. Everything else that looks off becomes `review`: the submission
 * still counts, credits are simply withheld until a person looks. Treating
 * uncertainty as rejection is how honest users get punished for a bad angle.
 */
```

Let `min = vision.ai_confidence_min` (default 0.6) and
`hardReject = vision.ai_hard_reject !== false` (default true).

| Condition | Action | Reason code |
| --- | --- | --- |
| No verdict at all | `approve` | — |
| `isRealPhoto === false` and `confidence ≥ min` and `hardReject` | **reject** | `ai_screen_photo` |
| `isPlant === false` and `confidence ≥ min` and `hardReject` | **reject** | `ai_not_a_plant` |
| `isPlant === false` otherwise | review | `ai_not_a_plant` |
| `speciesMatches === false` | review (never reject) | `ai_species_mismatch` |
| `isRealPhoto === false` otherwise | review | `ai_screen_photo` |
| `confidence < min` | review | `ai_low_confidence` |
| No reasons accumulated | approve | — |

Species mismatch is explicitly never a rejection: *"picking the wrong species
from the list is a mistake anyone makes, and the tree is still real."*

### 22.5 `onUnavailable(config)` — the outage policy

```javascript
/**
 * `approve` (the default) keeps honest users moving: the submission rides on
 * the GPS, pHash and ML Kit checks. The cost is that a cheater who lands in an
 * outage window is not checked. `review` closes that gap by holding everything,
 * at the price of every outage filling the admin queue. It is a config switch
 * because the right answer depends on how reliable the provider turns out to
 * be.
 */
```

| `vision.on_unavailable` | Action | Reasons |
| --- | --- | --- |
| `approve` (default) | approve | `[]` |
| `review` | review | `['ai_unavailable']` |

### 22.6 `inspectPhoto(...)` — the network call

**Never throws.** It returns `{verdict, meta}` where `meta.status` is one of
`ok`, `skipped`, `unavailable`.

Flow:

1. If `vision.ai_enabled === false` → `status: 'skipped'`, no call made.
2. If `OPENROUTER_API_KEY` is unset → `status: 'unavailable'`, error recorded.
3. Download the photo with the privileged `storage` client (the buckets are
   private, so this requires the admin client), base64-encode it, and sniff the
   MIME type from the magic bytes — PNG if it starts `0x89 0x50`, otherwise JPEG,
   since *"everything the app uploads is re-encoded as JPEG."*
4. Build the request. Reasoning is explicitly disabled, for a measured reason:

```javascript
// Reasoning models spend the whole token budget thinking and return an
// empty answer (nemotron-3.5-super-vl: 2000 reasoning tokens, no
// content, 20 s). A photo check gains nothing from it.
reasoning: { enabled: false },
```

5. Attempt up to twice. The timeout is per attempt via `AbortController`, *"so a
   slow first try cannot starve the second."*

**Retry classification** is careful about one specific case:

```javascript
/** A 429 that is the daily free-tier cap will not clear in a second. */
function isDailyCap(status, bodyText) {
  return status === 429 && /per-day|daily|free-models-per-day/i.test(bodyText);
}
```

Transient statuses are 429, 500, 502, 503 and 504 — *except* a 429 that is the
daily cap, which is reported as `'daily free-model cap reached'` and not retried.
Empty or unparseable content is also retried once.

### 22.7 `summarise(verdict)`

Produces the compact note stored on the row for a human reviewer, truncated to
1024 characters, for example:

```text
conf=0.92 plant=true real=true species=Neem match=true concerns=sapling partly out of frame
```

### 22.8 `ai_inspections` — provider accountability

`lib/inspections.js` writes one row per model call, *including* the ones that
failed. The schema comment states the purpose:

> One row per call to the vision model, including ones that failed. This is the
> record that says which model judged which photo, how long it took and how
> often it was unavailable, so a provider can be judged on evidence.

`buildInspection` is pure and clamps every value to its attribute limit, *"because
a single oversize string would fail the write."* `recordInspection` never throws:
*"A failure here must not cost a user the submission they are in the middle of."*

<!--pagebreak-->

## 23. Tree planting — `plant()`

### 23.1 Inputs

| Body field | Coercion | Default |
| --- | --- | --- |
| `lat`, `lng` | `num(..., NaN)` | — |
| `accuracyM` | `num(..., 999)` | 999 (fails the check if absent) |
| `mocked` | `=== true` | false |
| `photoFileId` | `str(..., 64)` | required |
| `phash` | `str(..., 32)` | — |
| `speciesCode` | `str(..., 48)` | `'other'` |
| `plantConfidence` | `clamp(num(..., 0), 0, 1)` | 0 |
| `nickname` | `str(..., 64)` | — |
| `addressLabel` | `str(..., 256)` | — |
| `heightCm` | `Math.max(0, Math.round(num(..., 0)))` | 0 |
| GPS detail | via `gpsDetail(body)` | see below |

Note `accuracyM` defaults to **999**, which deliberately fails the accuracy
check. An omitted field cannot pass by accident.

### 23.2 `gpsDetail(body)` — clamp, do not reject

```javascript
/**
 * The rest of the GPS reading, made safe to write.
 *
 * Values are clamped into the ranges the schema declares rather than validated
 * and rejected. A device that reports a nonsense altitude or a negative speed
 * (geolocator uses -1 for "unknown" on some platforms) should not cost a user a
 * legitimately planted tree — but a float outside an attribute's min/max fails
 * the whole document write, so it cannot be passed through untouched either.
 */
```

| Field | Clamp |
| --- | --- |
| `altitudeM` | −1000 to 10000 |
| `altitudeAccuracyM` | 0 to 10000 |
| `headingDeg` | 0 to 360 |
| `speedMps` | 0 to 1000 |

`fixCapturedAt` is handled differently. It is the **device's** clock, so it is a
claim rather than a fact, and it is stored exactly as given:

```javascript
// The device's own clock, so a claim rather than a fact. Deliberately stored
// as given and never reconciled against server time: the two disagreeing is
// itself worth having, and overwriting it with `now` would erase the only
// evidence of a tampered clock. Dropped entirely if it is not a real date,
// because an unwritable value would fail the plant.
```

It is accepted only if it parses to a time between 2000-01-01 and 2100-01-01;
otherwise the field is omitted entirely.

### 23.3 The full sequence

1. Require `photoFileId`, else `Rejected('missing_photo')`.
2. Load the profile; `isBanned` → `Rejected('account_suspended')`.
3. Run `screenSubmission` with `refType: 'tree_plant'`, `refId: photoFileId`,
   `isVerify: false`, `declaredSpecies: speciesCode`.
4. **Spacing check.** Compute the precision-7 geohash cell (*"roughly a 150 m
   cell"*), list up to 100 trees whose geohash starts with it, and measure the
   true haversine distance to each. Anything closer than `tree.min_spacing_m`
   (default 3 m) is refused, with a different message depending on ownership:

```javascript
for (const other of nearby.documents) {
  const d = distanceM(lat, lng, other.lat, other.lng);
  if (d < minSpacing) {
    const mine = other.ownerId === user.$id;
    throw new Rejected(
      'too_close',
      mine
        ? `You already registered "${other.nickname || other.speciesName}" ${Math.round(d)} m away. Trees must be at least ${minSpacing} m apart.`
        : `Another member already registered a tree ${Math.round(d)} m from here.`,
      { distanceM: Math.round(d) },
    );
  }
}
```

The message for someone else's tree deliberately does not name it or its owner.

5. Load the species row (`null` tolerated).
6. **Schedule the first check-in** one calendar month out, with a window of
   `tree.verify_window_days` (default 7) days:

```javascript
// The first check-in opens next month, so credits vest over time rather than
// paying out up front.
const nextVerifyAfter = new Date(now);
nextVerifyAfter.setUTCMonth(nextVerifyAfter.getUTCMonth() + 1);
const windowDays = num(config['tree.verify_window_days'], 7);
const verifyWindowEnd = new Date(nextVerifyAfter);
verifyWindowEnd.setUTCDate(verifyWindowEnd.getUTCDate() + windowDays);
```

7. **Decide review status.** Either screening produced reasons, or the member's
   trust score is below `fraud.trust_score_block_below` (default 40):

```javascript
const needsReview =
  screen.reasons.length > 0 ||
  (profile.trustScore ?? 100) < num(config['fraud.trust_score_block_below'], 40);
```

8. Create the `trees` document. Status is `pending_review` or `alive`; geohash is
   stored at precision **9**; a `markerCode` is generated; the AI verdict,
   confidence and model are recorded. Permission: read for the owner only.
9. **Award or defer.** If not under review and `tree.plant_credits > 0`, award 5
   credits with key `tree_plant:<treeId>` and stats `{treesPlanted: 1,
   treesAlive: 1}`. Otherwise only `bumpStats({treesPlanted: 1})` — the tree is
   counted but unpaid.
10. Notify, with different wording per outcome.
11. Return `{tree, creditsAwarded, balance, needsReview, reasons}`.

### 23.4 `markerCode()`

```javascript
const MARKER_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function markerCode() {
  let out = 'DT-';
  for (let i = 0; i < 8; i++) {
    out += MARKER_ALPHABET[Math.floor(Math.random() * MARKER_ALPHABET.length)];
  }
  return out;
}
```

A 32-character alphabet omitting `I`, `O`, `0` and `1` — the characters people
misread — giving codes like `DT-K7PQM3XY`. The `idx_marker` unique index enforces
uniqueness.

<!--pagebreak-->

## 24. Monthly verification — `verify()`

### 24.1 Pre-flight checks, in order

1. Require `treeId` (`missing_tree`) and `photoFileId` (`missing_photo`).
2. Load the tree; 404 → `Rejected('tree_not_found', 'That tree no longer exists.')`.
3. **Ownership** against the JWT user, with a fraud flag and −20 trust on a
   mismatch (§6.3).
4. Status gates:
   - `dead` or `rejected` → `Rejected('tree_closed', 'This tree is no longer being tracked.')`
   - `pending_review` → `Rejected('tree_in_review', 'This tree is still being reviewed.')`
5. **Month already used.** The unique index on `(treeId, monthKey)` is the real
   guard; this read exists for a better message. Critically, it only counts
   submissions that actually landed:

```javascript
// The unique index on (treeId, monthKey) is the real guard; this read just
// produces a friendlier message.
//
// Only a submission that actually counted blocks a retry. A hard rejection
// must never consume the month, or one bad GPS fix would cost the user a
// check-in and push the tree toward being marked dead.
const already = await databases.listDocuments(DB, COL.treeVerifications, [
  Query.equal('treeId', treeId),
  Query.equal('monthKey', key),
  Query.equal('status', ['approved', 'manual_review']),
  Query.limit(1),
]);
```

6. **Window not open.** If `nextVerifyAfter` is in the future →
   `Rejected('window_not_open', 'Check-in opens <date>.')` with `opensAt` in
   `details`.
7. `screenSubmission` with `refType: 'tree_verify'`, `refId: '<treeId>:<monthKey>'`,
   `isVerify: true`, `declaredSpecies` taken from the stored tree.

### 24.2 Proof of presence

```javascript
// Proof of presence: the user must physically be at the tree.
const radius = num(config['tree.verify_radius_m'], 30);
const distance = distanceM(lat, lng, tree.lat, tree.lng);

if (distance > radius) {
  await flag(databases, { ..., kind: 'out_of_radius', severity: 'medium',
    detail: `${Math.round(distance)} m from tree` });

  // Deliberately no tree_verifications row: the unique index on
  // (treeId, monthKey) would then reject the user's corrected retry. The
  // fraud_flags entry above is the durable record of this attempt.
  throw new Rejected(
    'out_of_radius',
    `You are ${Math.round(distance)} m away. Stand within ${radius} m of the tree to check in.`,
    { distanceM: Math.round(distance), radiusM: radius },
  );
}
```

The decision not to write a verification row here is deliberate and important:
writing one would consume the month and block the member's corrected retry.

### 24.3 Credit rate resolution

The species row takes precedence over the global default:

```javascript
const perVerification = num(
  species?.creditsPerVerification,
  num(config['tree.credits_per_verification'], 10),
);
```

So a Banyan pays 14 per check-in while the global default is 10. See §33 for the
full species table.

### 24.4 Recording and scheduling

`status` is `manual_review` or `approved`; `creditsAwarded` is 0 or
`perVerification`. The document stores the location, the distance, the serialised
ML Kit labels (truncated to 1024 chars), the height, the pHash and its nearest
distance, and the AI fields. A 409 on insert means a concurrent double-submit
lost the race and becomes `Rejected('already_verified')`.

The schedule then advances a month from **now**, with a fresh window.
`verificationCount` increments only when the check-in was approved.

```javascript
await databases.updateDocument(DB, COL.trees, treeId, {
  status: needsReview ? tree.status : 'alive',
  verificationCount,
  consecutiveMisses: 0,
  heightCm: heightCm > 0 ? heightCm : tree.heightCm ?? 0,
  creditsVested: (tree.creditsVested ?? 0) + creditsAwarded,
  lastVerifiedAt: nowIso(),
  nextVerifyAfter: nextOpen.toISOString(),
  verifyWindowEnd: nextClose.toISOString(),
});
```

A height of 0 means "not entered" and leaves the previous value intact. An
approved check-in resets `consecutiveMisses` and promotes the tree to `alive`.

### 24.5 Payment, CO₂ and streaks

Only when `needsReview` is false:

```javascript
const co2 = Math.round(num(species?.co2PerYearGrams, 18000) / 12);

const result = await award(databases, {
  userId: user.$id,
  delta: perVerification,
  source: 'tree_verify',
  refId: record.$id,
  // Month key makes this exactly-once per tree per month.
  idempotencyKey: `tree_verify:${treeId}:${key}`,
  note: `Check-in for ${tree.nickname || tree.speciesName}`,
  stats: { co2OffsetGrams: co2 },
  config,
});
```

CO₂ credited is one twelfth of the species' **mature-tree** annual figure, at the
full mature rate regardless of the sapling's actual age. This is an acknowledged
simplification; §33 and the admin report both label the resulting total an
estimate, not a measurement.

### 24.6 The streak rule

```javascript
/** Consecutive calendar months, tolerating a same-month repeat. */
export function computeStreak(lastVerifyAt, current, now = new Date()) {
  if (!lastVerifyAt) return 1;
  const last = new Date(lastVerifyAt);
  const months =
    (now.getUTCFullYear() - last.getUTCFullYear()) * 12 +
    (now.getUTCMonth() - last.getUTCMonth());
  if (months <= 0) return Math.max(1, current);
  if (months === 1) return current + 1;
  return 1;
}
```

| Months since last check-in | Result |
| --- | --- |
| No previous check-in | 1 |
| 0 (same month, or clock skew) | `max(1, current)` — holds, never drops |
| 1 | `current + 1` |
| 2 or more | 1 — reset |

Note this counts **calendar months**, not 30-day periods: a check-in on 31
January followed by one on 1 February counts as consecutive.

`longestStreak` is updated to `max(streak, longestStreak)`.

**Streak bonuses** fire at exactly 3, 6 and 12 months, paying `streak × 10`:

```javascript
// Streak bonus at 3, 6, 12 months.
if ([3, 6, 12].includes(streak)) {
  bonus = streak * 10;
  const bonusResult = await award(databases, {
    userId: user.$id, delta: bonus, source: 'streak_bonus',
    refId: record.$id,
    idempotencyKey: `streak:${user.$id}:${streak}`,
    note: `${streak} month streak`,
    config,
  });
  if (bonusResult.applied) balance = bonusResult.balance;
  else bonus = 0;
}
```

| Streak | Bonus |
| --- | --- |
| 3 months | 30 credits |
| 6 months | 60 credits |
| 12 months | 120 credits |

The key `streak:<userId>:<n>` is per user and per milestone, so each milestone
pays once in an account's lifetime — a member who breaks and rebuilds a 3-month
streak is not paid twice. And `bonus` is reset to 0 if the award did not apply,
so the response never reports a payment that did not happen.

### 24.7 Return value

```javascript
return {
  verification: record,
  creditsAwarded,
  streakBonus: bonus,
  streak,
  balance,
  needsReview,
  reasons: screen.reasons,
  distanceM: Math.round(distance),
  vestedCount: verificationCount,
  vestingMonths: tree.vestingMonths ?? 12,
};
```

### 24.8 The complete tree lifecycle

```mermaid
stateDiagram-v2
  [*] --> pending_review: plant() with screening reasons<br/>or trust < 40
  [*] --> alive: plant() clean → +5 credits

  pending_review --> alive: admin approve → +5 credits
  pending_review --> rejected: admin reject (reason required)

  alive --> alive: verify() approved<br/>+10 credits, count++, misses = 0
  alive --> at_risk: window missed
  at_risk --> alive: verify() approved
  at_risk --> missed: window missed again
  missed --> alive: verify() approved
  missed --> dead: misses > tree.grace_misses (2)

  rejected --> [*]
  dead --> [*]

  note right of alive
    isVerifiable requires:
    status living or missed,
    now >= nextVerifyAfter,
    now <= verifyWindowEnd
  end note

  note right of pending_review
    verify() refuses:
    'This tree is still being reviewed.'
  end note
```

Two notes on completeness. `verify()` accepts a tree in `missed` status — the
client's `isVerifiable` getter mirrors this by allowing `countsAsLiving` **or**
`missed`. And the `at_risk` → `missed` progression driven by
`consecutiveMisses` and `tree.grace_misses` is advanced by the scheduled
missed-window sweep described in §24A; the ladder stops at `missed`, and `dead`
is reachable only through an audited administrator decision.

<!--pagebreak-->

## 24A. Tree tracking, missed periods and recovery

The feature that turns a tree from a row written once into a record maintained
over a year. Four modules, each with a single job:

| File | Job |
| --- | --- |
| `lib/tree_schedule.js` | Pure date logic: UTC month arithmetic, windows, grace bands, and what a check-in submitted right now would be |
| `lib/missed.js` | Detecting and recording missed periods, exactly once each |
| `lib/identity.js` | Comparing a new photograph against the original planting photograph |
| `lib/health.js` | The five-word vocabulary for an observed condition |
| `routes/tasks.js` | The scheduled sweep that drives the first two |

### 24A.1 Three keys, deliberately distinct

Conflating these is how retroactive credits get paid, so they are named apart:

| Term | Meaning | Used for |
| --- | --- | --- |
| **period** | The calendar month a scheduled check-in answers for, from the date its window *opened* | Deciding what was missed; the key in `tree_missed_periods` |
| **monthKey** | The calendar month a submission actually landed in | The credit idempotency key, and the unique index on `tree_verifications` |
| **window** | `[opensAt, closesAt]`, plus a grace band to `lapsesAt` | Whether a check-in is on time |

They diverge whenever a window straddles a month end: one that opens on 28
February closes on 7 March. The period is `2026-02`; a submission on 2 March
has `monthKey` `2026-03`.

### 24A.2 The day-overflow bug this fixes

`setUTCMonth(m + 1)` does not clamp. 31 January becomes 31 February, which
JavaScript rolls to 3 March — so a tree planted on the 31st had its first
check-in scheduled in *March*, and February never existed. Once windows are
being counted as missed, that arithmetic would manufacture a missed period out
of nothing. `addMonthsUtc` clamps to 28 or 29 February instead, and a test
walks twelve single steps from 31 January asserting that each calendar month
appears exactly once.

### 24A.3 Three bands, not two

| When | Kind | Counts? | Pays? |
| --- | --- | --- | --- |
| `now < opensAt` | — | refused `window_not_open` | no |
| `opensAt ≤ now ≤ closesAt` | `on_time` | yes | yes |
| `closesAt < now ≤ lapsesAt` | `late` | yes | yes, in full |
| past `lapsesAt`, ≥ 1 period gone | `recovery` | yes | current month only |

`tree.late_grace_days` (default 7) is what separates "a few days tardy" from "a
month gone". Being late costs nothing: the member turned up and the tree is
there.

A recovery is allowed **immediately**, whatever the rolling window says. Without
that, a member returning after six months would be told to come back next month
— the window would have moved past them while they were away — and the tree
would be permanently unrecoverable in the app. That was the live defect: the
server never checked `verifyWindowEnd` at all, while the client did, so a closed
window hid the button forever and nothing ever advanced the tree.

### 24A.4 Exactly once, three ways

A missed month must be counted once: not once per sweep, not once per
overlapping execution, and not twice because a process died midway.

1. **Each missed period is its own row** in `tree_missed_periods`, with a
   document ID derived from `sha256(treeId:periodKey)`. A repeat is refused by
   the database with a 409, so the insert itself is the mutex. A unique index on
   `(treeId, periodKey)` backs the same guarantee.
2. **Counters are derived, never incremented.** `consecutiveMisses` is the count
   of unrecovered rows; `missedPeriods` is the total. Two concurrent passes
   therefore converge instead of adding twice, and a pass that crashed leaves
   the next one everything it needs.
3. **The schedule only rolls forward as far as the work that landed.** If a
   period fails to write, `nextVerifyAfter` stays pointing at it. Rolling past
   it would mean the next run computes nothing missed for those months and they
   would vanish from the record permanently.

A single mutable "last processed period" field cannot do this job: after a week
of downtime several periods need recording, and one field cannot express "three
of the five are done".

The same processing runs from two places — the nightly sweep, and `/tree/verify`
before it judges a submission — so a member's standing is correct even if the
schedule has never run. Both are idempotent, so the two can never disagree.

### 24A.5 Inactivity is not death

The ladder is `alive → at_risk → missed`, and it stops. No number of missed
check-ins writes `dead`: a member being absent is not evidence that a tree died.
`tree.grace_misses` therefore sets when a tree is **escalated and surfaced for a
decision**, not when it is written off. A test asserts that no miss count from 0
to 60 can produce `dead`.

`dead` is reachable only through `/admin/tree/close`, which requires a reason
the member can read and writes an audit row. It is reversible through the same
route with `reopen: true`, because one wrong click must not permanently end
somebody's twelve-month vesting. Reopening returns the tree to the standing its
missed-period rows imply, not to `alive` — reopening is not the same as somebody
having seen the tree.

### 24A.6 Identity: evidence, not proof

The planting photograph is the permanent reference. Every later check-in is
compared against it, and against the newest photograph that passed review.

What this does not claim: that a model can identify an individual tree. Two
photographs of one sapling eleven months apart can look nothing alike, and two
neem saplings in one housing block can look identical. So the answer is one of
four, with a confidence, and anything short of a clear match goes to a person.

| Verdict | Meaning | Ordinary check-in | Recovery |
| --- | --- | --- | --- |
| `SAME_TREE_LIKELY` | several stable features agree | approve | approve |
| `UNCERTAIN` | photos usable, comparison settles nothing | **review** | **review** |
| `INSUFFICIENT_IMAGE` | the photograph cannot support a comparison | **review** | **review** |
| `DIFFERENT_TREE_SUSPECTED` | something positively contradicts it | review (+ fraud flag) | review (+ fraud flag) |

There is deliberately **no tier between "likely" and "uncertain" that
approves.** The rule is that an uncertain identity match is never approved
automatically, and a middle tier exists only to be quietly treated as a match.
`vision.identity_uncertain_action` can relax that for routine check-ins — the
review queue is a real operational cost — but it defaults to `review`, and a
recovery ignores it entirely, because months of silence is exactly where a
substituted tree would be slipped in.

`INSUFFICIENT_IMAGE` is separated from `UNCERTAIN` because it has a remedy the
member can act on: stand back, get the trunk and the ground in frame.

`DIFFERENT_TREE_SUSPECTED` holds for review rather than rejecting, unless
`vision.identity_hard_reject` is deliberately switched on. Refusing an honest
member on a model's say-so is worse than making them wait.

A `growth` observation rides along on the same call — `grown`, `unchanged`,
`smaller` or `unclear` — kept apart from the height a member types in, because
the two disagreeing is worth seeing.

Deliberately separate from the perceptual hash. A pHash answers "is this the
same *image*", which is a duplicate-submission question. Using it as identity
evidence would reward photographing a tree from the identical spot every month
and penalise walking round it. pHash stays on fraud duty.

### 24A.7 Health: six words, two of which stop everything

`healthy`, `needs_care`, `damaged`, `leafless_dormant`, `dead_suspected`,
`uncertain`. Stored as a string rather than an Appwrite enum, because an enum
attribute cannot be widened in place and `provision.mjs` treats an existing
attribute as done — so a seventh label added later would silently never appear
on an already-provisioned project and then fail every write. That design
decision paid for itself immediately: `leafless_dormant` is the sixth.

`leafless_dormant` means bare of leaves but with the structure of a living tree
— the normal winter state of a deciduous tree and of several Indian species in
the dry season. It is kept apart from `dead_suspected` because conflating them
is the most damaging mistake available here: a leafless neem in February would
be written off as dead, ending a member's earning on a tree about to come back
into leaf. Telling dormancy from death in one photograph is genuinely
unreliable, which is why neither is acted on automatically — this one earns,
that one goes to a person.

`dead_suspected` and `uncertain` always route to a person. `needs_care`,
`damaged` and `leafless_dormant` still earn: the member turned up and was
honest, and making them queue for that teaches them to stop being honest.

Two readers, deliberately different: `normaliseHealth` is forgiving because it
reads a language model's answer, where refusing an off-script word would cost an
honest member their check-in. `exactHealth` is strict because it reads an
administrator's choice from a fixed list, where an unrecognised value means a
broken client and coercing it to `uncertain` would overwrite a sound reading.

### 24A.8 What a recovery does and does not do

After four missed months, a recovery in May:

- records **one** observation, against May;
- pays **one** check-in credit, keyed `tree_verify:<treeId>:2026-05`;
- stamps the four missed-period rows as recovered, and **keeps** them;
- resets `consecutiveMisses` to 0 while `missedPeriods` stays at 4;
- advances `verificationCount` by 1, not by 5.

It creates no check-in rows for February, March or April. There is no
observation for those months and never will be, so there is nothing to record
and nothing to pay. The streak resets to 1, because `computeStreak` sees a gap
of more than one month.

A held recovery pays nothing, counts nothing, and does **not** promote the tree:
an unreviewed photograph must not clear a tree's standing on its own. The
missed-period rows stay open until an administrator approves it, which closes
them under the same ledger key and so cannot pay twice.

### 24A.9 The scheduled sweep

`routes/tasks.js`, on the `api` function's own CRON schedule at 03:15 UTC daily.
It moves no credits at all — a missed period is the absence of an event — which
also means a bug in it can never cost anyone credits they earned.

Three doors, no public one:

1. Appwrite's scheduler, recognised by `x-appwrite-trigger: schedule`. A caller
   cannot forge that: Appwrite refuses any client-supplied `x-appwrite*` header
   before the function runs, which is the same property `requireUser` relies on.
2. `x-dhara-task-key`, matched in constant time against the `TASK_SECRET`
   function variable. Fails closed when the variable is unset, so a deployment
   that forgot it is locked rather than open.
3. `/admin/trees/sweep`, behind the ordinary admin gate and audited.

It is bounded (500 trees per pass by default) and returns a cursor to resume
from, because a run killed by the wall-clock limit is worse than one that stops
cleanly. One tree's failure is caught and reported rather than abandoning the
rest of the population.

Appwrite invokes a scheduled execution with no meaningful path, so the function
has exactly one scheduled entry point and anything nightly is composed there
(`maintenance` in `main.js`): the sweep, then the recheck of §24A.11. The sweep
goes first because it is the half that cannot be deferred — a window that closed
has to be recorded before the next one opens — and because it moves no credits,
so nothing after it can cost it anything. The recheck is wrapped rather than
awaited plainly: it talks to an outside model, which is the likeliest thing in
the run to fail, and a failure there must not discard the sweep's report.

### 24A.10 Reminders that do not nag

The sweep sees every tree every night, so the schedule is expressed as "which
single reminder is due for this tree today". Each carries a dedupe key naming
the tree, the period and the stage, and `notifyOnce` turns that key into a
document ID — so a repeat is refused by the database.

Exactly-once through the document ID rather than a unique index on a new
attribute: it needs no schema change, works the instant the code ships rather
than after an index finishes building, and cannot be defeated by two executions
racing.

| Stage | When |
| --- | --- |
| `opening` | the window has just opened |
| `closing` | three days or fewer left |
| `due` | closed, but the grace has not expired |
| `overdue` | one message per missed period |
| `final` | the escalation threshold is reached |

The overdue reminders space out by design: daily for a tree that has just lapsed
is a reason to turn notifications off, and someone four months absent is not
moved by the hundred and twentieth message.

In-app only. There is no push delivery configured in this project — no Firebase
dependency, no `google-services.json`, and nothing writes `profiles.fcmToken` —
so nothing here claims to reach a locked phone.

### 24A.11 Re-asking the model about an outage hold

`routes/recheck.js`, on the same nightly schedule, after the sweep.

With `vision.on_unavailable` set to `review`, a provider outage rejects nobody —
it puts every check-in made during the outage into the review queue. Those
submissions are not suspicious. Nothing was found wrong with them; nothing was
*looked at*. Before this, the only way out was an administrator opening each one
by hand.

The asymmetry that makes it worth automating: **a missed month can never be paid
retrospectively.** If an outage holds a check-in and nobody clears it before the
member's next window opens, the member did everything right and lost a month's
credit to our downtime. Re-asking the model costs one inference.

This is the only path in Dhara that pays a member without a person agreeing to
it, so the scope is deliberately narrow.

**Eligibility — every one of these, or the row is left alone:**

| Condition | Why |
| --- | --- |
| `status` is `manual_review` | nothing else is a held check-in |
| every hold reason is `ai_unavailable` or `identity_unavailable` | those two, and only those two, mean "the model was asked and did not answer" |
| at least one reason is recorded | an *empty* reason string means the trust gate held it, which is a person's call |
| the account is not below `fraud.trust_score_block_below` | re-tested now, because the reason string cannot record that trust contributed |
| `verifiedAt` is within `vision.recheck_max_age_hours` (72) | an outage lasts hours; a week-old hold was not caused by one |
| the tree is `alive`, `at_risk` or `missed` | a closed tree is not something a retry should advance |
| `vision.recheck_enabled` is on | an operator can stop machine approvals without a redeploy |

An unrecognised reason token is **not** eligible. If a future reason is added and
nobody updates `RETRYABLE`, the row waits for a person — which costs a click,
where the permissive direction would pay for something nobody checked. The same
reasoning covers a holding reason with no branch to re-examine it: `reconsider`
compares what it examined against what held the row and declines if they differ.

**What it re-runs.** Only the check that was unavailable. A row held for
`identity_unavailable` alone has already been screened, and screening it again
would spend an inference to re-derive an answer already on the row. A row held
for both re-runs both and needs both to pass.

**What an answer does:**

- *Nothing outstanding* → approved through `approveVerification`, the same
  function the administrator's button calls, with the same
  `tree_verify:<treeId>:<monthKey>` key. One tree still earns at most once per
  calendar month however its check-in was cleared.
- *A finding* → the row stays in `manual_review`, with the outage notice
  replaced by the reason it actually has. Strictly more for a reviewer to go on,
  and the row is then permanently out of scope, because the question has been
  answered.
- *Still unavailable* → left untouched, not even a write. The next run tries
  again until it ages out.

**It never rejects and never docks trust.** A verdict that would have refused a
live submission — `vision.ai_hard_reject` on a screen photo, `identity_hard_reject`
on a different tree — becomes a written finding and a flag with
`trustScoreDelta: 0`. The retry exists to give a member the benefit of a check
that never ran; using it to penalise them for a verdict nobody has reviewed would
turn a courtesy into a liability. Refusing a member's work stays a human
decision.

**Audit.** Every automatic approval writes an `admin_actions` row with
`action: review.auto_approve` and `adminId: system` — deliberately not a real
administrator's, so the log never implies a person reviewed what a machine
cleared. Filtering the log by that id is how an operator audits exactly what the
scheduler decided. The `/admin/trees/recheck` door is audited separately under
the administrator who asked for the pass, so "a person asked for a recheck" and
"a person approved this check-in" stay distinguishable.

**Not in scope: held trees.** `/tree/plant` and `/tree/register` can also hold a
submission on an outage, and those are deliberately left to a person. A held
registration may have skipped duplicate detection entirely — that check also
needs the model — so re-running only the identity comparison could approve a
tree already on somebody else's books, which would pay two members every month
for one tree. A planting also happens once per tree, so waiting for a human
costs one review rather than a month of earnings. The asymmetry that justifies
the retry is specific to the monthly check-in.

<!--pagebreak-->

## 24B. Two registration workflows

Dhara began as a planting programme, and that assumption had been baked into the
photo check: the prompt told the model *"this is a newly planted sapling, so
freshly disturbed soil is expected"* and asked `isFreshlyPlanted` — for every
submission. Pointed at a thirty-year-old peepal somebody was registering, the
honest answer was "no", which read as failed planting evidence. A tree that had
stood for three decades looked like a fraudulent plant.

There are now two ways a tree enters the programme, and the checks follow from
which one it is.

| | `NEW_TREE_PLANTING` | `EXISTING_TREE_REGISTRATION` |
| --- | --- | --- |
| Route | `/tree/plant` | `/tree/register` |
| `trees.origin` | `planted` | `existing` |
| Expects fresh soil | yes, and asks | **no, and does not ask** |
| Expects a sapling | yes | no — any age, including hollow, leafless or damaged |
| Baseline evidence | one planting photograph | **two or more views** (`tree.register_require_angles`) |
| Species may be Unknown | no | yes, mapped to the seeded `other` |
| Pays at registration | `tree.plant_credits` (5) | **nothing** |
| Then monitored by | `/tree/verify` | `/tree/verify` — identically |

`origin` is a declaration, not an inference. Whether a sapling was planted by
this member ten minutes ago or by somebody else last year is not reliably
visible in a photograph, so it is claimed — and the credit rules are arranged so
that claiming the profitable one is checked rather than trusted. An unrecognised
value falls to `planted`, which is the stricter of the two because it demands
planting evidence.

One cross-check does exist: nobody plants a full-grown tree. A `planted` claim
on a photograph the model reads as `mature` or `old` adds
`origin_stage_mismatch` and goes to a person — not refused, because
transplanting a well-grown sapling is a real thing people do and an honest
member should not lose a tree to a model's size estimate.

### 24B.1 Why registering an existing tree pays nothing

`tree.register_credits` is `0`, and should stay `0`.

A planted sapling is scarce: somebody had to plant it, and the twelve-month
vesting means a fake one has to be maintained for a year before it earns out. A
mature tree is not scarce. There is one outside every window. A credit for
photographing one is unbounded, and the resulting fraud would not even require
deceit — a member walking down an avenue registering every tree would be doing
exactly what they were paid to do.

So the reward for an existing tree is the **monthly monitoring credit**, earned
on the same terms a planted tree earns it: turn up at the tree, inside the
window, every month, for a year. That is the behaviour the programme actually
wants, and it is the expensive one to fake.

A second consequence, and the reason the figure is not merely low: the ledger's
`source` is an Appwrite enum, and `provision.mjs` treats an existing attribute
as done — so a new `tree_register` source would silently never appear on an
already-provisioned project and then fail every write. A registration credit
therefore has to ride on the `tree_plant` source with a distinct idempotency
key (`tree_register:<treeId>`) and a note. That works, and it is tested, but it
muddies an audit. Zero avoids the question.

`profiles.treesPlanted` is not incremented for a registration. It is a claim
about what the member did, and they did not plant it. `treesAlive` is.

### 24B.2 Duplicate registration

The fraud vector that arrives with existing trees: ten people registering the
same banyan, or one person registering it ten times from ten angles.

Three signals, cheapest first:

1. **Proximity**, used only to shortlist. `tree.min_spacing_m` is 3 m and the
   programme accepts GPS fixes to 20 m, so two honest registrations of one tree
   can read 15 m apart and clear a 3 m test easily. Proximity alone is nearly
   useless here. `tree.duplicate_radius_m` (25 m) is deliberately wider than the
   spacing rule for that reason.
2. **Same owner, nearby** — but only when the photographs settle nothing. Two
   different trees five metres apart in one garden is an avenue, a hedge or a
   grove, which is the ordinary case; holding every one of those would punish
   exactly the members doing the most planting. It is a signal of last resort.
3. **Photo comparison against each candidate's baseline**, which is the real
   test — the same machinery that answers "is this still the same tree" at
   check-in time, asked of a different pair of photographs.

Bounded to three comparisons, nearest first, because each is a model call with a
latency and a cost; an unbounded loop would make registering a tree in a dense
avenue take a minute and spend a day's free-tier quota.

An **uncertain** comparison is never read as "not a duplicate". Two
registrations of one tree that the model cannot tell apart is precisely the case
a person needs to see, and resolving it as clear would pay a monitoring reward
twice for one tree every month thereafter. For the same reason a comparison that
could not run at all — the check switched off, the provider down — holds the
registration rather than passing it: otherwise an outage becomes a way to
register one tree repeatedly.

A tree that was rejected or confirmed gone stops occupying its spot, so
re-registering there is legitimate.

### 24B.3 Species may be Unknown

A wrong species is recorded against a tree for its whole life and inflates the
CO₂ credited for it every month. So the prompt is explicit that no answer is an
available answer — *"a wrong species is worse than no species"* — and an
unidentified tree is stored as the seeded `other` catalogue row, which carries a
conservative CO₂ figure.

The model's own guess is kept in `speciesObserved` **beside** the member's
choice rather than over it. The two disagreeing is worth a reviewer's time;
overwriting a member's choice with a guess would not be.

### 24B.4 Measuring any of this

`scripts/evaluate_vision.mjs` runs labelled photographs through the same
functions the server calls, scoring the two workflows separately and reporting
per tree category. It reads local files and needs no Appwrite project.

Three properties keep it honest: a sample floor (below 20 held-out cases a rate
is withheld, not printed, because four out of four is 100% and saying so is the
lie); no headline without the per-category breakdown (a system that reads
saplings well and old trees badly has a respectable average, and the average is
what gets quoted); and held-out identities only (scoring a comparison on a tree
whose photographs shaped the prompt measures the tuning, not the method).

An `UNCERTAIN` answer counts as a referral, not as a right or a wrong one —
otherwise a model could answer `UNCERTAIN` to everything and score a zero error
rate. See `docs/dhara-ai-dataset-spec.md` for the manifest format, what to
collect, and what a trained re-identification model would require.

<!--pagebreak-->

## 24C. Planting requests — `routes/planting.js`, `routes/ngo.js`

A member who wants to plant a tree but has nowhere to put it asks the partner
NGO for a site. The NGO answers with a place, a time and a point to meet at.
The member confirms or declines. It is a two-sided conversation held in one
database row, which is what makes it worth describing carefully.

**It pays nothing.** Arranging a planting is logistics. The tree earns through
`/tree/plant` once it is in the ground and photographed where it stands, on
exactly the terms every other tree does. A test asserts the credit ledger stays
empty across the whole flow, and a second asserts the completion notice does
not even *say* it paid — a title reading "+5 credits" over an empty ledger is
the same broken promise as a missing payment.

### 24C.1 The state machine is the agreement

Two accounts write to one row, so the set of legal moves is the contract
between them. It lives in `lib/planting.js` as data, not as scattered `if`
statements, so neither side can be widened without the other noticing.

```
open ──reply──▶ scheduled ──accept──▶ confirmed ──complete──▶ completed
                   │  ▲
           decline │  │ reply
                   ▼  │
                 declined
```

| Action | From | To | Who |
| --- | --- | --- | --- |
| request | — | `open` | member |
| reply | open, scheduled, declined | `scheduled` | NGO |
| accept | scheduled | `confirmed` | member |
| decline | scheduled | `declined` | member |
| complete | confirmed | `completed` | NGO |
| cancel | open, scheduled, declined | `cancelled` | member |

Two absences are deliberate. **A confirmed planting cannot be cancelled in the
app**: the NGO is expecting a person at a place and a time, so calling off is a
conversation rather than a button. And **nothing moves out of `completed` or
`cancelled`** — a finished request is immovable from both sides.

### 24C.2 Order of checks, and why it is that way round

`reply()` tests the state *before* it validates the fields. Telling the NGO
their meeting time is malformed, when the real problem is that the member
withdrew an hour ago, sends them to fix the wrong thing. A mutation that swaps
those two fails three tests.

### 24C.3 A fresh slot clears the stale answer

When the NGO proposes a new time after a decline, `userResponse` is reset. The
member's earlier answer was about the earlier slot, and leaving it would stamp
a refusal against a proposal nobody has seen yet.

### 24C.4 The cap is advisory

Three live requests per member (`MAX_ACTIVE`), counted from `ACTIVE_STATUSES`,
so finished requests do not consume the allowance — cancelling one frees a
slot. The count is wrapped in a `try`: the cap exists to spare the NGO a
nuisance, and refusing an honest member because a list query hiccuped is the
worse failure. A failed count is logged and the request proceeds.

### 24C.5 Two labels, deliberately not one

NGO staff carry the Appwrite user label `ngo`, granted only by
`scripts/make_ngo.mjs` with the server key — the same property the admin gate
rests on. It opens `/ngo/` and nothing else: **an NGO account cannot reach
`/admin/`**, so it cannot approve a check-in, move a credit or suspend a
member. Administrators may use `/ngo/`, so somebody can look when a member
says a reply never arrived.

The gate is applied once in `main.js` across the whole prefix, so no handler
can forget it. A test asserts every handler in `NGO_ROUTES` is mounted under
`/ngo/`, because one mounted elsewhere would silently lose that protection.

### 24C.6 What leaves the server

`view()` is an allow-list, so a column added to the collection later stays
private until somebody decides otherwise. `userId` and `repliedBy` are
withheld from both sides: neither party needs the other's account id, and the
notifications that carry it never leave the server.

The row itself grants the member **read only**. Every status change is a rule,
and rules live on the server — so a client cannot set its own status even
though it can see its own request.

### 24C.7 Verifying it

`functions/api/src/lib/planting.test.js` (30 tests) covers the pure rules;
`src/routes/planting.test.js` (25) covers both sides of the conversation and
the access boundary. `scripts/e2e_planting.mjs` walks the whole journey against
a live project with three throwaway accounts and deletes everything afterwards,
including on failure.

<!--pagebreak-->

## 25. The custody chain — `routes/transfer.js`

### 25.1 The four security properties

```javascript
/**
 * Chain of custody for serialized packaging.
 *
 * Retail barcodes (EAN/UPC) are identical across every unit of a product, so
 * they cannot identify an individual bottle. Each item therefore carries its own
 * serialized code minted at the factory.
 *
 * Security rests on four things:
 *   1. A strict state machine — exactly one state may follow any given state.
 *   2. A two-party handshake — the sender issues a short-lived token and the
 *      receiver must claim it, so nobody can push items onto a stranger or pull
 *      items off someone else.
 *   3. Role checks — only the role that legitimately holds an item can pass it
 *      on, and only the next role in the chain can receive it.
 *   4. Credit on the return leg only, once per cycle, so buying without
 *      returning earns nothing.
 */
```

The first sentence is the reason the whole subsystem exists: a retail barcode
identifies a *product*, not a *unit*, so it cannot support per-item tracking.

### 25.2 The state machine

```javascript
const TRANSITIONS = {
  at_factory: 'with_wholesaler',
  with_wholesaler: 'with_retailer',
  with_retailer: 'with_consumer',
  with_consumer: 'returned_to_retailer',
  returned_to_retailer: 'returned_to_wholesaler',
  returned_to_wholesaler: 'returned_to_factory',
  returned_to_factory: 'recycled',
};
```

```mermaid
flowchart LR
  F["at_factory<br/>factory"] -->|forward| W["with_wholesaler<br/>wholesaler"]
  W -->|forward| R["with_retailer<br/>retailer"]
  R -->|forward| C["with_consumer<br/>consumer"]
  C -->|"return · PAYS SENDER"| RR["returned_to_retailer<br/>retailer"]
  RR -->|return| RW["returned_to_wholesaler<br/>wholesaler"]
  RW -->|return| RF["returned_to_factory<br/>factory"]
  RF -->|"recycle · cycle++"| RC["recycled<br/>terminal"]
  V["voided<br/>terminal"]

  style C fill:#d9f2d9,stroke:#2d7a2d,stroke-width:2px
  style RC fill:#e8e8e8,stroke:#777
  style V fill:#f2d9d9,stroke:#a33
```

Because the map is single-valued, replay and skip-ahead attacks are impossible by
construction: there is never a choice of next state to manipulate.

`STATE_HOLDER` maps each state to the role that holds it, and `directionFor`
classifies the move: `recycle` from `returned_to_factory`, `forward` from the
three `FORWARD_STATES` (`at_factory`, `with_wholesaler`, `with_retailer`),
`return` otherwise.

### 25.3 Role resolution

```javascript
/**
 * Resolves what the caller is allowed to act as.
 *
 * Everyone is a consumer by default. Business roles must be approved in
 * `partner_roles`, so a consumer cannot claim to be a factory.
 */
```

`resolveRole` queries `partner_roles` for `userId` with `status: 'approved'`,
limit 5, and takes the first. Any failure falls back to `consumer` — the least
privileged role.

### 25.4 `issue()` — the sender's step

1. De-duplicate the submitted codes (`new Set`), dropping blanks. Empty →
   `Rejected('no_items', 'Scan at least one item first.')`.
2. **Batch cap.** Note the hard ceiling below the config value:

```javascript
// transfer_tokens.itemIds is a 4096-char field; 100 IDs fits with headroom.
const maxBatch = Math.min(num(config['bottle.max_batch_size'], 250), 100);
```

So although `bottle.max_batch_size` defaults to 250, the effective limit is
**100**, bounded by the storage field width.

3. Resolve the caller's role and take optional coordinates.
4. **Validate each code independently**, accumulating rejections rather than
   failing the whole batch:

| Condition | Reason returned |
| --- | --- |
| Not found | "Not a registered Dhara item." |
| `isVoid` | "This item has been retired." |
| No legal next state | "This item has completed its journey." |
| `holderId !== user.$id` | "You are not holding this item." |
| `STATE_HOLDER[state] !== actor.role` | "Only a `<role>` can pass this on." |

5. Nothing acceptable → `Rejected('no_transferable_items', ...)` carrying the
   first reason and the full `rejected` list.
6. **Uniform stage requirement.** All items in one handover must share a state,
   *"so the receiving role is unambiguous"*; others are moved to `rejected` with
   "Mixed stages in one handover. Scan these separately."
7. Create the `transfer_tokens` row: a fresh token, the issuer and their role,
   the item IDs as JSON, the count, the intent, the coordinates, and
   `expiresAt = now + bottle.transfer_token_ttl_s` (default **90 seconds**).
8. Return the token, its expiry, TTL, intent, from/to states, the receiving role,
   the item list and the rejections.

### 25.5 `newToken()`

24 characters from the same 32-character unambiguous alphabet — about 120 bits of
entropy, rendered as a QR code by the sender's screen.

### 25.6 `claim()` — the receiver's step

```mermaid
sequenceDiagram
  autonumber
  participant S as Sender (consumer)
  participant F as Function
  participant DB as Database
  participant R as Receiver (retailer)

  S->>F: POST /transfer/issue {codes, lat, lng}
  F->>DB: validate each code: holder? role? next state?
  F->>DB: create transfer_tokens (TTL 90 s)
  F-->>S: token + expiresAt
  S->>S: render QR, start awaitHandover poll

  R->>R: scan QR
  R->>F: POST /transfer/claim {token, lat, lng}
  F->>DB: find token
  F->>F: consumed? expired? self-transfer?
  F->>F: separation ≤ 150 m?
  F->>DB: BURN token (consumed = true) before moving anything
  loop each item
    F->>DB: re-validate live state + holder + receiving role
    F->>DB: update item: state, holder, counters
    F->>DB: create custody_events row
  end
  F->>DB: award credits to the SENDER (key bottle_return:<tokenId>)
  F->>DB: notify sender
  F-->>R: {moved, skipped, creditsAwardedToSender}
  S->>F: poll myItems → items gone → handover confirmed
```

**Guards, in order:**

| Check | Failure |
| --- | --- |
| Token exists | `invalid_token` — "That code is not valid." |
| Not already consumed | `token_used` — "Ask for a fresh one." |
| Not expired | `token_expired` + a low-severity flag |
| **Not a self-transfer** | `self_transfer`, `high` severity, trust −20 |
| `itemIds` parses | `corrupt_token` |
| Non-empty | `empty_token` |
| Separation within limit | `too_far_apart` + `velocity_abuse` flag |

The self-transfer check closes the most obvious attack:

```javascript
// Handing an item to yourself would let one account walk items through the
// whole chain and mint credits.
if (record.issuerId === user.$id) { ... }
```

**Proximity** uses `bottle.max_transfer_distance_m` (default 150 m) and is
**skipped entirely** when either party has no coordinates — *"Skipped when either
side has no location rather than blocking the handover outright."*

**Token burn before movement** — the ordering that makes double-payment
impossible:

```javascript
// Burn the token before moving anything, so a double-scan cannot double-pay.
try {
  await databases.updateDocument(DB, COL.transferTokens, record.$id, {
    consumed: true, consumedBy: user.$id, consumedAt: nowIso(),
  });
} catch (e) {
  console.error('token burn failed', e.message);
  throw new Rejected('token_race', 'That code was just used. Ask for a new one.');
}
```

**Per-item re-validation against live state**, because the item may have moved
since the token was issued: no legal next state, the sender no longer holds it, or
the receiver is the wrong role — each becomes a skip, not a failure.

**The credit rule:**

```javascript
// The consumer earns when they actually hand the item back, once per cycle.
const earnsCredit =
  fromState === 'with_consumer' && !item.rewardClaimedThisCycle;
const itemCredits = earnsCredit
  ? num(item.creditValue, 0) ||
    num(config[`bottle.credits_${item.productType}`], 2)
  : 0;
```

Credit is paid only on the `with_consumer → returned_to_retailer` leg, and only if
the item has not already been claimed this cycle. The value is the item's own
`creditValue` if non-zero, otherwise the config rate for its product type,
otherwise 2.

**Cycle reset:**

```javascript
// Reset once the bottle is recycled so a refilled unit can earn again.
rewardClaimedThisCycle: closesCycle
  ? false
  : item.rewardClaimedThisCycle || earnsCredit,
```

`cycleCount` increments only when the item reaches `recycled`.

**Custody event** rows are written with read permission for **both** parties, and
a write failure is logged but does not abort the move.

**Payment** goes to the issuer, not the claimer, once per token:

```javascript
// Credits go to the person who returned the packaging, not the receiver.
const result = await award(databases, {
  userId: record.issuerId,
  delta: creditsToIssuer,
  source: 'bottle_return',
  refId: record.$id,
  // One payout per handover token.
  idempotencyKey: `bottle_return:${record.$id}`,
  note: `Returned ${itemsReturned} item${itemsReturned === 1 ? '' : 's'}`,
  stats: { bottlesReturned: itemsReturned },
  config,
});
```

If nothing moved at all → `Rejected('nothing_moved', ...)` with the skip list.

### 25.7 `lookup()` — public item history

Any signed-in member may look up any code. Privacy is preserved by omitting
identities:

```javascript
history = events.documents.map((e) => ({
  fromState: e.fromState,
  toState: e.toState,
  direction: e.direction,
  occurredAt: e.occurredAt,
  creditsAwarded: e.creditsAwarded,
  // Party IDs stay server-side; only roles are exposed.
  fromRole: e.fromRole,
  toRole: e.toRole,
}));
```

History is capped at 25 events. The response also reports `isYours`, `yourRole`,
`nextState`, and `canTransfer` — which requires holding the item, a legal next
state, and the correct role.

### 25.8 `mint()` — factory only

```javascript
/**
 * Restricted to approved factory accounts. Without this gate anyone could
 * fabricate items and walk them through the chain for credits.
 */
```

Role must resolve to `factory`, else `Rejected('not_a_factory')`. Count is
clamped to 1–200. All items in a call share one generated `batchId`. Codes are
`DH` + base-36 of the current millisecond + 8 characters of token alphabet. Each
item is created `at_factory`, held by the minting factory, with
`creditValue` from `bottle.credits_<productType>` (default 2) and
`Permission.read(Role.users())` so anyone can scan it. Individual failures are
logged and skipped; the response reports what was actually created.

The client exposes this as `mintItems` and labels it honestly: *"Demo helper:
mints serialized items so the chain can be exercised end-to-end without a real
factory line."*

<!--pagebreak-->

## 26. Redemption — `routes/redeem.js`

### 26.1 Why this route carries the heaviest checks

```javascript
/**
 * Redemption is where fraud actually pays off, so it carries the heaviest
 * checks in the system:
 *
 *   - The balance is recomputed from the ledger rather than trusted from the
 *     cached profile field.
 *   - A daily cap limits the damage if an earning exploit is ever found.
 *   - Bill offsets require a verified electricity consumer number.
 *   - The deduction is written as a normal ledger entry with an idempotency
 *     key, so a double tap cannot spend twice.
 */
```

### 26.2 The validation sequence

```mermaid
flowchart TD
  A["POST /redeem {rewardId, payload}"] --> B{"reward exists?"}
  B -->|no| B1["reward_not_found"]
  B --> C{"isActive?"}
  C -->|no| C1["reward_inactive"]
  C --> D{"stockRemaining > 0?"}
  D -->|no| D1["out_of_stock"]
  D --> E{"profile.isBanned?"}
  E -->|yes| E1["account_suspended"]
  E --> F{"cost ≥ redeem.min_credits (50)?"}
  F -->|no| F1["below_minimum"]
  F --> G{"level ≥ reward.minLevel?"}
  G -->|no| G1["level_locked"]
  G --> H["recomputeBalance from ledger"]
  H --> I{"cache drift?"}
  I -->|yes| I1["log + repair profile cache"]
  I --> J{"available ≥ cost?"}
  I1 --> J
  J -->|no| J1["insufficient_credits<br/>'You need N more credits.'"]
  J --> K{"electricity_bill or<br/>requiresElectricityAccount?"}
  K -->|yes| L{"verified account on file?"}
  L -->|no| L1["electricity_not_verified"]
  L -->|yes| M["24 h spend sum"]
  K -->|no| M
  M --> N{"spentToday + cost ≤ 500?"}
  N -->|no| N1["daily_cap_reached"]
  N --> O["award(−cost) key redeem:user:reward:minute"]
  O -->|"not applied"| O1["duplicate_request"]
  O --> P["create redemption row (pending)"]
  P --> Q["decrement stock (best effort)"]
  Q --> R["notify + return"]
```

### 26.3 The ledger is the authority

```javascript
// The ledger is authoritative; the profile field is only a cache.
const truth = await recomputeBalance(databases, user.$id);
if (truth.available !== (profile.creditsAvailable ?? 0)) {
  console.error('balance drift repaired', user.$id, 'cache',
    profile.creditsAvailable, 'ledger', truth.available);
  await databases.updateDocument(DB, COL.profiles, user.$id, {
    creditsAvailable: truth.available,
    creditsLifetime: truth.lifetime,
    creditsSpent: truth.spent,
  });
}
```

Every redemption re-derives the balance from the full ledger and repairs the
cache if it has drifted. A stale cached balance can therefore never be used to
overspend.

### 26.4 Electricity gating

Bill offsets must land on a verified consumer number:

```javascript
// Bill offsets must land on a verified consumer number, otherwise credits
// could be pushed onto an account the user does not own.
```

Triggered when `reward.type === 'electricity_bill'` **or**
`reward.requiresElectricityAccount` is set. The requirement itself is
configurable via `redeem.require_electricity_verified`, which defaults to on.

`primaryElectricityAccount` prefers, in order: primary **and** verified, then any
verified, then the first row, then `null`.

### 26.5 The daily cap

A rolling 24-hour window (not a calendar day), summing `creditsSpent` across all
redemptions that are not `cancelled` or `failed`. A failure to compute the sum
logs and treats the spend as 0, favouring the member.

### 26.6 Idempotency with a minute bucket

```javascript
// A stable key per user per reward per minute: protects against double taps
// without blocking a deliberate second redemption later.
const minuteBucket = Math.floor(Date.now() / 60000);
const idempotencyKey = `redeem:${user.$id}:${rewardId}:${minuteBucket}`;
```

This is the only idempotency key in the system with a time component. It is a
deliberate trade: two taps within the same minute collapse into one redemption,
while a member who genuinely wants two of the same reward can do so a minute
later.

### 26.7 The record, and masking

The payload is stored with the consumer number masked to its last four digits via
`maskTail`, and truncated to 2048 characters. Stock decrement is best-effort:
*"Slight overselling is preferable to blocking a redemption whose credits are
already deducted."*

### 26.8 `submitElectricity()` — OCR verification

```javascript
/**
 * There is no discom API wired up yet, so verification is OCR-based: the number
 * the user typed must actually appear in the text extracted from the bill photo
 * on-device. Typing a number alone proves nothing, and this catches the obvious
 * case of entering someone else's number with an unrelated photo.
 *
 * Anything the OCR cannot confirm is queued for manual review rather than
 * silently accepted.
 */
```

**Normalisation and shape.** `str(body.consumerNo, 40).toUpperCase().replace(/\s+/g, '')`,
then `^[A-Z0-9-]{6,20}$` — *"Real consumer numbers across Indian discoms run
roughly 6-20 chars."* Provider and bill file are both required.

**Uniqueness.** One consumer number per account, enforced by the `idx_consumer`
unique index and checked here for a clear message:

| Situation | Outcome |
| --- | --- |
| Claimed by another user | `duplicate_consumer_no` flag, `high`, trust −15, then `Rejected('consumer_no_taken')` |
| Already linked to this user | Returns `{account, alreadyLinked: true}` — not an error |

**The match score.** Digits-only comparison, *"because OCR frequently mangles
spacing and dashes"*:

```javascript
const digitsOnly = (s) => s.replace(/[^0-9]/g, '');
const target = digitsOnly(consumerNo);
const haystack = digitsOnly(ocrExcerpt);

let matchScore = 0;
if (target.length >= 6 && haystack.includes(target)) {
  matchScore = 1;
} else if (target.length >= 8 && haystack.includes(target.slice(-8))) {
  // Leading digits are often a region prefix the OCR drops.
  matchScore = 0.75;
} else if (target.length >= 6 && haystack.includes(target.slice(-6))) {
  matchScore = 0.5;
}

const verified = matchScore >= 0.75;
```

| Match | Score | Verified |
| --- | --- | --- |
| Full number present | 1.00 | **yes** |
| Last 8 digits present | 0.75 | **yes** |
| Last 6 digits present | 0.50 | no — queued for review |
| No match | 0.00 | no — queued for review |

On verification, `profiles.electricityVerified` and `primaryConsumerNo` are set.
Otherwise the row is `pending_review` with the reason *"Consumer number not
clearly visible in the uploaded bill."*

## 27. Profile bootstrap and referrals — `routes/profile.js`

### 27.1 Idempotency by document ID

```javascript
/**
 * Idempotent: the document ID is the Appwrite user ID, so a repeat call simply
 * returns the existing row. The client cannot choose its own ID here.
 */
```

The profile document ID **is** the Appwrite user ID. This is why
`Repository.profile(userId)` can use `getDocument` rather than a query, and why a
repeated bootstrap is harmless.

### 27.2 Referral codes

7 characters from the unambiguous 32-character alphabet. Creation is retried up
to 5 times to survive a code collision against the `idx_referralCode` unique
index. A 409 on the document ID instead means a concurrent bootstrap won the
race, and the existing row is returned.

Initial values: all credit counters 0, `xp` 0, `level` 1, all activity counters
0, `trustScore` **100**, `isBanned` false, `electricityVerified` false.

### 27.3 The referral bonus

```javascript
// Referral bonus, credited to the inviter only.
await award(databases, {
  userId: inviter.$id,
  delta: 25,
  source: 'referral',
  refId: user.$id,
  // One bonus per invited user, forever.
  idempotencyKey: `referral:${inviter.$id}:${user.$id}`,
  note: `Referred ${name}`,
  config,
});
```

**25 credits**, paid to the inviter only — the invitee gets nothing, which removes
the incentive to create accounts for oneself. Self-referral is blocked by
`inviter.$id !== user.$id`. The whole block is wrapped so a referral failure never
prevents account creation. Note that 25 is hard-coded here, not configurable.

## 28. Badges and leaderboard — `routes/badges.js`

### 28.1 `sync()`

Fetches the active badge catalogue, the member's earned badges, and two counts in
parallel. Seven metrics are assembled:

| Metric | Source |
| --- | --- |
| `trees_planted` | `profile.treesPlanted` |
| `trees_alive` | `profile.treesAlive` |
| `verifications` | Live count of `tree_verifications` with `status: 'approved'` |
| `bottles_returned` | `profile.bottlesReturned` |
| `streak` | `profile.streakCount` |
| `credits_lifetime` | `profile.creditsLifetime` |
| `referrals` | Live count of `profiles` with `referredBy` = this user |

Two are counted live rather than cached, using `res.total` from a limit-1 query.

For each unearned badge whose threshold is met: insert the `user_badges` row (a
409 means a concurrent sync already granted it, so skip), then award
`bonusCredits` with key `badge:<userId>:<badgeCode>`, then notify.

### 28.2 `refreshLeaderboard()`

```javascript
/**
 * `profiles` is readable only by its owner, so the client cannot rank users
 * itself. This copies just the fields meant to be public (name, avatar, score)
 * into the `leaderboard` collection, which every signed-in user can read.
 */
```

- Period is restricted to `all_time` or `monthly`; anything else becomes
  `all_time`.
- **Freshness guard**: if the newest snapshot is under 5 minutes old, it returns
  `{refreshed: false, reason: 'fresh'}` without doing any work. This is what makes
  the client's "call it on every board view" pattern cheap.
- Ranks the top 100 non-banned profiles by `creditsLifetime` descending.
- Uses a deterministic document ID `<period>_<userId>` truncated to 36
  characters, creating or falling back to updating on 409 — *"Deterministic ID
  keeps one row per user per period."*
- Published fields: `name`, `avatarFileId`, `rank`, `score`, `treesAlive`,
  `bottlesReturned`, `level`, `streakCount`. Email, trust score and ban state are
  **not** published.

Note that `monthly` currently ranks by the same lifetime figure as `all_time`;
only the period label differs.

## 29. Feedback — `routes/feedback.js`

Five categories: `bug`, `idea`, `reward_request`, `verification_dispute`,
`other`.

Limits: message 10–2000 characters, 5 submissions per rolling 24 hours.

`validate({category, message})` is pure and separately testable. The rate guard is
deliberately approximate:

```javascript
// Cheap abuse guard. Counted rather than rate-limited properly because the
// volume here is tiny and a wrong count costs nothing but a retry tomorrow.
```

A failure to count does not block the report: *"A failed count must not block a
genuine report."*

The row is created with `Permission.read(Role.user(user.$id))` *"so the reply can
be shown back in-app later"*, and `refType`/`refId` let a dispute be traced back
to the specific tree or check-in it concerns. The acknowledgement notification is
tailored for `verification_dispute`: *"We will take another look at that
submission and get back to you."*

<!--pagebreak-->

## 30. Carbon footprint — `lib/footprint.js`, `lib/footprint_factors.js`

### 30.1 Design position

```javascript
/**
 * Carbon footprint maths.
 *
 * Pure on purpose: no database, no network, no clock. The app only collects
 * inputs and displays what this returns, so there is exactly one implementation
 * of the calculation and the tests here are the specification.
 *
 * Everything is per person per month. Electricity and cooking gas are bought
 * by the household, so their share is divided by the household size.
 */
```

And the route file states the privacy and economic separation:

```javascript
/**
 * A footprint is personal data, so it is written only here, readable only by
 * its owner, and shown to admins as totals across many members (see
 * admin_read.js) and never row by row. It has no connection to credits: a
 * self-reported figure cannot be verified, so it must never earn anything.
 */
```

### 30.2 Emission factors — version `2026.1`, retrieved 2026-10-18

The factors live in code rather than editable config, deliberately:

```javascript
/**
 * Every number here was read from the primary source named beside it, on
 * 2026-10-18. They live in code rather than in editable config on purpose:
 * these are scientific figures, and a change should be a reviewed edit with a
 * new version, not a value someone types into a form. Each saved footprint
 * records FACTORS_VERSION, so an old result can always be traced to the exact
 * factors that produced it.
 */
```

**Scope, stated plainly:** direct emissions only. For fuels and vehicles that
means what leaves the tailpipe or the stove; for electricity it means what the
power stations emit. Upstream supply chains are excluded.

| Key | Label | Value | Unit | Region | Confidence |
| --- | --- | --- | --- | --- | --- |
| `electricity` | Grid electricity | **0.727** | kg CO₂ / kWh | India | high |
| `lpg` | Cooking gas (LPG) | **2.9394** | kg CO₂e / kg | International | high |
| `car_petrol` | Car (petrol) | **0.16152** | kg CO₂e / km | UK | medium |
| `car_diesel` | Car (diesel) | **0.17265** | kg CO₂e / km | UK | medium |
| `motorbike` | Motorbike or scooter | **0.11367** | kg CO₂e / km | UK | medium |
| `taxi` | Taxi or cab | **0.14861** | kg CO₂e / passenger-km | UK | medium |
| `bus` | Bus | **0.10151** | kg CO₂e / passenger-km | UK | medium |
| `rail` | Train or metro | **0.03092** | kg CO₂e / passenger-km | UK | **low** |
| `flight_domestic` | Flight within India | **0.07559** | kg CO₂e / passenger-km | UK | medium |
| `flight_international` | International flight | **0.0842** | kg CO₂e / passenger-km | International | medium |

`LPG_CYLINDER_KG = 14.2` — the standard Indian domestic cylinder.

**Sources.** Electricity: Central Electricity Authority (India), *CO2 Baseline
Database for the Indian Power Sector*, User Guide v20.0, December 2024, Table S —
all-India weighted average for FY 2023-24, adjusted for cross-border transfers and
including renewables. Everything else: UK Department for Energy Security and Net
Zero, *Greenhouse gas reporting: conversion factors 2026 (full set)*, from the
named sheet in each case.

Each factor carries its own honest note. Rail is flagged low confidence because
*"This reflects the UK rail and grid mix, which differ a lot from India. Treat as
a rough guide."* Bus notes that *"Fuller Indian buses emit less per passenger, so
this tends to overstate."* Both flight factors exclude radiative forcing, *"which
can raise aviation impact substantially."* Taxi doubles as the app-cab figure
because *"No separate auto-rickshaw factor could be sourced."*

**Benchmarks** (context only, not like-for-like):

| Benchmark | kg CO₂ / person / year | Year |
| --- | --- | --- |
| India average | 2201 | 2024 |
| World average | 4729 | 2024 |

Both from Global Carbon Budget (2025) via Our World in Data, "CO2 emissions per
capita": fossil fuels and industry, all sectors, excluding land use, retrieved
2026-10-18.

**Stated exclusions:** food and diet (*"no India-specific factors could be
sourced to a standard we would stand behind"*), goods and services, water, waste,
refrigerants, upstream fuel supply, and flight radiative forcing.

**Stated caveats**, five of them, including two that matter for this document's
purpose:

> The national averages are totals across all sectors, including industry. Your
> figure covers home energy and travel only, so the comparison is for scale, not
> a like-for-like score.

> Your footprint never affects your credits or rewards.

### 30.3 Input validation

Eight travel modes, in display order: `car_petrol`, `car_diesel`, `motorbike`,
`taxi`, `bus`, `rail`, `flight_domestic`, `flight_international`.

`LIMITS` gives each input a *"Largest believable monthly figure... Beyond it is a
typo"*:

| Input | Min | Max | Integer |
| --- | --- | --- | --- |
| `householdSize` | 1 | 20 | yes |
| `carOccupants` | 1 | 8 | yes |
| `electricityKwh` | 0 | 50000 | no |
| `lpgCylinders` | 0 | 20 | no |
| `car_petrol`, `car_diesel` | 0 | 20000 | no |
| `motorbike` | 0 | 15000 | no |
| `taxi`, `bus` | 0 | 15000 | no |
| `rail` | 0 | 30000 | no |
| `flight_domestic` | 0 | 30000 | no |
| `flight_international` | 0 | 60000 | no |

`field()` contains a type check worth highlighting, because the obvious
implementation would be wrong:

```javascript
// Only numbers and text are accepted. Anything else would be coerced:
// String([1]) is "1", which would let an array through as the number 1.
if (typeof value !== 'number' && typeof value !== 'string') {
  throw new Rejected('invalid_input', `${label} must be a number.`);
}
```

`normalizeInputs` refuses an unrecognised travel key rather than ignoring it:
*"Unknown travel modes are refused rather than ignored, so a typo in a key cannot
silently drop someone's flights from their total."*

`hasActivity` requires at least one non-zero entry, otherwise
`Rejected('nothing_entered', 'Enter at least one thing — electricity, cooking gas
or a trip — to work out a footprint.')`.

### 30.4 The calculation

Let `H` = household size and `O` = car occupants. Monthly personal kg CO₂e:

| Line | Formula |
| --- | --- |
| Electricity | `kWh × 0.727 / H` |
| LPG | `cylinders × 14.2 × 2.9394 / H` |
| Car (petrol) | `km × 0.16152 / O` |
| Car (diesel) | `km × 0.17265 / O` |
| Motorbike | `km × 0.11367` |
| Taxi | `km × 0.14861` |
| Bus | `km × 0.10151` |
| Rail | `km × 0.03092` |
| Domestic flight | `km × 0.07559` |
| International flight | `km × 0.0842` |

Two divisors, two reasons. Household energy is shared, so electricity and LPG
divide by household size. Cars are measured per *vehicle*-km, so a shared car
divides by occupants — *"Cars are measured per vehicle-km, so a shared car splits
the total."* Motorbike is per vehicle-km but not divided; taxi, bus, rail and
flights are already per passenger-km and so are never divided.

**Groups** reported to the UI: `electricity`, `cooking`, `transport` (road +
rail), `air`.

**Annualisation**, with the caveat attached in the code:

```javascript
// An annualised figure, i.e. "if every month looked like this one". Flights
// are lumpy, so this is a projection, not a measurement.
yearKg: round(yearKg, 0),
```

**Rounding**: `monthKg` and group figures to 1 decimal, `yearKg` to whole
kilograms, line shares to 3 decimals. Lines are sorted by contribution
descending, and zero-quantity lines are omitted entirely.

**Comparison** reports `ofIndia` and `ofWorld` as ratios of the annualised figure
to each benchmark, to 2 decimals.

### 30.5 Storage and month validation

```javascript
/**
 * A month a footprint may be filed under: well formed, not in the future, and
 * not more than two years back. The window lets someone backfill recent months
 * for a useful history without allowing nonsense dates.
 */
export function validMonthKey(key, now = new Date()) {
  if (typeof key !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(key)) return false;
  const current = monthKeyOf(now);
  if (key > current) return false;

  const earliest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 24, 1));
  return key >= monthKeyOf(earliest);
}
```

`save()` is an upsert: one row per member per month, enforced by the
`idx_user_month` unique index. A 409 from a race is resolved by re-reading the
winner and updating it:

```javascript
// Two saves for the same month raced and the unique index let one win. The
// loser becomes an update of the winner's row.
```

The stored row keeps the raw inputs as JSON *"so a month can be re-opened and
edited"*, plus the four group totals as separate columns *"so the history chart
needs no maths of its own"*, and `factorsVersion`.

`remove()` deletes one of the caller's own months, scoped by `userId` so a member
cannot delete someone else's.

`methodologyRoute()` returns the whole methodology object — version, retrieval
date, scope, cylinder weight, every factor with its source and confidence,
benchmarks, exclusions and caveats. This is what guarantees the app's methodology
screen cannot quote a factor different from the one used.

<!--pagebreak-->

## 31. Admin routes

### 31.1 Read side — `routes/admin_read.js`

```javascript
/**
 * Lists go through one registry rather than a route per collection. The
 * registry is also the allow-list: a collection, filter field or sort that is
 * not named here cannot be asked for, so the panel cannot be used to read
 * arbitrary tables or probe arbitrary columns.
 */
```

**The `LISTS` registry** — eight lists, each naming its collection, its permitted
filter fields, and whether it is searchable:

| List | Collection | Filters | Search |
| --- | --- | --- | --- |
| `users` | `profiles` | `isBanned`, `userId` | `name` (fulltext) |
| `trees` | `trees` | `status`, `ownerId`, `speciesCode` | — |
| `verifications` | `tree_verifications` | `status`, `treeId`, `userId` | — |
| `flags` | `fraud_flags` | `resolved`, `kind`, `severity`, `userId` | — |
| `feedback` | `feedback` | `status`, `category`, `userId` | — |
| `redemptions` | `redemptions` | `status`, `type`, `userId` | — |
| `inspections` | `ai_inspections` | `action`, `status`, `userId`, `model` | — |
| `actions` | `admin_actions` | `adminId`, `action`, `targetType` | — |

`buildListQuery` enforces: page size 1–50 (`MAX_PAGE = 50`), non-negative offset,
only registered filter fields, only scalar filter values (*"objects and arrays are
refused so a filter cannot smuggle in a structure"*), and search only where the
registry declares a search field.

**`sanitize(doc)`** strips `fcmToken` and `deviceFingerprint` — *"Fields that
never leave the server, even to an admin"* — along with every Appwrite internal
except `$id`, `$createdAt` and `$updatedAt`.

**`/admin/stats`** runs eleven queries in parallel: user and ban counts, tree
totals by each of six statuses, verification totals by each of three statuses,
unresolved flags, open feedback, pending redemptions, plus a paged read of up to
1000 profiles and 1000 AI inspections from the last 7 days. Credit and CO₂ totals
are summed from the sampled profiles and explicitly marked `approximate: users >
profiles.length` — the response never pretends a sampled total is complete. The
CO₂ figure is labelled in the code: *"An estimate of impact, not a
measurement."*

**`aggregateInspections(rows)`** is pure and rolls inspections up into counts by
action (`approve` / `review` / `reject`), an `unavailable` count, mean latency
over successful calls only, and a per-model breakdown with its own call count,
unavailability count and mean latency.

**`/admin/queue`** assembles the review screen in a single read: trees in
`pending_review` and verifications in `manual_review`, both oldest-first, limit
50. It then batch-fetches the parent trees (verifications carry only a tree ID)
and the member profiles, and merges in `userName`, `userEmail`, `trustScore` and
`isBanned`. The two kinds are combined into one list sorted by creation time, each
entry carrying the photo file ID, location, accuracy, the stored reason and the AI
verdict, confidence and model.

**`/admin/photo`** exists because the buckets are private:

```javascript
/**
 * Buckets are private to each user, so the browser cannot fetch a photo
 * itself. The function reads it with the server key and hands back a data URL.
 */
```

Bucket must be one of `tree_photos`, `feedback_media`, `bill_docs`, `avatars`;
size must be under 4 MB; and the MIME type is **sniffed from the magic bytes**
rather than trusted from a filename:

```javascript
export function sniffMime(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
  if (bytes[0] === 0x52 && bytes[1] === 0x49) return 'image/webp';
  if (bytes[0] === 0x25 && bytes[1] === 0x50) return 'application/pdf';
  return null;
}
```

Anything unrecognised is refused rather than returned as a generic blob.

### 31.2 The impact report — `lib/report.js`

Pure, taking already-fetched rows. The privacy rule is absolute:

```javascript
/**
 * Privacy rule for carbon footprints: they are personal data, so the report
 * never contains a single member's figures, and it publishes an average only
 * when at least MIN_MEMBERS_FOR_FOOTPRINT members contribute to it. Below that
 * an average could be traced back to one or two people, so nothing at all is
 * returned — not even the count.
 */
export const MIN_MEMBERS_FOR_FOOTPRINT = 5;
```

Below five contributors the response is exactly `{available: false, minMembers:
5}`. Above it, the headline figures use each member's **latest** month, while the
trend uses each month's own contributors — and a trend month with fewer than five
contributors is `null` rather than omitted, *"so the gap is visible."*

**What counts as planted.** A tree in `rejected` or `pending_review` is excluded:
*"A tree that was never accepted is not 'planted' for reporting."* `ACCEPTED` is
`['alive', 'at_risk', 'missed', 'dead']` and `LIVING` is `['alive', 'at_risk']`,
so `survivalRate = living / accepted` — null when there are none.

**City extraction** is a genuinely careful piece of logic. Position alone cannot
distinguish "city, state" from "street, city", so it uses a set of 38 Indian
states and union territories (including both modern and legacy spellings:
`odisha` and `orissa`, `uttarakhand` and `uttaranchal`, `delhi` and `nct of
delhi`) plus a `CITY_STATES` set for the three places where the city and the state
are the same (`delhi`, `nct of delhi`, `chandigarh`).

| Input label | City |
| --- | --- |
| `Andheri West, Mumbai, Maharashtra` | Mumbai |
| `Test Street, Bengaluru` | Bengaluru |
| `Connaught Place, New Delhi, Delhi` | Delhi |
| `Karnataka` | Karnataka |
| *(empty)* | Unknown |

Outside India, where no state is recognised, the last part is used as it stands.
Cities are reported top 10, with the remainder aggregated as "Other places".

The response also surfaces `capped` flags per collection, so a reader can tell
when a figure was computed from a truncated read rather than the whole table.

### 31.3 Write side — `routes/admin_write.js`

```javascript
/**
 * Two rules keep credits safe:
 *
 *  1. Money moves through the same idempotency keys the normal paths use
 *     (`tree_plant:<id>`, `tree_verify:<treeId>:<month>`), so an approval can
 *     never pay twice, even if the button is double-clicked or the admin and
 *     the user's own retry race.
 *  2. Side effects (counters, streaks) ride on the award's `applied` flag. Only
 *     the call that actually paid applies them. If a later step fails the
 *     counters lag, which is the safe direction — a user is never credited
 *     twice for one decision.
 */
```

**`approveTree`** awards `tree.plant_credits` under key `tree_plant:<treeId>`,
with stats `{treesAlive: 1}` only — *"treesPlanted was counted when the tree was
submitted; only the alive count is new."* The status update is marked as the
commit point: *"Everything above is idempotent, so a failure before this line is
safe to retry."*

**`approveVerification`** awards under key `tree_verify:<treeId>:<monthKey>` —
the same key `verify()` uses, *"so one tree earns once per month however it got
approved."* It then applies the tree progress that a held check-in never
received, and computes the streak from **when the check-in was made**, not when it
was approved:

```javascript
// Streak is measured from when the check-in was made, not when it was
// approved: a month-end submission approved a week later must not be read
// as a skipped month.
const when = new Date(ver.verifiedAt ?? Date.now());
streak = computeStreak(profile.lastVerifyAt, profile.streakCount ?? 0, when);
const lastIso =
  !profile.lastVerifyAt || new Date(profile.lastVerifyAt) < when
    ? when.toISOString()
    : profile.lastVerifyAt;
```

`lastVerifyAt` only ever moves forward, so approving an old submission cannot
rewind a member's streak clock.

**`decide`** validates `kind` (`tree` or `verification`) and `decision`
(`approve` or `reject`), refuses a repeat decision (*"Deciding twice is refused
rather than repeated. The ledger keys would stop a second payout anyway, but a
clear message beats a silent no-op."*), and on rejection requires a reason which
is sent to the member along with a pointer to the feedback route.

**`updateRedemption`** enforces a state machine:

```javascript
const REDEMPTION_NEXT = {
  pending: ['processing', 'fulfilled', 'failed', 'cancelled'],
  processing: ['fulfilled', 'failed', 'cancelled'],
  fulfilled: [],
  failed: [],
  cancelled: [],
};

/** Terminal states never change again, so a refund can only ever happen once. */
export function canMoveRedemption(from, to) {
  return (REDEMPTION_NEXT[from] ?? []).includes(to);
}
```

`fulfilled` sets `fulfilledAt` and, for everything except `electricity_bill` and
`tree_donation`, a voucher code. `failed` and `cancelled` require a reason and
issue a refund under key `redeem_refund:<id>` — *"One refund per redemption,
ever"* — then best-effort return the stock unit.

**`configSet`** validates through `CONFIG_SPEC`, refuses an unknown key, returns
`{changed: false}` when the value is unchanged, and audits the before and after.
`configList` returns only keys present in `CONFIG_SPEC`, each with its public
spec (type, min, max, options, label) but **not** the internal regex pattern.

<!--pagebreak-->

# Part V — Data reference

## 32. Database schema — database `dhara`

All 23 collections, as declared in `scripts/schema.mjs`. Legend for the Flags
column: **R** required, **D** has a default, **U** part of a unique index.

### 32.1 `profiles` — User Profiles · `SERVER_ONLY`

Document ID is the Appwrite user ID.

| Attribute | Type | Flags | Notes |
| --- | --- | --- | --- |
| `userId` | string(64) | R, U | Same as the document ID |
| `name` | string(128) | R | Fulltext indexed |
| `email` | email | R | |
| `phone` | string(24) | | |
| `avatarFileId` | string(64) | | |
| `referralCode` | string(12) | U | 7 chars from the unambiguous alphabet |
| `referredBy` | string(64) | | The inviter's user ID |
| `creditsAvailable` | integer | R, D 0, min 0 | Cache of the ledger |
| `creditsLifetime` | integer | R, D 0, min 0 | Leaderboard score |
| `creditsPending` | integer | R, D 0, min 0 | |
| `creditsSpent` | integer | R, D 0, min 0 | |
| `xp` | integer | R, D 0, min 0 | 1 per credit earned |
| `level` | integer | R, D 1, min 1 | Derived from `xp` |
| `treesPlanted` | integer | R, D 0, min 0 | |
| `treesAlive` | integer | R, D 0, min 0 | |
| `bottlesReturned` | integer | R, D 0, min 0 | |
| `co2OffsetGrams` | integer | R, D 0, min 0 | Estimate, not a measurement |
| `streakCount` | integer | R, D 0, min 0 | |
| `longestStreak` | integer | R, D 0, min 0 | |
| `lastVerifyAt` | datetime | | Drives streak arithmetic |
| `trustScore` | integer | R, D **100**, 0–100 | Below 40 routes to review |
| `isBanned` | boolean | R, D false | |
| `banReason` | string(256) | | |
| `electricityVerified` | boolean | R, D false | |
| `primaryConsumerNo` | string(40) | | |
| `deviceFingerprint` | string(128) | | **Never sent to the panel** |
| `fcmToken` | string(256) | | **Never sent to the panel** |
| `lastActiveAt` | datetime | | Touched by every award |

Indexes: `idx_userId` (unique), `idx_referralCode` (unique), `idx_lifetime`
(`creditsLifetime` DESC), `idx_level_xp` (`level`, `xp` both DESC),
`idx_name_search` (fulltext on `name`).

### 32.2 `trees` — Trees · `SERVER_ONLY`

| Attribute | Type | Flags | Notes |
| --- | --- | --- | --- |
| `ownerId` | string(64) | R | |
| `speciesCode` | string(48) | R | |
| `speciesName` | string(96) | | Denormalised |
| `nickname` | string(64) | | |
| `lat` | float | R, −90 to 90 | |
| `lng` | float | R, −180 to 180 | |
| `geohash` | string(16) | R | Precision 9 |
| `accuracyM` | float | R, 0–10000 | |
| `addressLabel` | string(256) | | Cosmetic, never trusted |
| `altitudeM` | float | D 0, −1000 to 10000 | Audit only |
| `altitudeAccuracyM` | float | D 0, 0–10000 | Audit only |
| `headingDeg` | float | D 0, 0–360 | Audit only |
| `speedMps` | float | D 0, 0–1000 | Audit only |
| `fixCapturedAt` | datetime | | Device clock — a claim, not a fact |
| `plantPhotoFileId` | string(64) | R | |
| `plantPhash` | string(32) | | |
| `plantedAt` | datetime | R | **Server** time, authoritative |
| `status` | enum | R, D `pending_review` | 6 values |
| `rejectReason` | string(256) | | |
| `verificationCount` | integer | R, D 0 | Vesting numerator |
| `consecutiveMisses` | integer | R, D 0 | |
| `heightCm` | integer | R, D 0 | |
| `creditsVested` | integer | R, D 0 | |
| `creditsPending` | integer | R, D 0 | |
| `vestingMonths` | integer | R, D 12, min 1 | Snapshot at planting |
| `nextVerifyAfter` | datetime | | Window opens |
| `verifyWindowEnd` | datetime | | Window closes |
| `lastVerifiedAt` | datetime | | |
| `mockLocationDetected` | boolean | R, D false | |
| `deviceIntegrityOk` | boolean | R, D true | |
| `markerCode` | string(32) | U | `DT-XXXXXXXX` |
| `aiVerdict` | string(1024) | | `summarise(verdict)` |
| `aiConfidence` | float | D 0, 0–1 | |
| `aiModel` | string(64) | | |

`status` values: `pending_review`, `alive`, `at_risk`, `missed`, `dead`,
`rejected`.

Indexes: `idx_owner`, `idx_owner_status`, `idx_geohash`, `idx_status_next`
(`status`, `nextVerifyAfter`), `idx_phash`, `idx_marker` (unique).

The schema explains why the GPS detail columns are optional with defaults: they
were added to a collection that already held rows, and *"a required attribute
would have no value to give those."* Bounds are loose on purpose, because *"A
device that reports a strange altitude should not fail an otherwise valid
plant."*

### 32.3 `tree_verifications` — Tree Verifications · `SERVER_ONLY`

| Attribute | Type | Flags |
| --- | --- | --- |
| `treeId` | string(64) | R, U with `monthKey` |
| `userId` | string(64) | R |
| `monthKey` | string(7) | R, U with `treeId` |
| `photoFileId` | string(64) | R |
| `phash` | string(32) | |
| `lat` | float | R, −90 to 90 |
| `lng` | float | R, −180 to 180 |
| `accuracyM` | float | R, 0–10000 |
| `distanceM` | float | R, 0–100000 |
| `labels` | string(1024) | JSON array from ML Kit |
| `plantConfidence` | float | R, D 0, 0–1 |
| `heightCm` | integer | R, D 0 |
| `status` | enum | R, D `manual_review` |
| `rejectReason` | string(256) | |
| `creditsAwarded` | integer | R, D 0 |
| `mockLocationDetected` | boolean | R, D false |
| `deviceIntegrityOk` | boolean | R, D true |
| `phashDistanceToNearest` | integer | R, D **64** |
| `aiVerdict` | string(1024) | |
| `aiConfidence` | float | D 0, 0–1 |
| `aiModel` | string(64) | |
| `verifiedAt` | datetime | R |

`status` values: `approved`, `rejected`, `manual_review`.

Indexes: **`idx_tree_month` (unique on `treeId` + `monthKey`)** — the
exactly-once-per-month guarantee; `idx_user`, `idx_user_verifiedAt`,
`idx_status`, `idx_phash`.

### 32.4 `species` — Tree Species · `CATALOG`

| Attribute | Type | Flags |
| --- | --- | --- |
| `code` | string(48) | R, U |
| `name` | string(96) | R |
| `scientificName` | string(128) | |
| `emoji` | string(8) | |
| `co2PerYearGrams` | integer | R, D 0 |
| `creditsPerVerification` | integer | R, D **10** |
| `matureHeightCm` | integer | R, D 0 |
| `careTip` | string(512) | |
| `isActive` | boolean | R, D true |
| `sortOrder` | integer | R, D 100 |

Indexes: `idx_code` (unique), `idx_active_sort`.

Note the species document ID equals the species code, since `loadSpecies` uses
`getDocument(DB, COL.species, code)`.

### 32.5 `items` — Tracked Items · `PUBLIC_READ`

| Attribute | Type | Flags |
| --- | --- | --- |
| `code` | string(64) | R, U |
| `productType` | enum | R, D `pet_bottle` |
| `productName` | string(96) | |
| `sizeMl` | integer | R, D 0 |
| `brandName` | string(96) | |
| `factoryId` | string(64) | R |
| `batchId` | string(64) | |
| `state` | enum | R, D `at_factory` |
| `holderId` | string(64) | R |
| `holderRole` | enum | R, D `factory` |
| `cycleCount` | integer | R, D 0 |
| `creditValue` | integer | R, D **2** |
| `transferCount` | integer | R, D 0 |
| `lastTransferAt` | datetime | |
| `rewardClaimedThisCycle` | boolean | R, D false |
| `isVoid` | boolean | R, D false |

`productType`: `pet_bottle`, `glass_bottle`, `aluminium_can`, `tetra_carton`,
`ewaste`, `other`. `state`: the nine custody states. `holderRole`: `factory`,
`wholesaler`, `retailer`, `consumer`.

Indexes: `idx_code` (unique), `idx_holder`, `idx_holder_state`, `idx_state`,
`idx_factory_batch`.

### 32.6 `custody_events` — Custody Events · `SERVER_ONLY`

`itemId` R, `code` R, `fromId` R, `toId` R, `fromRole` enum R (D `factory`),
`toRole` enum R (D `consumer`), `fromState` string(32) R, `toState` string(32) R,
`direction` enum R (`forward` / `return` / `recycle`, D `forward`), `lat` float,
`lng` float, `distanceM` float R D 0, `transferToken` string(64),
`creditsAwarded` integer R D 0, `cycleCount` integer R D 0, `occurredAt`
datetime R.

Indexes: `idx_item`, `idx_item_time`, `idx_from`, `idx_to`, `idx_token`.

Each row is readable by **both** parties to the transfer.

### 32.7 `transfer_tokens` — Transfer Handshake Tokens · `SERVER_ONLY`

`token` string(64) R U, `issuerId` string(64) R, `issuerRole` enum R (D
`retailer`), `itemIds` string(**4096**) R, `itemCount` integer R D 0, `intent`
enum R (D `forward`), `lat` float, `lng` float, `expiresAt` datetime R,
`consumed` boolean R D false, `consumedBy` string(64), `consumedAt` datetime.

Indexes: `idx_token` (unique), `idx_issuer`, `idx_expires`.

The 4096-character `itemIds` field is what caps a batch at 100 items (§25.4).

### 32.8 `credit_ledger` — Credit Ledger · `SERVER_ONLY`

The system's source of truth for all credit movement.

| Attribute | Type | Flags |
| --- | --- | --- |
| `userId` | string(64) | R |
| `delta` | integer | R (may be negative) |
| `balanceAfter` | integer | R, D 0 |
| `source` | enum | R, D `tree_verify` |
| `refId` | string(64) | |
| `idempotencyKey` | string(128) | R, **U** |
| `note` | string(256) | |
| `occurredAt` | datetime | R |

`source` values (10): `tree_plant`, `tree_verify`, `tree_vesting`,
`bottle_return`, `referral`, `streak_bonus`, `badge_bonus`, `redemption`,
`reversal`, `admin_adjustment`.

Indexes: **`idx_idem` (unique on `idempotencyKey`)** — the mutex the whole
exactly-once design rests on; `idx_user_time`, `idx_user_source`, `idx_ref`.

### 32.9 `rewards` — Reward Catalog · `CATALOG`

`title` string(128) R, `subtitle` string(256), `description` string(1024), `type`
enum R (D `electricity_bill`), `creditsCost` integer R D 100 min 1,
`faceValueInr` integer R D 0, `partner` string(96), `emoji` string(8),
`imageFileId` string(64), `termsUrl` string(512), `stockRemaining` integer R D 0,
`minLevel` integer R D 1 min 1, `requiresElectricityAccount` boolean R D false,
`isActive` boolean R D true, `sortOrder` integer R D 100.

`type` values (7): `electricity_bill`, `movie_voucher`, `mobile_recharge`,
`shopping_voucher`, `metro_pass`, `tree_donation`, `cash_transfer`.

Indexes: `idx_active_sort`, `idx_type`, `idx_cost`.

### 32.10 `redemptions` — Redemptions · `SERVER_ONLY`

`userId` R, `rewardId` R, `rewardTitle` string(128) R, `type` enum R,
`creditsSpent` integer R D 0, `faceValueInr` integer R D 0, `status` enum R (D
`pending`), `payload` string(2048), `voucherCode` string(128), `failureReason`
string(256), `idempotencyKey` string(128) R **U**, `requestedAt` datetime R,
`fulfilledAt` datetime.

`status` values: `pending`, `processing`, `fulfilled`, `failed`, `cancelled`.

Indexes: `idx_idem` (unique), `idx_user_time`, `idx_status`.

### 32.11 `electricity_accounts` — Electricity Accounts · `SERVER_ONLY`

`userId` R, `consumerNo` string(40) R **U**, `provider` string(96) R,
`providerCode` string(24) R, `stateName` string(64), `holderName` string(128),
`billFileId` string(64), `ocrExcerpt` string(2048), `ocrMatchScore` float R D 0
(0–1), `status` enum R (D `pending_review`), `method` enum R (D `ocr`),
`rejectReason` string(256), `isPrimary` boolean R D true, `submittedAt` datetime
R, `verifiedAt` datetime.

`status`: `pending_review`, `verified`, `rejected`. `method`: `ocr`,
`manual_review`, `api` — the third anticipating a real discom integration.

Indexes: **`idx_consumer` (unique)** — one consumer number across the whole
system; `idx_user`, `idx_status`.

### 32.12 `leaderboard` — Leaderboard Snapshots · `CATALOG`

`period` string(16) R, `userId` R, `name` string(128) R, `avatarFileId`
string(64), `rank` integer R D 0, `score` integer R D 0, `treesAlive` integer R D
0, `bottlesReturned` integer R D 0, `level` integer R D 1, `streakCount` integer
R D 0, `regionCode` string(32), `computedAt` datetime R.

Indexes: `idx_period_user` (unique), `idx_period_rank`, `idx_period_score`,
`idx_region`.

This collection exists purely so ranking can be published without exposing
`profiles`.

### 32.13 `badges` — Badge Catalog · `CATALOG`

`code` string(48) R U, `title` string(96) R, `description` string(256), `emoji`
string(8), `tier` enum R (D `bronze`), `metric` enum R (D `trees_planted`),
`threshold` integer R D 1 min 1, `bonusCredits` integer R D 0, `isActive`
boolean R D true, `sortOrder` integer R D 100.

`tier`: `bronze`, `silver`, `gold`, `platinum`. `metric` (7): `trees_planted`,
`trees_alive`, `verifications`, `bottles_returned`, `streak`, `credits_lifetime`,
`referrals`.

Indexes: `idx_code` (unique), `idx_metric`.

### 32.14 `user_badges` — Earned Badges · `SERVER_ONLY`

`userId` R, `badgeCode` string(48) R, `badgeTitle` string(96) R, `emoji`
string(8), `tier` enum R D `bronze`, `bonusCredits` integer R D 0, `earnedAt`
datetime R.

Indexes: `idx_user_badge` (unique on `userId` + `badgeCode`), `idx_user_time`.

### 32.15 `notifications` — Notifications · `SERVER_ONLY`

`userId` R, `title` string(128) R, `body` string(512) R, `type` enum R (D
`system`), `refId` string(64), `deepLink` string(256), `isRead` boolean R D
false, `createdAt` datetime R.

`type` values (7): `verify_due`, `verify_result`, `credits`, `badge`,
`redemption`, `custody`, `system`.

Indexes: `idx_user_time`, `idx_user_unread`.

Rows are created with read **and update** permission for the owner, so a member
can mark one read. Note the client does not currently read this collection
(`notifications` is absent from `Col`).

### 32.16 `photo_hashes` — Photo Perceptual Hashes · `SERVER_ONLY`

`phash` string(32) R, `phashPrefix` string(8) R, `userId` R, `refType` enum R (D
`tree_verify`), `refId` string(64) R, `fileId` string(64), `createdAt` datetime
R.

`refType`: `tree_plant`, `tree_verify`, `bill`.

Indexes: `idx_prefix`, `idx_phash`, `idx_user`, `idx_ref`.

`idx_prefix` is what makes duplicate detection a bounded query.

### 32.17 `fraud_flags` — Fraud Flags · `SERVER_ONLY`

`userId` R, `kind` enum R (D `manual_report`), `severity` enum R (D `low`),
`detail` string(1024), `refType` string(32), `refId` string(64),
`trustScoreDelta` integer R D 0, `resolved` boolean R D false, `resolution`
string(256), `createdAt` datetime R.

`kind` values (11): `mock_location`, `duplicate_photo`, `not_a_plant`,
`out_of_radius`, `poor_gps_accuracy`, `integrity_failed`, `velocity_abuse`,
`self_transfer`, `token_expired`, `duplicate_consumer_no`, `manual_report`.

`severity`: `low`, `medium`, `high`, `critical`.

Indexes: `idx_user_time`, `idx_kind`, `idx_unresolved`.

A platform constraint documented in `tree.js` is worth repeating here, because it
explains an otherwise odd mapping: an AI screen-photo rejection is filed under
`manual_report` rather than a dedicated kind, since *"Appwrite cannot widen an
enum attribute in place, so a new `kind` here would fail to write on any project
provisioned before this change."*

### 32.18 `feedback` — User Feedback · `SERVER_ONLY`

`userId` R, `category` enum R (D `other`), `message` string(2000) R,
`screenshotFileId` string(64), `refType` string(32), `refId` string(64),
`appVersion` string(32), `platform` string(16), `deviceModel` string(96),
`status` enum R (D `open`), `adminReply` string(1000), `createdAt` datetime R.

`category`: `bug`, `idea`, `reward_request`, `verification_dispute`, `other`.
`status`: `open`, `triaged`, `answered`, `closed`.

Indexes: `idx_user_time`, `idx_status`, `idx_category`.

### 32.19 `ai_inspections` — AI Inspections · `SERVER_ONLY`

`userId` R, `refType` string(32), `refId` string(64), `fileId` string(64),
`provider` string(32), `model` string(96), `latencyMs` integer D 0, `attempts`
integer D 0, `status` string(16), `error` string(256), `action` string(16),
`confidence` float D 0 (0–1), `verdict` string(1024), `createdAt` datetime R.

`status` is `ok` / `skipped` / `unavailable`; `action` is `approve` / `review` /
`reject`.

Indexes: `idx_user_time`, `idx_action`, `idx_status`, `idx_time`.

### 32.20 `admin_actions` — Admin Actions · `SERVER_ONLY`

`adminId` string(64) R, `adminEmail` string(128), `action` string(48) R,
`targetType` string(32), `targetId` string(64), `detail` string(1024),
`createdAt` datetime R.

Indexes: `idx_time` (DESC), `idx_admin_time`, `idx_target`.

Append-only: *"every write an admin makes through the panel leaves a row here, so
'who approved that tree?' always has an answer."*

### 32.21 `footprints` — Carbon Footprints · `SERVER_ONLY`

`userId` R, `monthKey` string(7) R, `householdSize` integer D 1 (1–20), `inputs`
string(2000), `monthKg` float R (0–1000000), `yearKg` float R (0–12000000),
`electricityKg` float D 0, `cookingKg` float D 0, `transportKg` float D 0,
`airKg` float D 0, `factorsVersion` string(16) R, `createdAt` datetime,
`updatedAt` datetime R.

Indexes: `idx_user_month` (unique), `idx_month`, `idx_user_time`.

### 32.22 `app_config` — App Config · `CATALOG`

`key` string(64) R U, `value` string(1024) R, `valueType` enum R (D `int`),
`description` string(256). Index: `idx_key` (unique).

Readable by every signed-in user. The values are tuning parameters, not secrets.

### 32.23 `partner_roles` — Partner Roles · `SERVER_ONLY`

`userId` R, `role` enum R (D `retailer`), `orgName` string(128) R, `gstin`
string(24), `addressLabel` string(256), `lat` float, `lng` float, `status` enum R
(D `pending`), `createdAt` datetime R.

`role`: `factory`, `wholesaler`, `retailer` — note **no** `consumer`, which is
the implicit default for everyone without a row. `status`: `pending`,
`approved`, `suspended`.

Indexes: `idx_user_role` (unique), `idx_role_status`.

No route in this codebase creates or approves a partner role; rows must be added
through the Appwrite console or a script. See §40.2.

## 33. Storage buckets

| Bucket | Max size | Extensions | Permissions | fileSecurity | Encrypted | Antivirus |
| --- | --- | --- | --- | --- | --- | --- |
| `tree_photos` | 12 MB | jpg, jpeg, png, webp, heic | `create(users)` | yes | **yes** | yes |
| `bill_docs` | 12 MB | jpg, jpeg, png, webp, **pdf**, heic | `create(users)` | yes | **yes** | yes |
| `avatars` | 5 MB | jpg, jpeg, png, webp | `create(users)`, `read(users)` | yes | no | yes |
| `feedback_media` | 8 MB | jpg, jpeg, png, webp | `create(users)` | yes | no | yes |
| `reward_images` | 5 MB | jpg, jpeg, png, webp, **svg** | `read(users)` | **no** | no | yes |

All five use gzip compression.

The pattern: members may **create** but not **read** at bucket level in
`tree_photos`, `bill_docs` and `feedback_media`. Read access comes from the
per-file grant `Permission.read(Role.user(userId))` that `MediaService.upload`
attaches. The two buckets holding evidence (`tree_photos`) and documents
containing personal data (`bill_docs`) are the two with encryption enabled.
`reward_images` is the only bucket with `fileSecurity: false`, because its
contents are catalogue artwork meant for everyone, and the only one that allows
SVG.

<!--pagebreak-->

## 34. `app_config` — complete reference

All 29 seeded keys from `CONFIG_SEED` in `scripts/schema.mjs`. The "Panel" column
shows whether `CONFIG_SPEC` permits an administrator to change it, and the range
it enforces.

### 34.1 Tree rules

| Key | Type | Default | Panel | Description |
| --- | --- | --- | --- | --- |
| `tree.verify_radius_m` | int | **30** | yes, 5–500 | User must stand within this many metres of the tree |
| `tree.min_spacing_m` | int | **3** | yes, 0–50 | Two distinct trees must be at least this far apart |
| `tree.max_gps_accuracy_m` | int | **20** | yes, 5–100 | Reject GPS fixes worse than this |
| `tree.plant_credits` | int | **5** | yes, 0–100 | Credits granted at planting |
| `tree.credits_per_verification` | int | **10** | yes, 0–100 | Credits per approved monthly check-in |
| `tree.vesting_months` | int | **12** | yes, 1–36 | Monthly verifications before a tree fully vests |
| `tree.plant_confidence_min` | float | **0.55** | yes, 0–1 | Minimum ML Kit plant-label confidence |
| `tree.verify_window_days` | int | **7** | yes, 1–30 | Days the monthly verification window stays open |
| `tree.grace_misses` | int | **2** | yes, 0–12 | Consecutive misses before a tree is escalated to `missed`. Never marks a tree dead. |
| `tree.late_grace_days` | int | **7** | yes, 0–60 | Days after the window closes that a check-in still counts in full and no miss is recorded |
| `tree.recovery_max_months` | int | **24** | yes, 1–120 | Longest gap, in missed periods, still recoverable in the app |
| `tree.recovery_requires_strong_identity` | bool | **true** | yes | A recovery auto-approves only on a `strong` photo match |
| `vision.identity_enabled` | bool | **true** | yes | Compare each check-in photo against the original planting photo |
| `vision.identity_confidence_min` | float | **0.6** | yes, 0–1 | Below this identity confidence a submission is held for review |
| `vision.identity_hard_reject` | bool | **false** | yes | Let a confident "different tree" verdict reject outright |
| `vision.identity_uncertain_action` | enum | **review** | yes | What an `UNCERTAIN` match does on a routine check-in. A recovery always reviews. |
| `tree.register_credits` | int | **0** | yes, 0–100 | Credits for registering a tree that was already growing. Zero by design. |
| `tree.duplicate_radius_m` | int | **25** | yes, 0–200 | How far around a registration to look for a tree already on the books |
| `tree.register_require_angles` | int | **2** | yes, 1–6 | Baseline photographs required to register an existing tree |

### 34.2 Fraud thresholds

| Key | Type | Default | Panel | Description |
| --- | --- | --- | --- | --- |
| `fraud.phash_hamming_threshold` | int | **8** | yes, 0–32 | Below this Hamming distance photos count as duplicates |
| `fraud.trust_score_block_below` | int | **40** | yes, 0–100 | Auto-route to manual review below this trust score |

### 34.3 Server-side vision

| Key | Type | Default | Panel | Description |
| --- | --- | --- | --- | --- |
| `vision.ai_enabled` | bool | **true** | yes | Send tree photos to the server-side vision model |
| `vision.ai_confidence_min` | float | **0.6** | yes, 0–1 | Below this AI confidence a submission is held for review |
| `vision.ai_hard_reject` | bool | **true** | yes | Let the AI reject outright when it is confident the photo is fake |
| `vision.model` | string | `nvidia/nemotron-3.5-super-vl:free` | yes, pattern | OpenRouter vision model used to verify tree photos |
| `vision.on_unavailable` | string | **approve** | yes, enum | When the model cannot answer: `approve` or `review` |
| `vision.timeout_ms` | int | **12000** | yes, 1000–60000 | Give up on the vision model after this long and fall back |

The model pattern is `^[A-Za-z0-9._:\/-]{3,96}$`, and the panel never sees the
regex itself — `publicSpec` strips it.

### 34.4 Packaging return

| Key | Type | Default | Panel | Description |
| --- | --- | --- | --- | --- |
| `bottle.credits_pet_bottle` | int | **2** | **no** | Credits for returning a PET bottle |
| `bottle.credits_glass_bottle` | int | **3** | **no** | Credits for returning a glass bottle |
| `bottle.credits_aluminium_can` | int | **3** | **no** | Credits for returning an aluminium can |
| `bottle.credits_tetra_carton` | int | **2** | **no** | Credits for returning a tetra carton |
| `bottle.transfer_token_ttl_s` | int | **90** | **no** | Handshake token lifetime in seconds |
| `bottle.max_transfer_distance_m` | int | **150** | **no** | Max distance between two parties during handover |
| `bottle.max_batch_size` | int | **250** | **no** | Max items in one bulk transfer (effectively capped at 100) |

### 34.5 Redemption

| Key | Type | Default | Panel | Description |
| --- | --- | --- | --- | --- |
| `redeem.min_credits` | int | **50** | yes, 1–10000 | Minimum credits per redemption |
| `redeem.daily_credit_cap` | int | **500** | yes, 1–100000 | Max credits redeemable per user per day |
| `redeem.require_electricity_verified` | bool | **true** | yes | Bill offsets need a verified consumer number |

### 34.6 Experience

| Key | Type | Default | Panel | Description |
| --- | --- | --- | --- | --- |
| `xp.per_credit` | int | **1** | **no** | XP granted per credit earned |
| `xp.level_curve` | json | `[0,100,250,500,900,1500,2400,3600,5200,7200,9800]` | **no** | Cumulative XP required per level |

**20 of the 29 keys are panel-editable.** The nine that are not —
all seven `bottle.*` and both `xp.*` — can be changed only by editing the seed
and re-running it.

One discrepancy worth recording: `xp.per_credit` is seeded and documented but
`ledger.js` uses a module-level `const XP_PER_CREDIT = 1` rather than reading the
config key. Changing the seeded value would have no effect. The level curve, by
contrast, *is* read from config.

## 35. Species catalogue

Eleven species from `SPECIES_SEED`. The CO₂ figure is for a **mature** tree.
`creditsPerVerification` overrides the global default of 10 per check-in.

| Code | Name | Scientific name | CO₂/yr (g) | Credits per check-in | Mature height (cm) |
| --- | --- | --- | --- | --- | --- |
| `neem` | Neem | *Azadirachta indica* | 21000 | 12 | 1800 |
| `peepal` | Peepal | *Ficus religiosa* | 27000 | **14** | 3000 |
| `banyan` | Banyan | *Ficus benghalensis* | **29000** | **14** | 3000 |
| `mango` | Mango | *Mangifera indica* | 20000 | 12 | 2000 |
| `guava` | Guava | *Psidium guajava* | 15000 | 10 | 800 |
| `gulmohar` | Gulmohar | *Delonix regia* | 18000 | 11 | 1200 |
| `ashoka` | Ashoka | *Saraca asoca* | 14000 | 10 | 900 |
| `jamun` | Jamun | *Syzygium cumini* | 22000 | 12 | 2000 |
| `bamboo` | Bamboo | *Bambusa vulgaris* | **30000** | 13 | 1500 |
| `coconut` | Coconut | *Cocos nucifera* | 16000 | 11 | 2500 |
| `other` | Other | — | 15000 | **8** | 1000 |

Care tips, shown on the tree detail screen:

| Species | Care tip |
| --- | --- |
| Neem | Hardy and drought tolerant. Water twice a week for the first year. |
| Peepal | Needs open space. Keep roots clear of walls and pipes. |
| Banyan | Very wide canopy. Plant far from buildings. |
| Mango | Full sun. Mulch the base to hold moisture. |
| Guava | Prune yearly to keep it bushy and fruiting. |
| Gulmohar | Fast growing shade tree. Stake it for the first season. |
| Ashoka | Prefers partial shade and steady moisture. |
| Jamun | Deep watering monthly once established. |
| Bamboo | Grows fast. Contain the rhizomes so it does not spread. |
| Coconut | Sandy soil and plenty of sun. Water weekly. |
| Other | Log the species name in the nickname field. |

The `other` entry pays the least (8 per check-in) and is excluded from the
average-CO₂ calculation in `tree_co2.dart`, because it is a placeholder rather
than a species.

## 36. Reward catalogue

Eight rewards from `REWARDS_SEED`.

| Title | Type | Credits | Face value | Min level | Needs verified bill | Stock | Partner |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Electricity Bill Credit ₹50 | `electricity_bill` | **250** | ₹50 | 1 | **yes** | 500 | State Discom |
| Electricity Bill Credit ₹100 | `electricity_bill` | **480** | ₹100 | 2 | **yes** | 300 | State Discom |
| Electricity Bill Credit ₹250 | `electricity_bill` | **1150** | ₹250 | 3 | **yes** | 120 | State Discom |
| Movie Ticket Voucher | `movie_voucher` | 600 | ₹200 | 2 | no | 200 | PVR INOX |
| Mobile Recharge ₹99 | `mobile_recharge` | 460 | ₹99 | 1 | no | 400 | Multi-operator |
| Shopping Voucher ₹200 | `shopping_voucher` | 900 | ₹200 | 2 | no | 150 | BigBasket |
| Metro Pass Top-up ₹100 | `metro_pass` | 470 | ₹100 | 1 | no | 250 | City Metro |
| Plant a Tree in My Name | `tree_donation` | 300 | ₹100 | 1 | no | 1000 | Dhara Foundation |

### 36.1 The implied exchange rate

Dividing credits by face value gives the effective cost of a rupee:

| Reward | Credits per ₹1 |
| --- | --- |
| Electricity ₹50 | 5.00 |
| Electricity ₹100 | 4.80 |
| Electricity ₹250 | 4.60 |
| Movie voucher | 3.00 |
| Mobile recharge ₹99 | 4.65 |
| Shopping voucher ₹200 | 4.50 |
| Metro pass ₹100 | 4.70 |
| Tree donation | 3.00 |

The electricity tiers are progressively cheaper per rupee, rewarding saving. The
movie voucher and the donation are the cheapest per rupee of stated face value.

At 10 credits per monthly check-in, one tree kept alive for a year yields
5 + 120 + 120 (the 3-, 6- and 12-month streak bonuses, if it is the member's only
streak driver) — see §38 for the full worked economy.

## 37. Badge catalogue

Fifteen badges from `BADGES_SEED`.

| Code | Title | Tier | Metric | Threshold | Bonus credits |
| --- | --- | --- | --- | --- | --- |
| `first_sapling` | First Sapling | bronze | `trees_planted` | 1 | 10 |
| `grove_keeper` | Grove Keeper | silver | `trees_alive` | 5 | 40 |
| `forest_maker` | Forest Maker | gold | `trees_alive` | 25 | 200 |
| `canopy_legend` | Canopy Legend | **platinum** | `trees_alive` | 100 | **1000** |
| `caretaker` | Caretaker | bronze | `verifications` | 10 | 25 |
| `devoted` | Devoted | silver | `verifications` | 50 | 120 |
| `bottle_saver` | Bottle Saver | bronze | `bottles_returned` | 10 | 20 |
| `waste_warrior` | Waste Warrior | silver | `bottles_returned` | 100 | 150 |
| `circular_hero` | Circular Hero | gold | `bottles_returned` | 500 | 600 |
| `streak_3` | On a Roll | bronze | `streak` | 3 | 30 |
| `streak_6` | Half Year Strong | silver | `streak` | 6 | 80 |
| `streak_12` | Year of Green | gold | `streak` | 12 | 250 |
| `credits_500` | Green Saver | bronze | `credits_lifetime` | 500 | 25 |
| `credits_5000` | Green Tycoon | gold | `credits_lifetime` | 5000 | 300 |
| `referrer_5` | Community Builder | silver | `referrals` | 5 | 100 |

Total bonus credits available from badges: **2950**.

Note the interaction with streaks: reaching a 3-month streak pays both the
streak bonus (30) and the `streak_3` badge (30), for 60 credits.

## 38. The credit economy in one table

| Event | Credits | Source | Idempotency key | Configurable |
| --- | --- | --- | --- | --- |
| Register a tree (clean) | **+5** | `tree_plant` | `tree_plant:<treeId>` | `tree.plant_credits` |
| Register a tree (held for review) | 0 until approved | — | — | — |
| Admin approves a held tree | **+5** | `tree_plant` | `tree_plant:<treeId>` | same |
| Monthly check-in approved | **+8 to +14** | `tree_verify` | `tree_verify:<treeId>:<monthKey>` | species, then `tree.credits_per_verification` |
| Admin approves a held check-in | same as above | `tree_verify` | `tree_verify:<treeId>:<monthKey>` | same |
| 3-month streak | **+30** | `streak_bonus` | `streak:<userId>:3` | hard-coded `streak × 10` |
| 6-month streak | **+60** | `streak_bonus` | `streak:<userId>:6` | hard-coded |
| 12-month streak | **+120** | `streak_bonus` | `streak:<userId>:12` | hard-coded |
| Return a PET bottle or tetra carton | **+2** | `bottle_return` | `bottle_return:<tokenId>` | `bottle.credits_pet_bottle`, `bottle.credits_tetra_carton` |
| Return a glass bottle or aluminium can | **+3** | `bottle_return` | `bottle_return:<tokenId>` | `bottle.credits_glass_bottle`, `bottle.credits_aluminium_can` |
| Return e-waste | **+8** (client default) | `bottle_return` | `bottle_return:<tokenId>` | no config key; falls back to 2 server-side |
| Refer a friend who joins | **+25** to the inviter | `referral` | `referral:<inviterId>:<newUserId>` | **hard-coded** |
| Unlock a badge | **+10 to +1000** | `badge_bonus` | `badge:<userId>:<badgeCode>` | `badges.bonusCredits` |
| Redeem a reward | **−cost** | `redemption` | `redeem:<userId>:<rewardId>:<minute>` | `rewards.creditsCost` |
| Redemption failed or cancelled | **+cost** | `reversal` | `redeem_refund:<redemptionId>` | — |

One discrepancy worth flagging: `ProductType.ewaste` carries
`defaultCredits: 8` in the client model, but there is no
`bottle.credits_ewaste` config key. Server-side, an e-waste item whose
`creditValue` is 0 therefore falls back to the literal default of **2**, not 8. In
practice `mint()` stamps `creditValue` from the same missing key, so minted
e-waste also gets 2. The client's 8 is only ever shown as a UI hint via
`effectiveCredits` when `creditValue` is 0.

### 38.1 A worked twelve-month example

A member plants three trees (one neem, one banyan, one guava) in month 0, checks
in on all three every month for twelve months, returns 10 PET bottles, and refers
two friends.

| Line | Calculation | Credits |
| --- | --- | --- |
| Planting | 3 trees × 5 | 15 |
| Neem check-ins | 12 × 12 | 144 |
| Banyan check-ins | 12 × 14 | 168 |
| Guava check-ins | 12 × 10 | 120 |
| Streak bonuses | 30 + 60 + 120 | 210 |
| Bottles | 10 × 2 | 20 |
| Referrals | 2 × 25 | 50 |
| `first_sapling` badge | trees_planted ≥ 1 | 10 |
| `caretaker` badge | verifications ≥ 10 | 25 |
| `devoted` badge | verifications = 36 ≥ 50? **no** | 0 |
| `bottle_saver` badge | bottles ≥ 10 | 20 |
| `streak_3`, `streak_6`, `streak_12` badges | 30 + 80 + 250 | 360 |
| `credits_500` badge | lifetime ≥ 500 | 25 |
| **Total** | | **1167** |

At 4.6–5.0 credits per rupee, that is roughly ₹235–250 of electricity bill
offset for a year of sustained participation across three trees. The streak
mechanism is worth noting: 570 of the 1167 credits (49 %) come from streaks and
streak badges, so continuity is rewarded far more heavily than volume.

<!--pagebreak-->

## 39. Error code catalogue

Every `Rejected` code the server can return. The client shows `message`
verbatim.

### 39.1 Authentication and authorisation

| Code | Meaning |
| --- | --- |
| `unauthenticated` | Missing, forged or expired JWT |
| `forbidden` | Not an administrator (`/admin/*` only) |
| `server_misconfigured` | `APPWRITE_API_KEY` absent |
| `account_suspended` | `profiles.isBanned` is true |
| `not_found` | Unknown route, or a target document that no longer exists |

### 39.2 Tree planting and verification

| Code | Meaning |
| --- | --- |
| `missing_photo` | No `photoFileId` supplied |
| `no_location` | Coordinates non-finite or exactly (0, 0) |
| `mock_location` | Device reported a spoofed fix — flagged `critical`, trust −25 |
| `poor_gps_accuracy` | Accuracy worse than `tree.max_gps_accuracy_m` |
| `duplicate_photo` | pHash within `fraud.phash_hamming_threshold` of a prior photo |
| `ai_screen_photo` | The model is confident this is a photo of a screen |
| `ai_not_a_plant` | The model is confident there is no plant in frame |
| `too_close` | Another tree within `tree.min_spacing_m` |
| `missing_tree` | No `treeId` supplied |
| `tree_not_found` | Tree no longer exists |
| `not_your_tree` | Owner does not match the JWT user — flagged `high`, trust −20 |
| `tree_closed` | Tree is `dead` or `rejected` |
| `tree_in_review` | Tree is still `pending_review` |
| `already_verified` | A check-in for this tree and month already counted |
| `window_not_open` | Before `nextVerifyAfter`; `details.opensAt` given |
| `recovery_window_passed` | More missed periods than `tree.recovery_max_months`; needs a person |
| `need_more_angles` | Fewer baseline photographs than `tree.register_require_angles`; `details.have` and `details.need` given |
| `tree_already_registered` | A tree at this spot was judged the same tree; `details.distanceM` given |
| `identity_different_tree` | The photo comparison positively contradicts the original, and `vision.identity_hard_reject` is on |
| `out_of_radius` | Further than `tree.verify_radius_m`; `details` gives distance and radius |

### 39.3 Custody chain

| Code | Meaning |
| --- | --- |
| `no_items` | Empty code list |
| `batch_too_large` | More than the effective batch cap (100) |
| `no_transferable_items` | Nothing in the batch could move; `details.rejected` lists why |
| `missing_token` | No token supplied |
| `invalid_token` | Token not found |
| `token_used` | Token already consumed |
| `token_expired` | Past `expiresAt` — flagged `low` |
| `token_race` | Lost the burn race to a concurrent claim |
| `self_transfer` | Issuer and claimer are the same user — flagged `high`, trust −20 |
| `corrupt_token` | `itemIds` would not parse |
| `empty_token` | Token references no items |
| `too_far_apart` | Parties beyond `bottle.max_transfer_distance_m` — flagged `medium` |
| `nothing_moved` | Every item was skipped; `details.skipped` lists why |
| `missing_code` | No code supplied to lookup |
| `unknown_item` | Code is not a registered item |
| `not_a_factory` | `/item/mint` called without an approved factory role |

### 39.4 Redemption and electricity

| Code | Meaning |
| --- | --- |
| `missing_reward` | No `rewardId` |
| `reward_not_found` | Reward no longer offered |
| `reward_inactive` | `isActive` false |
| `out_of_stock` | `stockRemaining` is 0 |
| `below_minimum` | Cost under `redeem.min_credits` |
| `level_locked` | Member level below `reward.minLevel` |
| `insufficient_credits` | Ledger balance too low; `details` gives available and required |
| `electricity_not_verified` | Bill offset without a verified consumer number |
| `daily_cap_reached` | Would exceed `redeem.daily_credit_cap`; `details` gives spent and cap |
| `duplicate_request` | Same user, reward and minute |
| `missing_consumer_no` | No consumer number |
| `invalid_consumer_no` | Fails `^[A-Z0-9-]{6,20}$` |
| `missing_provider` | No provider selected |
| `missing_bill` | No bill photo |
| `consumer_no_taken` | Already linked to another account — flagged `high`, trust −15 |

### 39.5 Footprint and feedback

| Code | Meaning |
| --- | --- |
| `invalid_input` | A field is not a number, not whole, or outside its limit |
| `nothing_entered` | No activity supplied |
| `invalid_month` | Malformed, future, or more than 24 months back |
| `invalid_category` | Not one of the five feedback categories |
| `message_too_short` | Under 10 characters |
| `too_many_submissions` | More than 5 feedback notes in 24 hours |

### 39.6 Admin and internal

| Code | Meaning |
| --- | --- |
| `bad_request` | Unknown list, filter, config key, or an invalid enum value |
| `already_decided` | The document has already left its waiting state |
| `reason_required` | A rejection or resolution reason under 3 characters |
| `bad_transition` | Illegal redemption status change |
| `too_large` | Photo preview over 4 MB |
| `unsupported` | File type cannot be previewed |
| `missing_idempotency_key` | Internal fault surfaced as "Internal error." |
| `invalid_delta` | Non-integer or non-positive credit movement |
| `profile_create_failed` | Bootstrap exhausted its retries |
| `server_error` | Any unexpected exception |

### 39.7 Client-originated codes

These never come from the server; `lib/core/services/api.dart` and the
controllers raise them locally.

| Code | Raised by |
| --- | --- |
| `function_error` | Empty response body — triggers the one `postIdempotent` retry |
| `bad_response` | Response was not a JSON object |
| `unknown` | `ok: false` with an unparseable error object |
| `not_signed_in` | A controller action with no current user ID |

<!--pagebreak-->

# Part VI — Operations

## 40. Environment and secrets

### 40.1 Root `.env.example`

The file is itself a security document, labelling each value by trust level:

```bash
# Safe to expose: shipped in the Flutter app by design.
APPWRITE_ENDPOINT=https://sgp.cloud.appwrite.io/v1
APPWRITE_PROJECT_ID=6aa42571001d94653e55

# SERVER SECRET. Used only by provisioning scripts and Appwrite Functions.
# Must NEVER appear in Dart code, an APK, the admin site, or a commit.
# Generate at: Console -> Overview -> View API keys -> Create key
APPWRITE_API_KEY=

# SERVER SECRET. Used only by the `api` Appwrite Function for photo verification
OPENCODE_API_KEY=

# SERVER SECRET. Optional: OpenRouter, used by the vision benchmark and (if you
# pick it) by the `api` function. Never in Dart or the admin site.
# Get one at https://openrouter.ai/keys
OPENROUTER_API_KEY=
```

| Variable | Consumed by | Secret |
| --- | --- | --- |
| `APPWRITE_ENDPOINT` | Scripts; mirrored as a Dart constant | No |
| `APPWRITE_PROJECT_ID` | Scripts; mirrored as a Dart constant | No |
| `APPWRITE_API_KEY` | `provision.mjs`, `seed.mjs`, `deploy.mjs`, `make_admin.mjs`, and the `api` function as a variable | **Yes** |
| `OPENROUTER_API_KEY` | The `api` function's `inspectPhoto`, and `bench_vision.mjs` | **Yes** |
| `OPENCODE_API_KEY` | **Stale.** Documented in `.env.example` but the code no longer uses it | — |
| `APPWRITE_DATABASE_ID` | Optional override in `schema.mjs` and `context.js`; defaults to `dhara` | No |

The `OPENCODE_API_KEY` entry is residue from a previous provider. `deploy.mjs`
actively deletes it from the deployed function, alongside another retired one:

```javascript
// Providers that were removed. Left in place they would sit in the function's
// environment as dead secrets.
await removeVariable('GEMINI_API_KEY');
await removeVariable('OPENCODE_API_KEY');
```

So the deployment tooling is correct and the `.env.example` comment is simply out
of date. See §43.1.

### 40.2 `admin/.env.example`

```bash
# Public values only. This site is served to browsers, so nothing secret may go
# here — the admin panel holds no server key; every privileged call goes through
# the `api` function, which checks the signed-in user's admin label.
VITE_APPWRITE_ENDPOINT=https://sgp.cloud.appwrite.io/v1
VITE_APPWRITE_PROJECT_ID=6aa42571001d94653e55
VITE_API_FUNCTION_ID=api
```

Everything here is `VITE_`-prefixed and therefore inlined into the browser
bundle. The panel is structurally no more privileged than the mobile app; its
power comes entirely from the `admin` label on the signed-in account.

## 41. Provisioning and deployment runbook

### 41.1 First-time setup

```bash
# 1. Secrets
cp .env.example .env
#    Fill in APPWRITE_API_KEY and OPENROUTER_API_KEY

# 2. Create the database, 23 collections, every index, and 5 buckets
cd scripts && npm install && npm run provision

# 3. Write app_config, species, rewards and badges
npm run seed

# 4. Create the function in the Appwrite console first:
#    Functions -> Create, ID "api", runtime Node 22,
#    entrypoint src/main.js, execute access "Any"
npm run deploy

# 5. Grant yourself admin
node make_admin.mjs you@example.com

# 6. Build and deploy the admin panel
npm run deploy:admin

# 7. Run the app
cd .. && flutter pub get && flutter run
```

The header of `.env.example` gives the same sequence in condensed form.

### 41.2 `scripts/provision.mjs`

Idempotent by design: *"Safe to re-run: existing resources are detected and
skipped."*

- Treats HTTP 409 as success (`skip`), not failure.
- Retries transient failures — 429, 503, any 5xx, or a missing code — up to 4
  attempts with quadratic backoff (`600 × attempt²` ms).
- Polls attribute creation status, with `ATTR_PAGE = 200` and a stated reason:
  *"Well above the largest collection in schema.mjs, because the default of 25 is
  silently below it and the failure that causes is invisible."*

That last point matters operationally: Appwrite creates attributes
asynchronously, and indexes cannot be built until their attributes are
`available`.

### 41.3 `scripts/seed.mjs`

Upserts by deterministic document ID, *"so re-running updates in place."*

```javascript
/** Appwrite IDs allow a-z A-Z 0-9 . - _ and must not start with a special char. */
const toId = (raw) =>
  raw.toString().toLowerCase()
    .replace(/[^a-z0-9.\-_]+/g, '_')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, 36);
```

This is why a config key such as `tree.plant_credits` becomes the document ID
`tree.plant_credits` (dots are legal) while a reward title becomes a slug. Each
upsert tries `createDocument` and falls back to `updateDocument` on 409.

Seeded in order: 29 `app_config` rows, 11 `species`, 8 `rewards`, 15 `badges`.

### 41.4 `scripts/deploy.mjs`

1. Verifies the function exists, and prints precise console instructions if not.
2. Upserts `APPWRITE_API_KEY` and `OPENROUTER_API_KEY` as **secret** function
   variables. Appwrite has no upsert and a duplicate key is a 409, so each
   existing variable is deleted and recreated. A missing `OPENROUTER_API_KEY` is a
   warning, not an error: *"AI checks will no-op."*
3. Removes the two retired provider keys.
4. Packs the function directory with `tar --exclude=node_modules -czf`, since
   *"the `commands` step installs dependencies on the build machine."*
5. Creates the deployment with entrypoint `src/main.js` and build command
   `npm install`, activating it immediately.
6. Removes the temporary archive in a `finally` block.

### 41.5 `scripts/make_admin.mjs`

```bash
cd scripts && node make_admin.mjs you@example.com
cd scripts && node make_admin.mjs you@example.com --revoke
```

Looks the user up by email, then adds or removes `admin` from their label set.
Existing labels are preserved (it builds a `Set` from the current labels). The
account must already exist — the error message says to sign up in the app first.
Exit codes: 1 for bad usage, 2 for no such account.

### 41.6 Script inventory

| Script | npm alias | Purpose |
| --- | --- | --- |
| `provision.mjs` | `provision` | Database, collections, attributes, indexes, buckets |
| `seed.mjs` | `seed` | Config, species, rewards, badges |
| `deploy.mjs` | `deploy` | Pack and deploy the `api` function, set its variables |
| `deploy_admin.mjs` | `deploy:admin` | Build and deploy the admin site |
| `make_admin.mjs` | — | Grant or revoke the `admin` label |
| `schema.mjs` | — | Declarative schema and all seed data (no side effects) |
| `bench_vision.mjs` | — | Benchmark candidate vision models |
| `e2e_admin.mjs`, `e2e_admin_write.mjs` | — | End-to-end admin read and write checks |
| `e2e_browser.mjs` | — | Browser-level admin panel check |
| `e2e_footprint.mjs` | — | Footprint route checks |
| `e2e_report.mjs` | — | Impact report checks |
| `e2e_vision.mjs` | — | Vision pipeline check against the live provider |
| `probe.mjs`, `_probe2.mjs` | — | Appwrite API shape probes |
| `probe_otp_password.mjs` | — | Probes the OTP-then-password interaction (§12.6) |
| `probe_session_provider.mjs` | — | Session behaviour probe |
| `probe_verification.mjs` | — | Verification flow probe |

The probe scripts exist because several behaviours documented in this file —
Appwrite refusing `x-appwrite*` headers, `emailVerification` staying false after
an OTP session, `user_session_already_exists` preceding password validation —
were discovered empirically rather than from documentation.

## 42. Android build and permissions

### 42.1 Declared permissions

Each is annotated in `AndroidManifest.xml` with what needs it:

| Permission | Stated reason |
| --- | --- |
| `INTERNET` | Appwrite API calls |
| `ACCESS_NETWORK_STATE` | Appwrite API calls |
| `ACCESS_FINE_LOCATION` | *"Proof-of-presence: user must stand within 30 m of the tree. Coarse location alone cannot satisfy a 30 m radius check."* |
| `ACCESS_COARSE_LOCATION` | Same block |
| `CAMERA` | Tree photos, QR handover scanning, bill capture |
| `POST_NOTIFICATIONS` | Verification reminders |
| `VIBRATE` | Haptic feedback |

Note that no background-location permission is requested, and none is needed: the
app only ever reads a position while the member is actively using it.

### 42.2 Optional hardware

All three are `required="false"`, so the app installs on devices lacking them:
`android.hardware.camera`, `android.hardware.camera.autofocus`,
`android.hardware.location.gps`.

### 42.3 Application configuration

| Setting | Value |
| --- | --- |
| Label | `Dhara Green Credits` |
| Icon | `@mipmap/launcher_icon` |
| `enableOnBackInvokedCallback` | `true` — required for Android 14+ predictive back |
| Activity launch mode | `singleTop` |
| `windowSoftInputMode` | `adjustResize` |
| Flutter embedding | v2 |

### 42.4 ML Kit model bundling

```xml
<!-- Bundle the ML Kit label + OCR models at install time so the first
     verification does not have to wait on a model download. -->
<meta-data
    android:name="com.google.mlkit.vision.DEPENDENCIES"
    android:value="ica,ocr" />
```

`ica` is image-content analysis (labelling) and `ocr` is text recognition.
Bundling them increases APK size but removes a first-run download that would
otherwise stall a member's first check-in — exactly the moment the app can least
afford a delay.

### 42.5 Icons and splash

Configured in `pubspec.yaml` rather than by hand:

- `flutter_launcher_icons`: Android only (`ios: false`), `min_sdk_android: 23`,
  adaptive icon with a `#FFFFFF` background, `assets/brand/icon_foreground.png`
  as both foreground and monochrome layers.
- `flutter_native_splash`: `#FFFFFF`, `assets/brand/splash.png`, centred, with a
  separate Android 12+ configuration using the icon foreground. Web is disabled.

Bundled assets: `assets/brand/logo.png`, `logo_1024.png`,
`icon_foreground.png`.

### 42.6 Static analysis

`analysis_options.yaml` includes `package:flutter_lints/flutter.yaml` with no rule
overrides, and excludes `build/**` and `android/**` from analysis. The only
file-level suppression in the codebase is
`// ignore_for_file: deprecated_member_use` in `lib/data/repository.dart`, for the
documented Appwrite endpoint issue (§2.2).

## 43. Testing

### 43.1 Flutter tests — `test/`

| File | Covers |
| --- | --- |
| `air_quality_test.dart` | `AirQuality.fromOpenMeteo`, band boundaries, caching, coalescing, error paths |
| `weather_test.dart` | `Forecast.fromOpenMeteo`, time-zone-correct "today", `rainBetween`, `maxTempBetween` |
| `tree_care_cards_test.dart` | `careAdvice` across all five `CareKind` outcomes |
| `climate_cards_test.dart` | The dashboard climate widgets |
| `location_service_test.dart` | `LocationService` through the `LocationBackend` seam — permission refusal, timeout, mock detection, racing requests |
| `plant_screen_location_test.dart` | The plant screen's location behaviour |
| `tree_co2_test.dart` | `computeTreeCo2`, including the `other`-species exclusion and the unknown-species fallback |
| `growth_test.dart` | `growthPoints` filtering and `growthSummary` wording |
| `tree_map_test.dart` | Map rendering |
| `footprint_models_test.dart` | Footprint model parsing |
| `footprint_screen_test.dart` | The footprint screen against a fake `FootprintService` |
| `api_retry_test.dart` | `postIdempotent` retry behaviour |
| `widget_test.dart` | Smoke test |

Supporting directories: `test/fixtures/` and `test/support/`.

The `LocationBackend` abstraction (§15.3) and the abstract `FootprintService`
(§13.5) both exist specifically to make these tests possible without a device or
a network.

Run with:

```bash
flutter test
```

### 43.2 Server tests — colocated `*.test.js`

| File | Covers |
| --- | --- |
| `lib/vision.test.js` | `parseVerdict`, `decide`, `onUnavailable`, `unfence`, `buildPrompt` |
| `lib/footprint.test.js` | `normalizeInputs`, `computeFootprint`, `validMonthKey` — *"the tests here are the specification"* |
| `lib/report.test.js` | `cityOf`, `monthWindow`, `buildReport`, `footprintSection` privacy floor |
| `lib/inspections.test.js` | `buildInspection` field clamping |
| `lib/admin.test.js` | `isAdmin`, `requireAdmin`, `isAdminPath` |
| `routes/admin_read.test.js` | `buildListQuery` allow-list, `sanitize`, `aggregateInspections`, `sniffMime` |
| `routes/admin_write.test.js` | `canMoveRedemption`, and that every admin handler is mounted under `/admin/` |
| `routes/footprint.test.js` | `rowFor` and the save/upsert paths |
| `lib/tree_schedule.test.js` | UTC month clamping, window and grace bands, missed-period detection over gaps of one to twenty-four months, `classifyCheckIn`, and that no miss count can produce `dead` |
| `lib/missed.test.js` | Exactly-once recording under replay, ten concurrent passes, a five-month outage caught up in one pass, a partial write failure resumed by the next run, and that processing a miss moves no credit |
| `lib/identity.test.js` | `parseComparison` tolerance, the approve/review/reject gradient, the stricter recovery bar, `comparePhotos` against a mocked provider, and that the API key never reaches a log |
| `lib/schema_contract.test.js` | Runs the whole lifecycle and asserts every field written is declared in `scripts/schema.mjs`, and that no string exceeds its attribute size |
| `routes/tree.test.js` | The lifecycle on a controlled clock: registration, on-time, late and recovery check-ins, one to twelve missed months, fraud attempts, health and death handling, and that a tree is never paid twice for one calendar month |
| `routes/tasks.test.js` | The sweep's bounds, cursor, partial failures and replay safety; `authorizeTask` fail-closed behaviour; and the reminder calendar with its dedupe |
| `routes/admin_trees.test.js` | Approving a recovery pays once and closes the missed periods, closure needs a reason and is reversible, forgiveness pays nothing, and the dossier gathers the evidence |
| `routes/register.test.js` | Existing-tree registration pays nothing however many times it is run, duplicate detection in every outcome, the de-biased prompt, and that a client cannot declare its own origin or dates |
| `lib/evaluation.test.js` | The sample floor, that answering `UNCERTAIN` to everything scores nothing rather than everything, per-category breakdown, held-out exclusion, and that a perfect score still carries the field-testing caveat |

Everything tested server-side is a **pure function**. This is the direct payoff
of the deliberate separation between judgement (`decide`, `tally`, `cityOf`,
`computeFootprint`, `canMoveRedemption`, `computeStreak`) and I/O.

The `admin_write.test.js` mounting check enforces the structural obligation noted
in `routes/admin.js`: an admin handler outside the `/admin/` prefix would silently
lose its authorisation gate.

### 43.3 What is not covered

No test exercises `award`, `plant`, `verify`, `issue` or `claim` end to end
against a database — those paths are verified by the `e2e_*.mjs` scripts against
a live project instead. There is no CI configuration in the repository.

<!--pagebreak-->

# Part VII — Analysis

## 44. Fraud signal matrix

Every detection in the system, what it costs the member, and where it is
implemented.

| Signal | Detected in | Flag kind | Severity | Trust Δ | Outcome |
| --- | --- | --- | --- | --- | --- |
| Mock GPS provider active | `screenSubmission` | `mock_location` | critical | **−25** | Hard reject |
| Duplicate photo, someone else's | `screenSubmission` | `duplicate_photo` | critical | **−30** | Hard reject |
| Duplicate photo, own earlier one | `screenSubmission` | `duplicate_photo` | high | −15 | Hard reject |
| AI confident: photo of a screen | `screenSubmission` | `manual_report` | high | −20 | Hard reject |
| AI confident: no plant in frame | `screenSubmission` | `not_a_plant` | high | −20 | Hard reject |
| Verifying someone else's tree | `verify` | `manual_report` | high | −20 | Hard reject |
| Self-transfer of items | `claim` | `self_transfer` | high | −20 | Hard reject |
| Consumer number already claimed | `submitElectricity` | `duplicate_consumer_no` | high | −15 | Hard reject |
| Standing outside the 30 m radius | `verify` | `out_of_radius` | medium | 0 | Hard reject, **month not consumed** |
| Parties too far apart in a handover | `claim` | `velocity_abuse` | medium | 0 | Hard reject |
| On-device confidence below 0.55 | `screenSubmission` | `not_a_plant` | medium | 0 | Review signal only |
| Handover token expired | `claim` | `token_expired` | low | 0 | Hard reject |
| GPS accuracy worse than 20 m | `screenSubmission` | — | — | 0 | Hard reject, no flag |
| Tree within 3 m of another | `plant` | — | — | 0 | Hard reject, no flag |
| AI species mismatch | `decide` | — | — | 0 | Review |
| AI confidence below 0.6 | `decide` | — | — | 0 | Review |
| AI unavailable (policy `review`) | `onUnavailable` | — | — | 0 | Review |
| Trust score below 40 | `plant`, `verify` | — | — | 0 | Review, automatically |

Trust score starts at 100, is clamped to 0–100, and reaching 39 routes every
subsequent submission to manual review. Note the asymmetry: a member who reuses
*someone else's* photo loses 30 points while one who reuses *their own* loses 15,
because the former is unambiguous fraud and the latter may be confusion.

### 44.1 Defence in depth, by attack

| Attack | Defences, in the order encountered |
| --- | --- |
| Photograph a picture of a tree on a screen | ML Kit screen-label veto (client) → server vision model `isRealPhoto` → manual review |
| Reuse a photo for a second tree or a later month | pHash Hamming ≤ 8 against all prior photos, scoped so only the exact retry is exempt |
| Download a tree photo from the internet | In-app camera only (no gallery picker) + pHash + vision model |
| Spoof GPS to a park | `Position.isMocked` on the client, re-checked server-side, instant disqualification |
| Register many trees in one spot | 3 m minimum spacing via geohash-7 neighbour scan |
| Patch the APK to send a high `plantConfidence` | That field is a hint only; the server's own model decides |
| Patch the APK to send someone else's user ID | Impossible: identity comes from the JWT, never the body |
| Claim a tree you do not own | `tree.ownerId` compared against the JWT user |
| Double-tap to get paid twice | Unique index on `credit_ledger.idempotencyKey` |
| Replay a handover token | `consumed` burned before any item moves |
| Walk items through the chain alone | Two-party handshake plus the self-transfer check |
| Claim to be a factory and mint items | `partner_roles` must hold an **approved** row |
| Earn by buying without returning | Credit paid only on the `with_consumer → returned_to_retailer` leg |
| Return the same item repeatedly | `rewardClaimedThisCycle`, reset only at `recycled` |
| Overspend using a stale balance | `recomputeBalance` from the ledger before every redemption |
| Push bill credit onto a stranger's account | Verified consumer number required, unique across the system |
| Farm referrals with fake accounts | Bonus goes to the inviter only; self-referral blocked |
| Exploit an undiscovered earning bug | 500-credit daily redemption cap bounds the loss |
| Fabricate a tree and earn out | Vesting: twelve monthly check-ins, each requiring physical presence |

The last row is the important one. Every technical control above can in principle
be defeated by a sufficiently determined attacker; the vesting schedule means
doing so profitably requires a year of monthly visits to a real location, which is
an economic defence rather than a technical one. `vision.js` makes the same point
about its own limits: *"even then the real deterrent is credit vesting rather than
the model."*

## 45. Design decisions and their trade-offs

| Decision | Benefit | Accepted cost |
| --- | --- | --- |
| Reads go direct to the database; writes go through one function | Fast reads, no server round trip for display data | Read authorisation depends on every document carrying a correct permission grant |
| Ledger-first, then cache | Exactly-once payment without transactions | The cached balance can lag; `recomputeBalance` must exist and be called |
| Business rejections return HTTP 200 | A rule violation is cleanly distinguishable from a transport failure | Non-standard REST semantics; the client must branch on `ok` |
| Server vision model is the authority | A patched APK cannot buy itself credits | A third-party dependency on the earning path, with cost and latency |
| `vision.on_unavailable` defaults to `approve` | An outage does not block honest members | A cheater who submits during an outage is not model-checked |
| AI uncertainty → review, not rejection | Honest members are not punished for a bad angle | Manual review queue grows |
| Twelve-month vesting | Strong economic deterrent | Slow gratification; a long wait before meaningful reward |
| Redemption idempotency keyed by minute | Double taps collapse safely | Two deliberate identical redemptions need a minute's gap |
| Coordinates snapped to 0.1° before leaving the device | Third parties never learn a precise location | Air and weather data are regional, not local |
| No dark theme | One theme to design, test and maintain | Members who prefer dark mode are not served |
| `app_config` is world-readable | Config loads in one query; the client can mirror hints | Thresholds are public knowledge to anyone who reads the collection |
| 20 of 29 config keys are panel-editable | Thresholds tunable without a deploy | A mistaken edit changes payout rules immediately |
| Client mirrors server constants (`Tunables`, `CustodyRules`, `kLevelCurve`) | Helpful messages before a round trip | Two copies that can drift; the client's copy is stale after a config change |
| Only a light theme and portrait orientation | Simpler, matches the outdoor single-handed use case | Reduced flexibility |

## 46. Known gaps

Stated plainly, from reading the code rather than inferred.

1. **`tree_vesting` is never written.** The ledger `source` enum includes it and
   `Tree` carries `creditsPending`, but no route awards a vesting completion
   bonus. Reaching twelve check-ins currently produces no distinct event beyond
   `isFullyVested` becoming true in the UI.

2. **No partner onboarding route.** `partner_roles` gates the factory,
   wholesaler and retailer roles, but no route creates or approves a row. Those
   must be inserted via the console or a script, which means the packaging chain
   cannot be operated end to end by members alone.

3. **`monthly` leaderboard is not monthly.** `refreshLeaderboard` ranks by
   `creditsLifetime` for both periods, so the two boards differ only by label.

4. **No push delivery.** `profiles.fcmToken` exists in the schema and nothing
   writes it. There is no Firebase dependency in `pubspec.yaml`, no
   `google-services.json`, and no token registration or permission handling.
   In-app notifications are read from the `notifications` collection and work
   independently; nothing reaches a locked phone. See §24A.10.

5. **`xp.per_credit` is inert.** It is seeded and described, but `ledger.js` uses
   a hard-coded `XP_PER_CREDIT = 1`. Editing the config value has no effect.
   (`xp.level_curve`, by contrast, is read correctly.)

6. **`bottle.credits_ewaste` does not exist.** `ProductType.ewaste` claims 8
   credits client-side, but with no matching config key the server falls back to
   2. See §38.

7. **`OPENCODE_API_KEY` is stale in `.env.example`.** The code no longer reads
   it, and `deploy.mjs` deletes it from the function environment.

8. **Password recovery has no deep link.** `createRecovery` points at
   `https://cloud.appwrite.io/auth/recovery`, with the code noting this holds
   *"until a deep-link handler ships."*

9. **No global Flutter error handler.** `FlutterError.onError` and
   `PlatformDispatcher.onError` are unset, so there is no crash reporting.

10. **Open-Meteo licensing.** The free tier is non-commercial with CC BY 4.0
    attribution. `air_quality.dart` notes that *"an app that pays out real rewards
    should move to their commercial plan."*

11. **`deviceIntegrityOk` and `mockLocationDetected` are always written as
    constants.** Both are stored as `true` and `false` respectively on every tree
    and verification row, because a mocked fix is rejected outright rather than
    recorded. No Play Integrity attestation is performed, so the field names
    promise more than is measured.

12. **No CI.** The repository contains no workflow configuration; tests are run
    manually.

13. **Single-region deployment.** Endpoint, project and function are all pinned
    to the Appwrite Singapore region with no failover.

14. **A rejected check-in consumes its calendar month.** The unique index on
    `(treeId, monthKey)` is what makes a payout exactly-once, and a rejected row
    still occupies the month — so a member whose submission an administrator
    turns down cannot try again until the next month. The admin panel warns
    about this before a rejection is confirmed. A hard rejection (bad GPS, a
    duplicate photo) writes no row and so costs nothing.

15. **There is no trained model, and the quality of the photo checks is
    unmeasured.** "Dhara AI" is a prompt sent to a third-party hosted
    general-purpose vision model, plus Google's pretrained ML Kit labeller on
    the device. No dataset, no training code, no weights. The decision logic is
    thoroughly tested against a mocked provider — retries, timeouts, the daily
    cap, malformed output, every branch of the verdict table — but how well the
    model actually reads a photograph of a tree is not known, because nobody has
    run labelled photographs through it. `scripts/evaluate_vision.mjs` is the
    apparatus for finding out and `docs/dhara-ai-dataset-spec.md` says what to
    collect; neither has been run on real data. Until it has, no accuracy claim
    about this system is supportable.

    Two consequences worth stating. The provider can change the model under us —
    the free tier offers no version pinning — so behaviour may shift without a
    deploy. And asking a general model "is this the same tree" is a much weaker
    thing than a re-identification model trained on tree identities, which is
    what this problem actually calls for. §5 of the dataset spec sets out what
    training one would take.

16. **Rejected uploads are never collected.** The client uploads a photo before
    calling the function, because the server needs a stored file to hash and
    inspect. A submission the server then refuses — a duplicate photo, a bad
    GPS fix, a photo of a screen — leaves that file in `tree_photos` with
    nothing referencing it. Each is private to its uploader and readable by
    nobody else, so this costs storage rather than safety, and there is no job
    that sweeps them up. Uploading before the call is deliberate: the
    alternative is trusting a client-supplied hash, which is the thing the
    perceptual check exists to avoid.

## 47. Where to look for what

| Question | File |
| --- | --- |
| How many credits does X pay? | `scripts/schema.mjs` → `CONFIG_SEED` |
| Can a credit be paid twice? | `functions/api/src/lib/ledger.js` → `award` |
| What makes a photo acceptable? | `functions/api/src/routes/tree.js` → `screenPhoto` |
| When is a check-in due, and what was missed? | `functions/api/src/lib/tree_schedule.js` |
| How is a missed month counted exactly once? | `functions/api/src/lib/missed.js` → `processMissedPeriods` |
| Is this the same tree? | `functions/api/src/lib/identity.js` → `decideComparison` |
| Was this tree already registered? | `functions/api/src/lib/duplicates.js` → `decideDuplicate` |
| Where did a tree come from, and how old is it? | `functions/api/src/lib/maturity.js` |
| How well do the photo checks actually work? | `functions/api/src/lib/evaluation.js`, `scripts/evaluate_vision.mjs` |
| What is "Dhara AI", really? | `docs/dhara-ai-dataset-spec.md` §1 |
| What may a tree's condition be? | `functions/api/src/lib/health.js` |
| What runs on a schedule? | `functions/api/src/routes/tasks.js` → `sweep` |
| Who may run the sweep? | `functions/api/src/main.js` → `authorizeTask` |
| How does the AI decide? | `functions/api/src/lib/vision.js` → `decide` |
| What moves may an item make? | `functions/api/src/routes/transfer.js` → `TRANSITIONS` |
| How is a balance computed? | `functions/api/src/lib/ledger.js` → `tally`, `recomputeBalance` |
| What is a user allowed to read? | `scripts/schema.mjs` → `SERVER_ONLY` / `CATALOG` / `PUBLIC_READ` |
| How is identity established? | `functions/api/src/lib/context.js` → `requireUser` |
| Who is an administrator? | `functions/api/src/lib/admin.js` → `ADMIN_LABEL` |
| What may an administrator change? | `functions/api/src/lib/config_spec.js` → `CONFIG_SPEC` |
| How is a footprint calculated? | `functions/api/src/lib/footprint.js` → `computeFootprint` |
| Where do the emission factors come from? | `functions/api/src/lib/footprint_factors.js` → `FACTORS` |
| Which screen does a route show? | `lib/ui/router.dart` → `Routes` |
| What does the app do on startup? | `lib/main.dart` |
| Where are the Appwrite IDs? | `lib/core/config/env.dart` |
| How is a duplicate photo detected? | `lib/core/utils/phash.dart` + `ledger.js` → `checkAndStorePhash` |
| How is a GPS fix obtained? | `lib/core/services/location.dart` → `bestFix` |
| Every database read the app performs | `lib/data/repository.dart` |
| Every server route the app calls | `lib/core/services/api.dart` |

---

*End of document. Generated from the Dhara Green Credits repository; every value,
threshold, identifier and formula was read from the source files cited
throughout.*
