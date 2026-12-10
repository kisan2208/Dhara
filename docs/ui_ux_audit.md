# Dhara — UI/UX Audit

Audit date: 2026-12-10
Flutter 3.47.7 · Dart 3.13.5
Scope: `lib/` (76 Dart files, 26,798 lines), `test/` (19 files, 388 tests)

---

## 1. Headline finding

**This is not a generated template, and it should not be treated as one.**

The brief anticipates a generic AI-built dashboard app in need of wholesale
replacement. The repository does not match that description. It already has:

- A single, centrally defined colour system (`AppColors`) that the UI actually
  uses — only **9** raw `Color(0x…)` literals remain in all of `lib/ui/`.
- One `ThemeData` factory (`AppTheme.light()`) covering cards, buttons, inputs,
  chips, snackbars, sheets, dialogs, dividers, progress and page transitions.
  There is no competing second theme system.
- A shared component layer in `lib/ui/widgets/common.dart`: `DharaCard`,
  `StatTile`, `SectionHeader`, `EmptyState`, `LoadingList`, `ErrorRetry`,
  `StatusPill`, `GradientHeader`, `AnimatedCounter`, `ProgressRing`,
  `PressableScale`, `showSnack`, `runBlocking`.
- A dashboard with a deliberate information hierarchy (balance → due check-ins
  → returns → quick actions → impact → standing) including a "next recommended
  action" section (`_FirstStep`).
- Centralised haptics (`Haptics`) with distinct patterns per intent.
- Explanatory comments that record genuine design reasoning — why the app is
  portrait-locked, why `IndexedStack` preserves tab state, why
  `dashboardBottomInset` exists, why a submit finder is keyed to an icon rather
  than a label.

**Baseline health, measured:**

| Check | Result |
|---|---|
| `flutter analyze` | No issues found |
| `flutter test` | 388 passed, 2 skipped, 0 failed |

Consequently this audit does **not** recommend a redesign. A rewrite of ~30
screens would discard working UX judgement, and would break a large share of
the 388 tests, many of which assert exact on-screen wording (for example
`find.text('Waiting for a location fix')`). That directly contradicts the
brief's own rules 3, 4, 5, 10 and 15.

The recommendation is a **foundation-and-gap** approach: fix what is genuinely
missing and measurably inconsistent, and leave what works alone.

---

## 2. Current architecture

```
lib/
  main.dart                 MaterialApp.router, portrait lock, edge-to-edge,
                            text scaling clamped to 0.9–1.3
  core/
    config/env.dart         Env + Tunables (GPS accuracy, spacing, vesting)
    services/              appwrite, api, vision, location, media, weather,
                            air_quality
    theme/                 app_colors.dart, app_theme.dart
    utils/                 errors, formatters, geo, growth, haptics, phash,
                            tree_co2, validators
  data/
    models/                tree, footprint, reward, profile, item,
                            notification, feedback
    repository.dart
  state/                   10 Riverpod controllers
  ui/
    router.dart            go_router, auth-gated redirect
    screens/               27 screens in 8 feature folders
    widgets/               12 shared widget libraries
```

State management is Riverpod with `AsyncValue`; routing is `go_router` with an
auth redirect bridged from Riverpod via a `ChangeNotifier`. Both are sound and
must not be disturbed.

## 3. Screen inventory (27 screens)

| Area | Screens |
|---|---|
| Auth | splash, welcome, signup, login, otp |
| Home | dashboard_shell (5 tabs), home_screen |
| Trees | trees, plant_tree, register_tree, tree_detail, verify_tree, recover_tree, add_tree_sheet |
| Footprint | footprint, methodology |
| Rewards | rewards, electricity_verify |
| Scan | scan, handover, item_journey |
| Profile | profile, credit_history, feedback |
| Leaderboard | leaderboard, badges |
| Notifications | notifications |

Navigation: 6 `go_router` routes; the signed-in area is an `IndexedStack` of 5
tabs behind a custom floating bar, with sub-screens pushed on the root
navigator.

---

## 4. Problems found

Ordered by severity. Each is backed by a measurement, not an impression.

