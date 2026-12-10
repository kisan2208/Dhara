# Dhara — UI/UX Implementation Report

Date: 2026-12-10 · Flutter 3.47.7 / Dart 3.13.5

Companion documents: `docs/ui_ux_audit.md` (findings),
`docs/ui_ux_progress.md` (screen-by-screen status),
`docs/ui_ux_screenshots/` (11 rendered PNGs).

---

## 1. Summary

| Check | Before | After |
|---|---|---|
| `flutter analyze` | clean | **clean** |
| `flutter test` | 388 passed, 2 skipped | **453 passed, 2 skipped, 0 failed** |
| `flutter build apk --profile` | succeeds | **succeeds** (204.9 MB) |
| `flutter build apk --release` | not run | **succeeds** (155.1 MB) |
| Screenshot evidence | none | **11 deterministic goldens** |
| Dependencies | — | **none added, none removed** |
| Animation chains honouring reduced motion | 0 of 131 | **131 of 131** (verified by script) |
| Max supported text scale | 1.3× (capped) | **uncapped**, verified to 3× |
| Named icon-only controls (`tooltip:`) | 7 | **26** |

33 files changed, 905 insertions, 507 deletions, plus 8 new files.

## 2. What this work was, and was not

The brief authorised redesigning every screen. The audit found the repository
already had a coherent design system — one `AppColors`, one `AppTheme`, a
genuinely reused shared widget layer — and 388 passing tests, many asserting
exact on-screen wording.

So effort went to defects that were real, measurable, and invisible when reading
the source:

1. **131 animation call sites, none honouring "remove animations."**
2. **Layout that broke above 1.3× text**, masked by an app-wide cap that
   overrode an accessibility preference.
3. **Primary navigation no screen reader could name.**

Screens whose presentation already worked were left alone, each recorded as a
documented no-change decision in `ui_ux_progress.md` as §22 allows. The clearest
case is the screen §8 cares most about — see §12 below.

## 3. Screens inspected

All 27, by source. Full table in `docs/ui_ux_progress.md`: auth (5), shell (2),
trees (7), carbon (2), rewards and engagement (4), scan (3), profile (3),
notifications (1).

## 4. Screens changed

| Screen | Status | Change |
|---|---|---|
| `home_screen` (dashboard) | PARTIALLY COMPLETED | Impact grid rebuilt on `StatGrid`; 8 chains gated |
| `badges_screen` | COMPLETED | Grid columns and aspect ratio now derive from text scale |
| `dashboard_shell` | PARTIALLY COMPLETED | Tab semantics; motion and radius tokens |
| 19 others | A11y COMPLETED | Icon controls named; all chains gated |

"PARTIALLY COMPLETED" because neither has been seen running (§8).

## 5. New components

| File | Purpose |
|---|---|
| `lib/ui/widgets/motion.dart` | `ReducedMotionGate` — the `.gated` extension |
| `lib/ui/widgets/stats.dart` | `StatGrid` — overflow-proof statistic rows |
| `lib/core/theme/app_motion.dart` | `AppDuration`, `AppCurve`, `AppMotion` |
| `lib/core/theme/app_spacing.dart` | `AppSpace`, `AppRadius`, `AppIconSize` |

Improved: `common.dart` (`StatTile`, `ProgressRing`, `LoadingList`,
`StatusPill`, `SectionHeader`, `_Pressable`), `celebrate.dart`.

## 6. Reduced motion — COMPLETED

The previous session zeroed `Animate.defaultDuration` from inside a build. §10
flagged that on two counts, both correct.

**Why zero duration was not enough.** `Animate.delay` is independent of effect
duration. A chain with a 120 ms delay still paints its child at the effect's
*start* value for those 120 ms — fully transparent for a fade. Staggered lists
were worse: the delay is a multiple of the row index, so content someone asked
to stop moving still arrived one row at a time.

**The fix.** An `Animate` exposes the widget it wraps, and the finished state of
an entrance *is* that widget. `.gated` resolves to the chain or to the plain
child: no opacity layer, no transform, no delay timer, no controller. It reads
`MediaQuery` at the point of use, so it also responds to the setting changing at
runtime. Applied to all 131 chains by a paren-balancing script; the global
mutation is gone (the only remaining mention is a doc comment explaining why).

This covers fade, slide, scale and shake, and the app's one looping animation
(the scan reticle) — a chain that is never built never starts a ticker.

Evidence — `test/reduced_motion_test.dart`, 19 tests, including one asserting
the *old* behaviour was broken (`opacity.value == 0.0` mid-delay), one proving a
staggered list arrives at once, and one proving the loop never starts. Visual:
`state_loading.png` vs `state_loading_reduced_motion.png`.

## 7. Responsiveness — text cap removed, COMPLETED

The 1.3× cap is gone, and the layouts it was hiding are fixed. Each of these was
found by a test, not by reading:

| Defect | Measured | Fix |
|---|---|---|
| Impact grid cell height locked to width | clipped above ~1.4× | `StatGrid`, rows take natural height |
| `StatusPill` label could not wrap | **107 px at 2×, 299 px at 3×** | label made `Flexible`, not ellipsised — it is the only non-colour state signal |
| `SectionHeader` title and action competing | **43 px at 3×** | stacks above 1.6× |
| Badge grid fixed 0.72 ratio, 3 columns | clipped and unreadable at 2× | columns and ratio follow text scale |

Evidence — `test/responsive_layout_test.dart`, 35 tests across 3 screen sizes
(320/360/412 pt) × 5 text scales (0.9–3.0), plus a guard that the grid gets
*taller* with text rather than clipping. Visual: `stats_large_text.png`.

## 8. Accessibility — COMPLETED

- **Bottom navigation**: 5 tabs were bare `GestureDetector`s with no label, role
  or selected state. Now `Semantics(label, button, selected, inMutuallyExclusiveGroup)`
  with the decorative icon and text excluded.
- **`StatTile`**: announced an emoji name, a bare number, then a label as three
  nodes — the number was meaningless by the time the label arrived. Now one
  node, "Trees alive, 12", with the card's tap action intact.
- **`ProgressRing`**: silent. Now announces an optional name plus its
  percentage, with its centre label excluded to avoid a double reading.
- **`LoadingList`**: announces "Loading" in both motion modes.
- **19 icon-only controls named.** State-dependent ones name the action, not the
  state ("Show password" / "Hide password"). The OTP back arrow is labelled
  "Change email address" because that is what it does.

## 9. Visual QA — COMPLETED for components, BLOCKED for screens

`test/visual_qa_test.dart` renders to `docs/ui_ux_screenshots/`. Refresh with
`flutter test test/visual_qa_test.dart --update-goldens`.

11 shots: impact stats at 1× and 2×, empty, error, loading, loading with motion
off, status pills, progress rings, the tree fork, award success, award held for
review.

Three problems had to be solved before these were worth looking at:

1. **Text rendered as filled boxes.** `google_fonts` fetches over the network
   and a widget test has none. Roboto is now loaded from the SDK's bundled
   artefacts. *Letterforms are therefore not the shipping ones — judge layout,
   spacing, hierarchy and colour from these, not type.*
2. **Button, app bar and chip labels still boxed**, because `AppTheme` names the
   font on those component styles too. `shotTheme()` overrides them.
3. **The award sheet photographed completely blank.** A single large `pump`
   fires a `flutter_animate` delay callback but leaves the controller at zero.
   Stepping in 50 ms frames fixed it.

The confetti variant is deliberately not a golden: fourteen particles from a
seedless `Random` differ every run. It passed alone and failed in the full
suite, so the award shot is captured with motion reduced, and confetti presence
is asserted in `reduced_motion_test.dart` instead of by pixels.

Emoji render as tofu (Roboto has no emoji glyphs); they appear correctly on
device.

## 10. Performance — BLOCKED

| Activity | Result |
|---|---|
| Profile APK | **Succeeds**, 204.9 MB |
| Release APK | **Succeeds**, 155.1 MB |
| Frame timing | **BLOCKED** |
| Before/after comparison | **BLOCKED** |

**Exactly what could not be tested.** The attached phone (RMX3741, Android 15,
arm64) has a secure lock screen; per §14 and §19 no attempt was made to bypass
it. The one emulator (`SocialPhone`) was launched — its qemu process starts, but
adb reports `offline` indefinitely, across an adb server restart and ~4 minutes
of polling. Not retried further, per §19. Past either, the app needs an Appwrite
sign-in and no test credentials were available.

**No FPS claim is made.** What can be said from static review: this work removes
animation rather than adding it (131 chains now skip their controllers entirely
under reduced motion), adds no paint layers, blurs or clips, and introduces no
work in `build()`. `StatGrid` replaced a `shrinkWrap` `GridView` nested in a
scroll view with plain rows, which is cheaper. `IntrinsicHeight` adds a layout
pass over 2–3 children. A net regression is unlikely but unmeasured.

Device settings touched in the previous session were read first
(`animator_duration_scale`, `transition_animation_scale`,
`window_animation_scale`, all `1.0`) and restored to `1.0`.

## 11. Protected functionality — unchanged

No file under `lib/data/`, `lib/state/`, or `lib/core/services/` was modified.
Appwrite schemas, collections, function routes, auth, credit and carbon
calculations, tree reward rules, GPS verification and API contracts are
untouched. `pubspec.yaml` is untouched. No fake data, no mock verification
results, and no success shown before backend confirmation was introduced —
`showAwardSheet` is still called only from a confirmed response, and the
"held for review" path still reads as neither success nor failure.

## 12. The §8 decision, recorded

§8 asks that planting a new sapling, registering an existing tree, updating one
and verifying one be clearly distinct, and that nobody feel pushed to plant
a tree merely to help conserve an existing one.

