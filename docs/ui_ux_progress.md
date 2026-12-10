# Dhara — UI/UX Progress

Last updated: 2026-12-10 · Flutter 3.47.7 / Dart 3.13.5

Companion documents: `docs/ui_ux_audit.md` (findings),
`docs/ui_ux_implementation_report.md` (final report),
`docs/ui_ux_screenshots/` (rendered evidence).

---

## Verification state

| Check | Result |
|---|---|
| `flutter analyze` | No issues found |
| `flutter test` | **453 passed, 2 skipped, 0 failed** (baseline was 388) |
| Golden screenshots | 11, deterministic across repeated runs |
| `flutter build apk --profile` | Succeeds |
| Runtime on device/emulator | **BLOCKED** — see Blockers |

## Screen inventory and status

27 screens. "Design" covers visual and layout work; "A11y" covers semantics,
labels and reduced motion; "Shot" covers rendered screenshot evidence.

### Authentication (5)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| splash | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Entrance gated for reduced motion |
| welcome | NO CHANGE (deliberate) | COMPLETED | BLOCKED | 6 chains gated |
| login | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back + password reveal named; 8 chains gated |
| signup | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back + password reveal named; 7 chains gated |
| otp | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Arrow relabelled "Change email address" |

### Main shell (2)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| dashboard_shell | PARTIALLY COMPLETED | COMPLETED | BLOCKED | Tab semantics added; motion tokens; radius token |
| home_screen (dashboard) | PARTIALLY COMPLETED | COMPLETED | COMPLETED | Impact grid rebuilt on `StatGrid`; 8 chains gated |

### Trees (7)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| trees_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | 3 chains gated |
| add_tree_sheet | NO CHANGE (deliberate) | COMPLETED | COMPLETED | Already separates plant vs register correctly |
| plant_tree_screen | NO CHANGE (user WIP) | COMPLETED | BLOCKED | Back named; 7 chains gated. WIP preserved |
| register_tree_screen | NO CHANGE (user WIP) | COMPLETED | BLOCKED | Back named; 5 chains gated. WIP preserved |
| tree_detail_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | 4 chains gated |
| verify_tree_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back named; 2 chains gated |
| recover_tree_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back named; 2 chains gated |

### Carbon (2)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| footprint_screen | NO CHANGE (deliberate) | PARTIALLY COMPLETED | BLOCKED | Already had its own semantics; 66 tests cover it |
| methodology_screen | NO CHANGE (deliberate) | PARTIALLY COMPLETED | BLOCKED | Separates measured from estimated already |

### Rewards and engagement (4)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| rewards_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | 7 chains gated |
| electricity_verify_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back named; 12 chains gated |
| badges_screen | **COMPLETED** | COMPLETED | BLOCKED | Grid made text-scale aware; back named |
| leaderboard_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back named; 3 chains gated |

### Scan (3)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| scan_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Torch + remove named; looping reticle gated |
| handover_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Close named; 8 chains gated |
| item_journey_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | 4 chains gated |

### Profile and support (3)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| profile_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | 7 chains gated |
| credit_history_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back named; 2 chains gated |
| feedback_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Back named; 2 chains gated |

### Notifications (1)

| Screen | Design | A11y | Shot | Notes |
|---|---|---|---|---|
| notifications_screen | NO CHANGE (deliberate) | COMPLETED | BLOCKED | Already had semantics; 1 chain gated |

### Shared widget libraries (12)

`common.dart` **COMPLETED** · `motion.dart` **NEW** · `stats.dart` **NEW** ·
`celebrate.dart` **COMPLETED** · `camera_capture.dart` A11y COMPLETED ·
`climate_cards.dart`, `gps_stamp.dart`, `tree_tracking_widgets.dart` chains
gated · `footprint_widgets.dart`, `tree_care_widgets.dart`, `tree_map.dart`,
`otp_field.dart` unchanged (already carried semantics).

## On "NO CHANGE (deliberate)"

§22 allows a documented no-change decision. The repository was found to already
hold a coherent design system — one `AppColors`, one `AppTheme`, a genuinely
reused shared widget layer — and 388 passing tests, many asserting exact
on-screen wording. Restyling screens that already work would have broken those
assertions and discarded working UX judgement, against rules 3, 4, 5 and 15 of
the brief.

The clearest example is the tree fork, the screen §8 cares most about. See
`docs/ui_ux_screenshots/tree_add_fork.png`: it already separates "I just
planted it" (*Earns now*) from "It was already growing here" (*No credits to
register*), states that both earn the same for monthly check-ins, and warns
that a mature tree logged as a new planting goes to review. That is a better
answer to §8 than a restyle, and its source comments explain the dark-pattern
reasoning behind it. It was left alone on purpose.

Effort went instead to defects that were real, measurable and invisible in the
source: no reduced-motion support at 131 call sites, layout that broke above
1.3x text, and primary navigation that no screen reader could name.

## Work completed, by batch

### Foundation — reduced motion, properly