### P1 — No reduced-motion support anywhere (accessibility defect)

**Evidence:** 131 `.animate()` call sites across 27 files; **0** references to
`disableAnimations`, `accessibleNavigation`, or any equivalent.

Every entrance animation, the `AnimatedCounter` count-up, `ProgressRing`
sweep, the shimmer skeletons and the success confetti run regardless of the
OS "Remove animations" / "Reduce motion" setting. For a user who has asked the
system to stop animating, the app ignores it. `LoadingList`'s shimmer is a
continuously repeating animation, which is the category most likely to cause
discomfort.

This is the single clearest defect in the codebase, and it is explicitly
required by the brief (Parts 5, 8 and the Part 13 checklist).

### P2 — No spacing, radius or motion tokens

Colours and typography are centralised; everything else is a magic number.

**Spacing**, measured across `lib/ui/`: `SizedBox(height:)` uses 20 distinct
values — 2, 3, 4, 5, 6, 7, 8, 9, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28, 30,
40. `EdgeInsets.all()` uses 12 distinct values including 9, 11, 13, 14, 15, 22.
There is no scale, so 13 vs 14 vs 15 padding is decided per call site.

**Radii:** 99 `BorderRadius.circular()` literals. `AppTheme` defines
`_radius = 20.0` privately, buttons/inputs hardcode 16, `DharaCard` defaults to
20, the nav bar uses 26, sheets 28, dialogs 24, pills 999.

**Motion:** 29 inline `Duration(milliseconds:)` values and 30 scattered
`Curves.` references, with no shared definition. The same conceptual transition
is 120ms in one place and 240ms in another.

Impact: consistency is maintained by hand, and drifts.

### P3 — Custom bottom navigation is invisible to screen readers

`_BottomBar` builds each tab from a bare `GestureDetector` + `AnimatedContainer`.
There is no `Semantics`, no tab role, no selected state, and no ink response.
A screen-reader user gets five unlabelled tap targets with no indication of
which is current. This is the app's primary navigation.

### P4 — Thin semantic coverage overall

**Evidence:** 9 `Semantics`/`ExcludeSemantics` uses in 76 files; **0**
`semanticLabel`; 7 `tooltip:` against 27 `IconButton`s.

Where semantics do exist (`tree_map`, `footprint_widgets`, `climate_cards`,
`tree_care_widgets`, `notifications_screen`) they are well done — the gap is
coverage, not capability.

### P5 — Text scaling capped at 1.3×

`main.dart` clamps text scaling to `0.9–1.3` with an honest comment: dense
numeric dashboard tiles overflow beyond that. The clamp is a real mitigation of
a real overflow, but it also overrides an accessibility preference — a user who
set 2.0× gets 1.3×. The underlying fix is layout that tolerates large text; the
clamp is a workaround and should be recorded as such.

### P6 — Load-sensitive flaky test

`test/plant_screen_location_test.dart` → "a coarse fix names the accuracy it
has and the one it needs" failed on the first full-suite run and then passed
6/6 standalone and in a second full run.

Cause: the test advances fake time by ~2.1s total, but
`LocationService.bestFix` needs ~2.8s of fake time to exhaust 5 samples at
700ms gaps before it settles a coarse reading. It also mixes fake-clock
`Future.delayed` with a real-clock `DateTime.now()` budget, so behaviour varies
with machine load. The assertion sits exactly on that boundary.

This is in uncommitted work in progress and has been left untouched; see §8.

### P7 — Minor

- `lib/_probe.dart` (53 lines) is a scratch file shipped in `lib/`.
- Brand assets are large for their use: `icon.png` 337KB, `logo_1024.png`
  382KB, `logo.png` 167KB for a widget that renders at 96pt.
- No dark theme (`AppTheme.light()` only, no `darkTheme`). Out of scope —
  the brief says dark mode only "if currently supported".

### Not found (checked, and genuinely fine)

- **Duplicate widgets** — the shared layer is actually reused.
- **Animation controller leaks** — 0 `AnimationController` in `lib/`; all
  animation is implicit or `flutter_animate`, so there is nothing to dispose.
  The one `ConfettiController` is disposed correctly.
