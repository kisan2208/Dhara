import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shimmer/shimmer.dart';

import '../../core/theme/app_colors.dart';
import '../../core/theme/app_motion.dart';
import '../../core/theme/app_spacing.dart';
import '../../core/utils/haptics.dart';

/// Card with the app's standard elevation-free, outlined look.
class DharaCard extends StatelessWidget {
  const DharaCard({
    super.key,
    required this.child,
    this.padding = const EdgeInsets.all(18),
    this.onTap,
    this.gradient,
    this.color,
    this.border = true,
    this.radius = 20,
  });

  final Widget child;
  final EdgeInsetsGeometry padding;
  final VoidCallback? onTap;
  final List<Color>? gradient;
  final Color? color;
  final bool border;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final decoration = BoxDecoration(
      color: gradient == null ? (color ?? AppColors.surface) : null,
      gradient: gradient != null
          ? LinearGradient(
              colors: gradient!,
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
            )
          : null,
      borderRadius: BorderRadius.circular(radius),
      border: border && gradient == null
          ? Border.all(color: AppColors.outline)
          : null,
      boxShadow: gradient != null
          ? [
              BoxShadow(
                color: gradient!.last.withValues(alpha: 0.28),
                blurRadius: 22,
                offset: const Offset(0, 10),
              ),
            ]
          : null,
    );

    final body = DecoratedBox(
      decoration: decoration,
      child: Padding(padding: padding, child: child),
    );

    if (onTap == null) return body;

    return _Pressable(onTap: onTap!, radius: radius, child: body);
  }
}

/// Scales down slightly on press and fires a light haptic. Used for anything
/// tappable that is not a standard button.
class _Pressable extends StatefulWidget {
  const _Pressable({
    required this.child,
    required this.onTap,
    this.radius = 20,
  });

  final Widget child;
  final VoidCallback onTap;
  final double radius;

  @override
  State<_Pressable> createState() => _PressableState();
}

class _PressableState extends State<_Pressable> {
  bool _down = false;

  @override
  Widget build(BuildContext context) {
    return GestureDetector(
      onTapDown: (_) => setState(() => _down = true),
      onTapCancel: () => setState(() => _down = false),
      onTapUp: (_) => setState(() => _down = false),
      onTap: () {
        Haptics.tap();
        widget.onTap();
      },
      child: AnimatedScale(
        // A press that does not visibly respond feels broken, so when motion is
        // switched off the haptic and the ripple-free tap still land — there is
        // simply no scale to animate.
        scale: _down && !AppMotion.of(context) ? 0.97 : 1,
        duration: AppMotion.or(context, AppDuration.press),
        curve: AppCurve.press,
        child: widget.child,
      ),
    );
  }
}

class PressableScale extends StatelessWidget {
  const PressableScale({
    super.key,
    required this.child,
    required this.onTap,
    this.radius = 20,
  });

  final Widget child;
  final VoidCallback onTap;
  final double radius;

  @override
  Widget build(BuildContext context) =>
      _Pressable(onTap: onTap, radius: radius, child: child);
}

/// Counts up to [value] whenever it changes, so credit awards feel earned.
///
/// Flutter's own [TweenAnimationBuilder] already animates from the previously
/// displayed value: on every rebuild it resets the tween's `begin` to whatever
/// the animation currently evaluates to. Passing `begin: 0` therefore gives a
/// count-up on first appearance and a smooth delta on later changes.
///
/// With motion switched off it prints the number and stops there. A figure that
/// races through two hundred intermediate values is unreadable to anyone who
/// asked the system to hold still, and a credit balance is information first.
class AnimatedCounter extends StatelessWidget {
  const AnimatedCounter({
    super.key,
    required this.value,
    this.style,
    this.duration = AppDuration.count,
    this.prefix = '',
    this.suffix = '',
    this.formatter,
  });

  final int value;
  final TextStyle? style;
  final Duration duration;
  final String prefix;
  final String suffix;
  final String Function(int)? formatter;

  String _text(int shown) =>
      '$prefix${formatter?.call(shown) ?? '$shown'}$suffix';

  @override
  Widget build(BuildContext context) {
    if (AppMotion.of(context)) {
      return Text(_text(value), style: style);
    }

    return TweenAnimationBuilder<int>(
      tween: IntTween(begin: 0, end: value),
      duration: duration,
      curve: AppCurve.enter,
      builder: (context, shown, _) => Text(_text(shown), style: style),
    );
  }
}

