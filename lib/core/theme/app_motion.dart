import 'package:flutter/widgets.dart';

/// How long things take to move.
///
/// Every value here is one that was already in use somewhere in the app; this
/// file names them rather than changing them, so adopting a token is a no-op
/// visually. The point is that the next person reaching for "about a quarter of
/// a second" picks [card] instead of inventing 230ms.
///
/// Durations are grouped by *what the motion is for*, not by length. Two
/// interactions that feel like the same kind of change should share a token
/// even if one could get away with being faster.
class AppDuration {
  const AppDuration._();

  /// Touch feedback: the press scale on cards and tiles.
  static const press = Duration(milliseconds: 120);

  /// A small property change inside a component — a colour, a label weight.
  static const state = Duration(milliseconds: 180);

  /// A card or tab changing state. Also the bottom bar's selection shift.
  static const card = Duration(milliseconds: 240);

  /// Entering or leaving a screen.
  static const screen = Duration(milliseconds: 280);

  /// A one-shot entrance: content fading and rising into place on mount.
  static const entrance = Duration(milliseconds: 350);

  /// A progress arc or bar travelling to a new value.
  static const sweep = Duration(milliseconds: 900);

  /// A number counting to a newly loaded value.
  static const count = Duration(milliseconds: 850);

  /// A success moment — the award sheet's badge and total.
  static const celebrate = Duration(milliseconds: 1100);
}

/// Easing curves, named by intent.
///
/// Deliberately a short list. Reaching for a different curve per interaction is
/// how an app stops feeling like one app.
class AppCurve {
  const AppCurve._();

  /// Press and release. Fast out, no overshoot — overshoot on a press reads as
  /// lag.
  static const press = Curves.easeOut;

  /// Anything arriving: entrances, counters, progress.
  static const enter = Curves.easeOutCubic;

  /// Anything leaving.
  static const exit = Curves.easeInCubic;

  /// A deliberate accent, used sparingly: the selected tab's lift and the
  /// award badge. The slight overshoot is the point.
  static const accent = Curves.easeOutBack;

  /// Symmetrical change where neither end is an arrival or a departure.
  static const standard = Curves.easeInOut;
}

/// Reduced-motion support.
///
/// Android's "Remove animations" and iOS's "Reduce Motion" both surface through
/// [MediaQueryData.disableAnimations]. Flutter honours it for its own route
/// transitions, but *not* for implicit animations, custom painters or
/// `flutter_animate` — those keep running unless the widget checks. Several
/// people need that setting respected, and a shimmer that loops for as long as
/// a screen is loading is the worst offender.
///
/// Use [of] to decide, and [or] to pick a duration:
///
/// ```dart
/// AnimatedContainer(
///   duration: AppMotion.or(context, AppDuration.card),
///   ...
/// )
/// ```
///
/// A zero duration is what makes this work for implicit animations: the widget
/// still rebuilds and still ends in the right place, it just gets there on the
/// same frame. That keeps one code path instead of two.
class AppMotion {
  const AppMotion._();

  /// Whether the user has asked the platform to stop animating.
  static bool of(BuildContext context) =>
      MediaQuery.disableAnimationsOf(context);

  /// [wanted], or no time at all when motion is switched off.
  static Duration or(BuildContext context, Duration wanted) =>
      of(context) ? Duration.zero : wanted;
}