The previous session zeroed `Animate.defaultDuration` from inside a build. §10
called that out, correctly, on two counts: it mutates a public static during
build, and **a zero duration does not cancel a delay**. A chain with a 120ms
delay still paints its child at the effect's *start* value — fully transparent
for a fade — so staggered lists still arrived one row at a time.

Replaced with `ReducedMotionGate` (`lib/ui/widgets/motion.dart`). An `Animate`
exposes the widget it wraps, and the finished state of an entrance *is* that
widget, so `.gated` resolves to one or the other. No opacity layer, no
transform, no delay timer, no controller. Applied to **all 131 chains** across
27 files by a paren-balancing script, and the global mutation was removed.

Proven by 5 tests in `test/reduced_motion_test.dart`, including one that
asserts the *old* behaviour was broken (`opacity.value == 0.0` mid-delay).

### Responsiveness — the 1.3x cap removed

`main.dart` capped text scaling at 1.3x to hide dashboard overflow. §12 forbids
that. The cap is gone and the layouts were fixed instead:

- `StatGrid` (new) replaces a `GridView.count` with `childAspectRatio: 1.1`,
  which locked cell height to cell width. Rows now take their natural height.
- `StatusPill` label made `Flexible` — it overflowed by **107px at 2x** and
  **299px at 3x**. Not ellipsised: the label is the only non-colour state
  signal.
- `SectionHeader` stacks its action below the title above 1.6x — overflowed by
  **43px at 3x**.
- `badges_screen` grid now derives column count and aspect ratio from the text
  scale; three 3x badges across a 360pt phone were unreadable as well as
  clipped.

35 tests in `test/responsive_layout_test.dart` across 3 screen sizes × 5 text
scales. The three overflows above were found by those tests, not by reading.

### Accessibility

- Bottom navigation: 5 tabs were bare `GestureDetector`s with no label, role or
  selected state. Now `Semantics(label, button, selected, inMutuallyExclusiveGroup)`.
- `StatTile`: announced an emoji name, then a bare number, then a label as three
  nodes. Now one node, "Trees alive, 12", with the card's tap intact.
- `ProgressRing`: silent. Now announces an optional name and its percentage,
  with its centre label excluded to avoid a double reading.
- `LoadingList`: announces "Loading" in both motion modes.
- 19 icon-only controls named (`tooltip:` in `lib/ui/` went 7 → 26), including
  state-dependent ones that name the action rather than the state.

### Visual QA

`test/visual_qa_test.dart` renders components and writes 11 PNGs to
`docs/ui_ux_screenshots/`. Three problems had to be solved to make these
reviewable rather than decorative:

1. Text rendered as filled boxes — `google_fonts` fetches over the network and a
   widget test has none. Roboto is now loaded from the SDK's bundled artefacts.
2. Button, app bar and chip labels still boxed, because `AppTheme` names the
   font on those component styles too. `shotTheme()` overrides them.
3. The award sheet photographed **completely blank**. A single large `pump` fires
   a `flutter_animate` delay callback but leaves the controller at zero;
   stepping in 50ms frames fixed it.

The confetti variant is deliberately not a golden: fourteen particles from a
seedless `Random` differ on every run. It passed alone and failed in the full
suite, so the award shot is captured with motion reduced. Confetti presence is
asserted in `reduced_motion_test.dart` instead of by pixels.

## Blockers

| Blocker | Detail |
|---|---|
| Runtime verification on hardware | The attached phone (RMX3741, Android 15) has a secure lock screen. Per §14 and §19 no attempt was made to bypass it. |
| Runtime verification on emulator | The one AVD (`SocialPhone`) was launched; its qemu process starts but adb reports `offline` indefinitely, across an adb server restart and ~4 minutes of polling. Not retried further, per §19. |
| Frame timing / 60 FPS | Needs one of the above. **No FPS claim is made.** |
| Live Appwrite flows | No test credentials. UI states were driven through fixtures and provider overrides; no production data was touched. |

## Preserved user work

The four work-in-progress files recorded at the start are intact:
`plant_tree_screen.dart`, `register_tree_screen.dart`,
`plant_screen_location_test.dart`, `register_tree_test.dart`. The two screens
received only a `tooltip: 'Back'` line and mechanical `.gated` suffixes; the two
test files were not touched this session. Their tests pass.

`dart format` was run **only on files deliberately changed**, never across
`lib/` or `test/`.

## Known issues carried forward

1. **Load-sensitive flaky test** — `plant_screen_location_test.dart` → "a coarse
   fix names the accuracy it has and the one it needs". It advances ~2.1s of fake
   time but `bestFix` needs ~2.8s to settle 5 samples at 700ms gaps, and mixes a
   fake clock with a real-clock budget. Left untouched: it is inside user WIP.
   About 5s of fake time fixes it.
2. **Formatting churn from the previous session** — ~45 lines in
   `plant_tree_screen.dart` and the two WIP test files are in Dart 3.13's newer
   format while the rest of the repo is in the older one. Semantically neutral.
3. Oversized brand PNGs (337 KB, 382 KB) decode larger than they render.
4. `lib/_probe.dart` is a scratch file in shipped source.
5. No dark theme. Out of scope; the brief scoped it to "if currently supported".