/// Circular progress used for vesting and level progress.
class ProgressRing extends StatelessWidget {
  const ProgressRing({
    super.key,
    required this.progress,
    this.size = 64,
    this.thickness = 7,
    this.color = AppColors.green,
    this.track = AppColors.surfaceMuted,
    this.child,
    this.semanticLabel,
  });

  final double progress;
  final double size;
  final double thickness;
  final Color color;
  final Color track;
  final Widget? child;

  /// What the ring is measuring, for a screen reader — "Vesting progress",
  /// "Level progress". The percentage is announced from [progress], so this
  /// only needs to name the thing.
  final String? semanticLabel;

  @override
  Widget build(BuildContext context) {
    final target = progress.clamp(0.0, 1.0);

    return Semantics(
      label: semanticLabel,
      value: '${(target * 100).round()}%',
      // The ring's own centre label would otherwise be read a second time,
      // right after the percentage this node already announced.
      child: ExcludeSemantics(
        child: TweenAnimationBuilder<double>(
          tween: Tween<double>(begin: 0, end: target),
          // Zero, not a separate branch: the arc still has to land on [target],
          // so the only thing motion preference changes is how long it takes.
          duration: AppMotion.or(context, AppDuration.sweep),
          curve: AppCurve.enter,
          builder: (context, shown, _) => SizedBox(
            width: size,
            height: size,
            child: CustomPaint(
              painter: _RingPainter(
                progress: shown,
                thickness: thickness,
                color: color,
                track: track,
              ),
              child: Center(child: child),
            ),
          ),
        ),
      ),
    );
  }
}

class _RingPainter extends CustomPainter {
  _RingPainter({
    required this.progress,
    required this.thickness,
    required this.color,
    required this.track,
  });

  final double progress;
  final double thickness;
  final Color color;
  final Color track;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = (math.min(size.width, size.height) - thickness) / 2;

    final trackPaint = Paint()
      ..color = track
      ..style = PaintingStyle.stroke
      ..strokeWidth = thickness
      ..strokeCap = StrokeCap.round;

    final progressPaint = Paint()
      ..shader = SweepGradient(
        colors: [color.withValues(alpha: 0.65), color],
        startAngle: -math.pi / 2,
        endAngle: 3 * math.pi / 2,
      ).createShader(Rect.fromCircle(center: center, radius: radius))
      ..style = PaintingStyle.stroke
      ..strokeWidth = thickness
      ..strokeCap = StrokeCap.round;

    canvas.drawCircle(center, radius, trackPaint);
    if (progress > 0) {
      canvas.drawArc(
        Rect.fromCircle(center: center, radius: radius),
        -math.pi / 2,
        2 * math.pi * progress,
        false,
        progressPaint,
      );
    }
  }

  @override
  bool shouldRepaint(_RingPainter old) =>
      old.progress != progress || old.color != color;
}

class StatTile extends StatelessWidget {
  const StatTile({
    super.key,
    required this.label,
    required this.value,
    this.emoji,
    this.icon,
    this.tint = AppColors.green,
    this.onTap,
  });

  final String label;
  final String value;
  final String? emoji;
  final IconData? icon;
  final Color tint;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      onTap: onTap,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 16),
      // One node instead of three. Read separately a tile announced its emoji
      // ("deciduous tree"), then a bare number, then a label — and the number
      // was meaningless by the time the label arrived. The Semantics sits
      // inside the card so the card's own tap action is untouched.
      child: Semantics(
        label: '$label, $value',
        excludeSemantics: true,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Container(
              width: 38,
              height: 38,
              decoration: BoxDecoration(
                color: tint.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(AppRadius.chip),
              ),
              child: Center(
                child: emoji != null
                    ? Text(emoji!, style: const TextStyle(fontSize: 19))
                    : Icon(icon ?? Icons.eco_rounded, size: 20, color: tint),
              ),
            ),
            const SizedBox(height: AppSpace.md),
            Text(
              value,
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
                color: AppColors.forest,
              ),
            ),
            const SizedBox(height: AppSpace.hair),
            Text(
              label,
              style: Theme.of(
                context,
              ).textTheme.bodySmall?.copyWith(color: AppColors.inkSoft),
            ),
          ],
        ),
      ),
    );
  }
}

