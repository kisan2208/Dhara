import 'package:confetti/confetti.dart';
import 'package:dhara/core/theme/app_motion.dart';
import 'package:dhara/ui/widgets/celebrate.dart';
import 'package:dhara/ui/widgets/common.dart';
import 'package:dhara/ui/widgets/motion.dart';
import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shimmer/shimmer.dart';

/// Wraps [child] with the platform's "remove animations" setting on or off.
///
/// The override goes in [MaterialApp.builder], not around the `home`, because
/// that is the one spot that sits *above* the [Navigator]. A sheet or dialog is
/// a new route built from the navigator's context, so an override placed any
/// lower is invisible to it — which is exactly how the award-sheet test caught
/// its own harness. `main.dart` places the real app's overrides in the same
/// position for the same reason.
Widget host(Widget child, {required bool motionOff}) => MaterialApp(
  builder: (context, navigator) => MediaQuery(
    data: MediaQuery.of(context).copyWith(disableAnimations: motionOff),
    child: navigator!,
  ),
  home: Scaffold(body: Center(child: child)),
);

/// Unmounts and lets any pending entrance-delay timers fire.
///
/// `flutter_animate` schedules a `Future.delayed` per staggered child, and a
/// timer still pending when a test ends fails it whatever the test asserted.
Future<void> settleAndUnmount(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 2));
}

