import 'package:flutter/widgets.dart';
import 'package:flutter_animate/flutter_animate.dart';

import '../../core/theme/app_motion.dart';

/// Reduced-motion support for `flutter_animate` chains.
///
/// The app brings its content in with chains that fade and slide a widget into
/// place, at 131 call sites. None of them honoured the platform's "remove
/// animations" setting.
///
/// Shortening the durations is not enough, and this is the trap worth
/// recording: `Animate.delay` is independent of effect duration. A chain with a
/// zero duration and a 120ms delay still renders its child at the effect's
/// *start* value for those 120ms — which for a fade means fully transparent.
/// Staggered lists made it worse, since the delay is a multiple of the row
/// index, so content someone asked to stop moving still arrived one row at a
/// time. Zeroing durations globally also meant mutating
/// `Animate.defaultDuration`, a public static, from inside a build.
///
/// So instead of trying to make the animation instant, this removes it. An
/// [Animate] exposes the widget it wraps, and the finished state of an entrance
/// is simply that widget: no opacity layer, no transform, no delay timer, no
/// controller. Append `.gated` to a chain and it resolves to one or the other.
///
/// This holds for every effect the app uses — fade, slide, scale, shake — and
/// for the one looping animation (the scan line), because a chain that is never
/// built never starts. It reads [MediaQuery] at the point of use, so it also
/// responds if the setting changes while the app is running.
extension ReducedMotionGate on Animate {
  /// This chain, or the plain widget underneath it when motion is switched off.
  Widget get gated => _MotionGate(this);
}

class _MotionGate extends StatelessWidget {
  const _MotionGate(this.animated);

  final Animate animated;

  @override
  Widget build(BuildContext context) =>
      AppMotion.of(context) ? animated.child : animated;
}