- **Continuous animation** — 1 `repeat()` call site only.
- **Loading/empty/error coverage** — broadly present. 24 of 27 screens handle
  loading; list-bearing screens use `EmptyState` and `ErrorRetry`.
- **Nested container bloat / colour chaos** — not at a level worth churn.

---

## 5. Recommended design direction

Keep the existing visual language. It already reads as environmental,
restrained and distinctive: deep forest greens with a lime accent, warm off-white
canvas, outlined elevation-free cards, gradient reserved for hero headers and
the balance card rather than sprayed everywhere.

Work to do is structural, not cosmetic:

1. Promote the implicit design decisions into named tokens so consistency is
   enforced rather than remembered (P2).
2. Make the motion system accessible and centrally defined (P1).
3. Close the semantics gaps on primary navigation and icon-only controls
   (P3, P4).

## 6. Components to reuse / refactor

**Reuse unchanged:** `DharaCard`, `StatTile`, `SectionHeader`, `EmptyState`,
`ErrorRetry`, `StatusPill`, `GradientHeader`, `LightStatusBar`, `showSnack`,
`Haptics`, `AppColors`, `AppTheme`.

**Refactor (behaviour-preserving):**

| Component | Change |
|---|---|
| `AnimatedCounter` | Honour reduced motion → show final value immediately |
| `ProgressRing` | Honour reduced motion → paint target arc immediately |
| `LoadingList` | Honour reduced motion → static skeleton, no shimmer loop |
| `_Pressable` | Drive scale + duration from motion tokens |
| `_BottomBar` | Add tab semantics and selected state |
| `celebrate.dart` | Suppress confetti under reduced motion |

## 7. Animation opportunities

The app does not need more animation; it needs its existing animation to be
governed. Priority: a single motion token source (durations + curves), a
reduced-motion-aware entrance primitive to replace repeated
`.animate().fadeIn().slideY(...)` chains, and reduced-motion variants of the
four shared animated widgets above.

## 8. Risks

**Performance risks (static review; no device profiling performed):**

- `GradientHeader` and gradient `DharaCard` each paint a gradient plus a 22–24px
  blur shadow. Acceptable as used (hero surfaces), would not be in a list row.
- `IndexedStack` keeps all 5 tabs alive by design — correct for preserving
  camera/location state, at a memory cost.
- Oversized brand PNGs decode larger than needed (P7).
- No evidence of expensive work in `build()`, and lists are lazy.

**Regression risks for the planned work:**

- **Tests assert exact UI strings.** Any wording change breaks tests. Avoid
  gratuitous copy edits.
- **Uncommitted work in progress exists** on `plant_tree_screen.dart`,
  `register_tree_screen.dart` and two test files (disabled-button explanations).
  These files must not be rewritten. They are excluded from refactoring.
- Touching `AppTheme` radius/shape values shifts every screen at once; token
  extraction must preserve current numeric values exactly.

## 9. Plan

Token extraction must be **value-preserving**: tokens adopt the numbers already
in use, so no pixel changes and no test churn.

| # | Work | Risk |
|---|---|---|
| 1 | `app_spacing.dart` — spacing, radius, icon size, elevation tokens | none (additive) |
| 2 | `app_motion.dart` — duration + curve tokens, reduced-motion resolution | none (additive) |
| 3 | Reduced-motion support in the 4 shared animated widgets + confetti | low |
| 4 | Entrance primitive honouring reduced motion | low |
| 5 | Bottom-nav tab semantics + selected state | low |
| 6 | `semanticLabel`/tooltips on icon-only controls | low |
| 7 | Widget tests for reduced-motion behaviour | none (additive) |
| 8 | Re-run analyze + full suite; confirm 388 still pass | — |

Deferred, with reasons: screen-level redesign (contradicts rules 3/4/5/15 and
breaks string assertions); dark theme (not currently supported); text-scale
clamp removal (needs per-screen layout work and device verification); asset
re-encoding (needs visual sign-off); `_probe.dart` removal (unclear ownership).