class SectionHeader extends StatelessWidget {
  const SectionHeader({
    super.key,
    required this.title,
    this.action,
    this.onAction,
    this.padding = const EdgeInsets.fromLTRB(20, 24, 20, 12),
  });

  final String title;
  final String? action;
  final VoidCallback? onAction;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    final title = Text(
      this.title,
      style: Theme.of(context).textTheme.titleMedium?.copyWith(
        fontWeight: FontWeight.w800,
        color: AppColors.forest,
      ),
    );

    final button = action == null
        ? null
        : TextButton(
            onPressed: onAction == null
                ? null
                : () {
                    Haptics.tap();
                    onAction!();
                  },
            child: Text(action!),
          );

    // Side by side normally; stacked once the text is large enough that a
    // heading and its action cannot share a line on a narrow phone. Squeezing
    // both at 2x costs the heading most of its width, and ellipsising a section
    // heading is worse than giving it its own line.
    final stacked = MediaQuery.textScalerOf(context).scale(1) > 1.6;

    return Padding(
      padding: padding,
      child: stacked
          ? Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                title,
                if (button != null)
                  Align(alignment: Alignment.centerLeft, child: button),
              ],
            )
          : Row(
              children: [
                Expanded(child: title),
                ?button,
              ],
            ),
    );
  }
}

class EmptyState extends StatelessWidget {
  const EmptyState({
    super.key,
    required this.emoji,
    required this.title,
    required this.message,
    this.actionLabel,
    this.onAction,
  });