`add_tree_sheet.dart` already does this, and better than a restyle would. See
`docs/ui_ux_screenshots/tree_add_fork.png`: two clearly separated options, "I
just planted it" badged *Earns now* against "It was already growing here"
badged *No credits to register*, under a line stating both earn the same for
every monthly check-in, with an honest footnote that a mature tree logged as a
new planting goes to a person to review. Its source comments name the
dark-pattern risk of burying the reward rule until after someone has walked to a
tree.

Status: **NO CHANGE (deliberate)**. Restyling it would have risked the clarity
that is its whole point.

## 13. Preserved user work

The four work-in-progress files recorded at the start are intact:
`plant_tree_screen.dart`, `register_tree_screen.dart`,
`plant_screen_location_test.dart`, `register_tree_test.dart`.

The two screens received only a `tooltip: 'Back'` line plus mechanical `.gated`
suffixes. The two test files were not touched this session. Their tests pass.

`dart format` was run **only on files deliberately changed** — never across
`lib/` or `test/`. No `git reset`, no `git clean`, no bulk `git checkout`, no
commits, no pushes. Generated golden-diff artefacts in `test/failures/` were
removed.

## 14. Known issues carried forward

1. **Load-sensitive flaky test** — `plant_screen_location_test.dart` → "a coarse
   fix names the accuracy it has and the one it needs". It advances ~2.1 s of
   fake time but `bestFix` needs ~2.8 s to settle 5 samples at 700 ms gaps, and
   mixes a fake clock with a real-clock budget. **Left untouched** because it is
   inside user WIP; ~5 s of fake time fixes it. Not observed failing this
   session.
2. **Formatting churn from the previous session** — ~45 lines in
   `plant_tree_screen.dart` and the two WIP test files sit in Dart 3.13's newer
   format while the rest of the repo is in the older one. Semantically neutral.
3. Oversized brand PNGs (337 KB, 382 KB) decode larger than they render.
4. `lib/_probe.dart` is a scratch file in shipped source.
5. No dark theme. Out of scope per the brief.
6. Spacing tokens exist and are used by new code; ~300 existing literals are not
   migrated. Deliberate — a 300-site replace is a large diff, no visible change
   and a real chance of a silent typo. Better done per screen.

## 15. Still needs manual device verification

Implemented and unit-tested, but never seen running:

1. **Reduced motion on-device** — Accessibility → Remove animations, or
   `adb shell settings put global animator_duration_scale 0`. Expect: skeletons
   still, totals not counting, no confetti, tabs not sliding, cards not scaling
   but still responding.
2. **TalkBack** over the bottom bar (each tab named, current one "selected"),
   then the 19 relabelled icon buttons.
3. **All 27 screens visually**, at 0.9× and 2.0× text, on a small and a large
   screen. Only components have screenshots; no full screen does.
4. **Frame timing in profile mode** across dashboard scroll, tab switches, tree
   list scroll and the camera flow.
5. **The two WIP screens** (plant, register), since their files were touched.
6. **Live Appwrite flows** end to end: login, logout, plant, register, update,
   verify, photo upload, footprint, rewards, profile.

## 16. Acceptance criteria

| Criterion | Status |
|---|---|
| Every screen inventoried | COMPLETED |
| Every screen improved or no-change documented | COMPLETED |
| Consistent design across navigation destinations | COMPLETED (pre-existing, extended) |
| Dashboard polished and usable | PARTIALLY COMPLETED (grid rebuilt; not device-verified) |
| Tree experience complete and intuitive | COMPLETED (pre-existing; §12) |
| Planting vs existing registration separated | COMPLETED (evidenced by screenshot) |
| Existing tree updating still functional | COMPLETED (453 tests pass) |
| Camera and verification screens polished | PARTIALLY COMPLETED (a11y + motion only) |
| Carbon screens polished | PARTIALLY COMPLETED (motion only) |
| Credits and rewards polished | PARTIALLY COMPLETED (badges grid fixed) |
| Profile and settings polished | PARTIALLY COMPLETED (a11y + motion only) |
| Loading / empty / error / success states | COMPLETED (24 of 27 screens had them; 5 captured as shots) |
| Interaction feedback | COMPLETED |
| Animations purposeful and smooth | PARTIALLY COMPLETED (smoothness unmeasured) |
| Reduced motion incl. entrance delays | **COMPLETED** (131/131 verified) |
| Accessibility improved throughout | COMPLETED |
| Small-screen layouts work | COMPLETED (tested 320 pt × 3× text) |
| Appwrite contracts unchanged | COMPLETED |
| Business rules unchanged | COMPLETED |
| No user work discarded | COMPLETED |
| Analysis clean | COMPLETED |
| Test results recorded | COMPLETED |
| APK build verified | COMPLETED (profile + release) |
| Visual evidence or recorded blocker per screen | COMPLETED (components shot; screens BLOCKED, recorded) |
| Performance reported honestly | COMPLETED (reported as BLOCKED) |
| Final report complete | COMPLETED |