void main() {
  group('AppMotion', () {
    testWidgets('reads the platform setting', (tester) async {
      late bool off;
      late bool on;

      await tester.pumpWidget(
        host(
          Builder(
            builder: (context) {
              on = AppMotion.of(context);
              return const SizedBox();
            },
          ),
          motionOff: true,
        ),
      );
      expect(on, isTrue);

      await tester.pumpWidget(
        host(
          Builder(
            builder: (context) {
              off = AppMotion.of(context);
              return const SizedBox();
            },
          ),
          motionOff: false,
        ),
      );
      expect(off, isFalse);
    });

    testWidgets('or() collapses a duration only when motion is off', (
      tester,
    ) async {
      late Duration kept;
      late Duration dropped;

      await tester.pumpWidget(
        host(
          Builder(
            builder: (context) {
              kept = AppMotion.or(context, AppDuration.card);
              return const SizedBox();
            },
          ),
          motionOff: false,
        ),
      );
      expect(kept, AppDuration.card);

      await tester.pumpWidget(
        host(
          Builder(
            builder: (context) {
              dropped = AppMotion.or(context, AppDuration.card);
              return const SizedBox();
            },
          ),
          motionOff: true,
        ),
      );
      expect(dropped, Duration.zero);
    });
  });

  group('AnimatedCounter', () {
    testWidgets('counts up to the value when motion is allowed', (
      tester,
    ) async {
      await tester.pumpWidget(
        host(const AnimatedCounter(value: 500), motionOff: false),
      );

      // Mid-flight it is showing something on the way, not the answer.
      await tester.pump(const Duration(milliseconds: 100));
      expect(find.text('500'), findsNothing);
      expect(tester.hasRunningAnimations, isTrue);

      await tester.pumpAndSettle();
      expect(find.text('500'), findsOneWidget);
    });

    testWidgets(
      'prints the final value on the first frame when motion is off',
      (tester) async {
        await tester.pumpWidget(
          host(const AnimatedCounter(value: 500), motionOff: true),
        );

        // No pump past the first frame: the number is simply there.
        expect(find.text('500'), findsOneWidget);
        expect(tester.hasRunningAnimations, isFalse);
      },
    );

    testWidgets('keeps prefix, suffix and formatter when motion is off', (
      tester,
    ) async {
      await tester.pumpWidget(
        host(
          AnimatedCounter(
            value: 1500,
            prefix: '+',
            suffix: ' credits',
            formatter: (v) => '${v ~/ 1000}k',
          ),
          motionOff: true,
        ),
      );

      expect(find.text('+1k credits'), findsOneWidget);
    });
  });

  group('ProgressRing', () {
    testWidgets('sweeps to the value when motion is allowed', (tester) async {
      await tester.pumpWidget(
        host(const ProgressRing(progress: 0.75), motionOff: false),
      );
      await tester.pump(const Duration(milliseconds: 100));
      expect(tester.hasRunningAnimations, isTrue);

      await tester.pumpAndSettle();
      expect(tester.hasRunningAnimations, isFalse);
    });

    testWidgets('lands on the value immediately when motion is off', (
      tester,
    ) async {
      await tester.pumpWidget(
        host(const ProgressRing(progress: 0.75), motionOff: true),
      );
      expect(tester.hasRunningAnimations, isFalse);
    });
  });

  group('LoadingList', () {
    testWidgets('shimmers while loading when motion is allowed', (
      tester,
    ) async {
      await tester.pumpWidget(
        host(const LoadingList(count: 3), motionOff: false),
      );
      expect(find.byType(Shimmer), findsOneWidget);
    });

    // The shimmer repeats for as long as the load takes, which makes it the one
    // animation here that can run without end. It is the first thing that
    // should stop.
    testWidgets('drops the repeating sweep when motion is off', (tester) async {
      await tester.pumpWidget(
        host(const LoadingList(count: 3), motionOff: true),
      );
      expect(find.byType(Shimmer), findsNothing);
      expect(tester.hasRunningAnimations, isFalse);
    });

    testWidgets('still announces itself as loading either way', (tester) async {
      final handle = tester.ensureSemantics();

      for (final off in [false, true]) {
        await tester.pumpWidget(
          host(const LoadingList(count: 2), motionOff: off),
        );
        expect(
          find.bySemanticsLabel('Loading'),
          findsOneWidget,
          reason: 'motionOff=$off',
        );
      }

      handle.dispose();
    });
  });

  group('DharaCard press feedback', () {
    testWidgets('scales on press when motion is allowed', (tester) async {
      await tester.pumpWidget(
        host(
          DharaCard(onTap: () {}, child: const Text('Tap me')),
          motionOff: false,
        ),
      );

      final scale = tester.widget<AnimatedScale>(find.byType(AnimatedScale));
      expect(scale.duration, AppDuration.press);

      final gesture = await tester.startGesture(
        tester.getCenter(find.text('Tap me')),
      );
      await tester.pump();
      expect(
        tester.widget<AnimatedScale>(find.byType(AnimatedScale)).scale,
        lessThan(1.0),
      );
      await gesture.up();
      await tester.pumpAndSettle();
    });

    testWidgets('stays still on press when motion is off, and still fires', (
      tester,
    ) async {
      var taps = 0;
      await tester.pumpWidget(
        host(
          DharaCard(onTap: () => taps++, child: const Text('Tap me')),
          motionOff: true,
        ),
      );

      final gesture = await tester.startGesture(
        tester.getCenter(find.text('Tap me')),
      );
      await tester.pump();
      // No scale, no duration — but the card is still a working button.
      final scale = tester.widget<AnimatedScale>(find.byType(AnimatedScale));
      expect(scale.scale, 1.0);
      expect(scale.duration, Duration.zero);

      await gesture.up();
      await tester.pumpAndSettle();
      expect(taps, 1);
    });
  });

  group('award sheet', () {
    Future<void> open(WidgetTester tester, {required bool motionOff}) async {
      await tester.pumpWidget(
        host(
          Builder(
            builder: (context) => ElevatedButton(
              onPressed: () => showAwardSheet(
                context,
                title: 'Tree registered',
                credits: 12,
              ),
              child: const Text('go'),
            ),
          ),
          motionOff: motionOff,
        ),
      );
      await tester.tap(find.text('go'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));
    }

    testWidgets('celebrates with confetti when motion is allowed', (
      tester,
    ) async {
      await open(tester, motionOff: false);

      expect(find.byType(ConfettiWidget), findsOneWidget);
      expect(find.text('Tree registered'), findsOneWidget);
      await settleAndUnmount(tester);
    });

    // Fourteen particles under gravity is precisely what "reduce motion" is
    // asking us not to do. The award itself still has to be legible.
    testWidgets('keeps the award but drops the confetti when motion is off', (
      tester,
    ) async {
      await open(tester, motionOff: true);

      expect(find.byType(ConfettiWidget), findsNothing);
      expect(find.text('Tree registered'), findsOneWidget);
      // The credit total is readable straight away rather than counting up.
      expect(find.text('12'), findsOneWidget);
      await settleAndUnmount(tester);
    });
  });

  group('entrance gate', () {
    // MaterialApp contributes FadeTransitions of its own for route changes, so
    // every finder here is scoped to the widget under test.
    const subject = Key('subject');
    Finder inSubject(Type type) =>
        find.descendant(of: find.byKey(subject), matching: find.byType(type));

    Widget probe(Widget child, {required bool motionOff}) => host(
      KeyedSubtree(key: subject, child: child),
      motionOff: motionOff,
    );

    // The failure the gate exists for. A chain with a delay renders its child
    // at the effect's start value until the delay elapses, so a faded entrance
    // is fully transparent for that whole time. Shortening durations does not
    // touch it.
    testWidgets('an ungated delayed entrance is invisible meanwhile', (
      tester,
    ) async {
      await tester.pumpWidget(
        probe(
          const Text(
            'Your impact',
          ).animate(delay: Duration(milliseconds: 300)).fadeIn(),
          motionOff: true,
        ),
      );
      await tester.pump();

      // In the tree, but not on screen.
      expect(find.text('Your impact'), findsOneWidget);
      final fade = tester.widget<FadeTransition>(inSubject(FadeTransition));
      expect(fade.opacity.value, 0.0);
      await settleAndUnmount(tester);
    });

    testWidgets('a gated entrance is fully visible on the first frame', (
      tester,
    ) async {
      await tester.pumpWidget(
        probe(
          const Text(
            'Your impact',
          ).animate(delay: Duration(milliseconds: 300)).fadeIn().gated,
          motionOff: true,
        ),
      );
      await tester.pump();

      expect(find.text('Your impact'), findsOneWidget);
      // No opacity layer and no transform: the gate resolved to the plain
      // child, so there is nothing to be part-way through.
      expect(inSubject(FadeTransition), findsNothing);
      expect(inSubject(SlideTransition), findsNothing);
      expect(tester.hasRunningAnimations, isFalse);
    });

    testWidgets('a gated entrance still animates when motion is allowed', (
      tester,
    ) async {
      await tester.pumpWidget(
        probe(
          const Text('Your impact')
              .animate(delay: const Duration(milliseconds: 100))
              .fadeIn()
              .slideY(begin: 0.15, end: 0)
              .gated,
          motionOff: false,
        ),
      );
      await tester.pump(const Duration(milliseconds: 150));

      expect(inSubject(FadeTransition), findsOneWidget);
      expect(tester.hasRunningAnimations, isTrue);
      await settleAndUnmount(tester);
    });

    // Staggered lists were the worst case: the delay is a multiple of the row
    // index, so rows kept arriving one at a time however short each one was.
    testWidgets('a staggered list arrives at once when motion is off', (
      tester,
    ) async {
      Widget list({required bool motionOff}) => probe(
        Column(
          children: [
            for (final (i, label) in ['one', 'two', 'three'].indexed)
              Text(label)
                  .animate(delay: Duration(milliseconds: 200 * (i + 1)))
                  .fadeIn()
                  .gated,
          ],
        ),
        motionOff: motionOff,
      );

      await tester.pumpWidget(list(motionOff: true));
      await tester.pump();
      expect(inSubject(FadeTransition), findsNothing);
      for (final l in ['one', 'two', 'three']) {
        expect(find.text(l), findsOneWidget);
      }
      expect(tester.hasRunningAnimations, isFalse);

      // And the stagger is intact for everyone else.
      await tester.pumpWidget(list(motionOff: false));
      await tester.pump();
      expect(inSubject(FadeTransition), findsNWidgets(3));
      await settleAndUnmount(tester);
    });

    // The scan reticle is the app's only looping animation. A chain that is
    // never built never starts a ticker.
    testWidgets('a looping chain does not run when motion is off', (
      tester,
    ) async {
      await tester.pumpWidget(
        probe(
          Container(width: 40, height: 2, color: const Color(0xFF000000))
              .animate(onPlay: (c) => c.repeat(reverse: true))
              .slideY(
                begin: 0,
                end: 4,
                duration: const Duration(milliseconds: 1800),
              )
              .gated,
          motionOff: true,
        ),
      );
      await tester.pump(const Duration(seconds: 1));
      expect(tester.hasRunningAnimations, isFalse);
    });
  });
}