  final String emoji;
  final String title;
  final String message;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Container(
              width: 88,
              height: 88,
              decoration: BoxDecoration(
                color: AppColors.surfaceMuted,
                shape: BoxShape.circle,
              ),
              child: Center(
                child: Text(emoji, style: const TextStyle(fontSize: 38)),
              ),
            ),
            const SizedBox(height: 20),
            Text(
              title,
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w800,
                color: AppColors.forest,
              ),
            ),
            const SizedBox(height: 8),
            Text(
              message,
              textAlign: TextAlign.center,
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: AppColors.inkSoft),
            ),
            if (actionLabel != null && onAction != null) ...[
              const SizedBox(height: 22),
              FilledButton(
                onPressed: () {
                  Haptics.press();
                  onAction!();
                },
                style: FilledButton.styleFrom(minimumSize: const Size(200, 52)),
                child: Text(actionLabel!),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Skeleton placeholders for a list that is still loading.
///
/// The shimmer sweep repeats for as long as the load takes, which makes it the
/// one animation in the app that can run indefinitely. With motion switched off
/// the bars are drawn flat and still — the layout is what communicates "content
/// is coming", and the sweep was only ever decoration on top of it.
class LoadingList extends StatelessWidget {
  const LoadingList({super.key, this.count = 4, this.height = 96});

  final int count;
  final double height;

  @override
  Widget build(BuildContext context) {
    final bars = Column(
      children: List.generate(
        count,
        (i) => Container(
          height: height,
          margin: const EdgeInsets.fromLTRB(
            AppSpace.gutter,
            0,
            AppSpace.gutter,
            AppSpace.listGap,
          ),
          decoration: BoxDecoration(
            color: Colors.white,
            borderRadius: BorderRadius.circular(AppRadius.card),
          ),
        ),
      ),
    );

    if (AppMotion.of(context)) {
      // Flat bars need their own fill: the shimmer was supplying the visible
      // tone, and plain white on white canvas would read as nothing at all.
      return Semantics(
        label: 'Loading',
        child: ColorFiltered(
          colorFilter: const ColorFilter.mode(
            AppColors.surfaceMuted,
            BlendMode.srcIn,
          ),
          child: bars,
        ),
      );
    }

    return Semantics(
      label: 'Loading',
      child: Shimmer.fromColors(
        baseColor: AppColors.surfaceMuted,
        highlightColor: Colors.white,
        child: bars,
      ),
    );
  }
}

class ErrorRetry extends StatelessWidget {
  const ErrorRetry({super.key, required this.message, this.onRetry});

  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            const Icon(
              Icons.cloud_off_rounded,
              size: 44,
              color: AppColors.inkFaint,
            ),
            const SizedBox(height: 14),
            Text(
              message,
              textAlign: TextAlign.center,
              style: Theme.of(
                context,
              ).textTheme.bodyMedium?.copyWith(color: AppColors.inkSoft),
            ),
            if (onRetry != null) ...[
              const SizedBox(height: 18),
              OutlinedButton.icon(
                onPressed: () {
                  Haptics.tap();
                  onRetry!();
                },
                icon: const Icon(Icons.refresh_rounded, size: 18),
                label: const Text('Try again'),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size(160, 48),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

/// Chip that communicates state (alive, needs check-in, in review).
class StatusPill extends StatelessWidget {
  const StatusPill({
    super.key,
    required this.label,
    required this.color,
    this.icon,
    this.compact = false,
  });

  final String label;
  final Color color;
  final IconData? icon;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: compact ? 8 : 11,
        vertical: compact ? 4 : 6,
      ),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (icon != null) ...[
            Icon(icon, size: compact ? 11 : 13, color: color),
            const SizedBox(width: 4),
          ],
          // Flexible, so a long status in a narrow row wraps and makes the pill
          // taller instead of overflowing it. Not ellipsised: these labels are
          // the only non-colour signal of state, so losing their tail would
          // leave colour carrying the meaning on its own.
          Flexible(
            child: Text(
              label,
              style: TextStyle(
                color: color,
                fontSize: compact ? 10.5 : 12,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

void showSnack(
  BuildContext context,
  String message, {
  bool isError = false,
  Duration duration = const Duration(seconds: 3),
}) {
  if (!context.mounted) return;
  ScaffoldMessenger.of(context)
    ..clearSnackBars()
    ..showSnackBar(
      SnackBar(
        content: Row(
          children: [
            Icon(
              isError
                  ? Icons.error_outline_rounded
                  : Icons.check_circle_outline_rounded,
              color: isError ? const Color(0xFFFFB4B4) : AppColors.lime,
              size: 20,
            ),
            const SizedBox(width: 10),
            Expanded(child: Text(message)),
          ],
        ),
        duration: duration,
        backgroundColor: isError
            ? const Color(0xFF43231F)
            : AppColors.forestInk,
      ),
    );
}

/// Locks the screen while a server call is in flight.
Future<T?> runBlocking<T>(
  BuildContext context,
  Future<T> Function() task, {
  String message = 'Working on it',
}) async {
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    barrierColor: Colors.black38,
    builder: (_) => Center(
      child: DharaCard(
        padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 22),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(
              width: 22,
              height: 22,
              child: CircularProgressIndicator(strokeWidth: 2.4),
            ),
            const SizedBox(width: 16),
            Text(message),
          ],
        ),
      ),
    ),
  );

  try {
    final result = await task();
    return result;
  } finally {
    if (context.mounted) Navigator.of(context, rootNavigator: true).pop();
  }
}

class BrandLogo extends StatelessWidget {
  const BrandLogo({super.key, this.size = 96});

  final double size;

  @override
  Widget build(BuildContext context) {
    return Image.asset(
      'assets/brand/logo.png',
      width: size,
      height: size,
      fit: BoxFit.contain,
      filterQuality: FilterQuality.medium,
    );
  }
}

/// Full-bleed gradient header used at the top of the main tabs.
class GradientHeader extends StatelessWidget {
  const GradientHeader({
    super.key,
    required this.child,
    this.height,
    this.padding = const EdgeInsets.fromLTRB(20, 16, 20, 24),
  });

  final Widget child;
  final double? height;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) {
    return Container(
      height: height,
      width: double.infinity,
      decoration: const BoxDecoration(
        gradient: LinearGradient(
          colors: AppColors.heroGradient,
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
        ),
        borderRadius: BorderRadius.vertical(bottom: Radius.circular(30)),
      ),
      child: SafeArea(
        bottom: false,
        child: Padding(padding: padding, child: child),
      ),
    );
  }
}

/// Keeps the status bar icons legible over the dark gradient headers.
class LightStatusBar extends StatelessWidget {
  const LightStatusBar({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) {
    return AnnotatedRegion<SystemUiOverlayStyle>(
      value: const SystemUiOverlayStyle(
        statusBarColor: Colors.transparent,
        statusBarIconBrightness: Brightness.light,
        statusBarBrightness: Brightness.dark,
      ),
      child: child,
    );
  }
}
