import 'package:flutter/widgets.dart';

/// The spacing scale.
///
/// Before this existed, `SizedBox(height:)` in `lib/ui/` used twenty different
/// values (2 through 40, including 9, 11, 13 and 15) and `EdgeInsets.all()`
/// another twelve. Nothing was wrong with any single number; the problem was
/// that each one was decided at its own call site, so the difference between 13
/// and 14 padding carried no meaning and drifted further with every screen.
///
/// This is a 4pt scale with 2pt half-steps, chosen to cover the values already
/// in use so that adopting a token never moves a pixel.
///
/// Existing screens are migrated opportunistically rather than in one sweep — a
/// 300-call-site find-and-replace produces a large diff, no visible change and
/// a real chance of a typo. New and refactored code uses the scale.
class AppSpace {
  const AppSpace._();

  /// 2 — hairline gap, label to value.
  static const hair = 2.0;

  /// 4 — tight pairing.
  static const xxs = 4.0;

  /// 6 — icon to its label.
  static const xs = 6.0;

  /// 8 — within a component.
  static const sm = 8.0;

  /// 12 — between related rows.
  static const md = 12.0;

  /// 14 — the app's most common list gap.
  static const listGap = 14.0;

  /// 16 — between components.
  static const lg = 16.0;

  /// 18 — standard card padding.
  static const cardPad = 18.0;

  /// 20 — screen side margin.
  static const gutter = 20.0;

  /// 24 — above a section heading.
  static const xl = 24.0;

  /// 32 — between major blocks; empty-state padding.
  static const xxl = 32.0;

  /// 40 — end-of-scroll breathing room.
  static const xxxl = 40.0;

  /// The horizontal inset every screen's content sits within.
  static const screenH = EdgeInsets.symmetric(horizontal: gutter);

  /// Standard card interior.
  static const card = EdgeInsets.all(cardPad);
}

/// Corner radii.
///
/// `lib/` held 99 `BorderRadius.circular()` literals. These are the values that
/// were actually in use, named by the surface they belong to, so a new card
/// cannot accidentally be 19.
class AppRadius {
  const AppRadius._();

  /// 12 — chips, small tiles, icon plates.
  static const chip = 12.0;

  /// 16 — buttons and text fields. Matches `AppTheme`.
  static const control = 16.0;

  /// 18 — the selected tab's backing.
  static const tab = 18.0;

  /// 20 — cards. Matches `DharaCard` and `AppTheme`'s card shape.
  static const card = 20.0;

  /// 24 — dialogs.
  static const dialog = 24.0;

  /// 26 — the floating bottom bar.
  static const bar = 26.0;

  /// 28 — bottom sheets.
  static const sheet = 28.0;

  /// 30 — the gradient hero header's lower corners.
  static const hero = 30.0;

  /// Fully rounded: status pills.
  static const pill = 999.0;
}

/// Icon sizes.
///
/// Four steps. An icon that needs a fifth size usually wants a different
/// layout.
class AppIconSize {
  const AppIconSize._();

  /// 13 — inside a status pill.
  static const pill = 13.0;

  /// 18 — inline with text, button leading icons.
  static const inline = 18.0;

  /// 23 — bottom bar tabs.
  static const tab = 23.0;

  /// 44 — empty and error state illustrations.
  static const hero = 44.0;
}

/// The minimum comfortable tap target.
///
/// Material asks for 48. Anything interactive smaller than this needs a
/// surrounding hit area, not a smaller finger.
const double kMinTapTarget = 48.0;
