import 'package:dhara/core/theme/app_colors.dart';
import 'package:dhara/data/models/profile.dart';
import 'package:dhara/data/models/reward.dart';
import 'package:dhara/state/auth_controller.dart';
import 'package:dhara/state/leaderboard_controller.dart';
import 'package:dhara/ui/screens/leaderboard/badges_screen.dart';
import 'package:dhara/core/theme/app_theme.dart';
import 'package:dhara/ui/widgets/common.dart';
import 'package:dhara/ui/widgets/stats.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// Phone sizes worth caring about, in logical pixels.
///
/// `small` is a 5" budget Android, which is still the floor for this audience.
/// `tall` is a modern 20:9 handset.
const sizes = <String, Size>{
  'small': Size(320, 568),
  'common': Size(360, 800),
  'tall': Size(412, 915),
};

/// Text scales to clear. 2.0 and 3.0 are reachable through Android's
/// accessibility font size and display size settings together.
const scales = <double>[0.9, 1.0, 1.3, 2.0, 3.0];

/// Pumps [child] at a given size and text scale and returns any layout error.
///
/// A `RenderFlex` overflow is reported through `FlutterError`, which the test
/// binding records; `takeException` is how we see it. Returning it rather than
/// asserting inside lets each caller name what it was checking.
Future<Object?> layoutAt(
  WidgetTester tester,
  Widget child, {
  required Size size,
  required double scale,
}) async {
  tester.view.physicalSize = size * tester.view.devicePixelRatio;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    MaterialApp(
      theme: AppTheme.light(),
      home: MediaQuery(
        data: MediaQueryData(size: size, textScaler: TextScaler.linear(scale)),
        child: Scaffold(
          backgroundColor: AppColors.canvas,
          body: SingleChildScrollView(child: child),
        ),
      ),
    ),
  );
  await tester.pump();
  return tester.takeException();
}

void main() {
  // The four tiles the dashboard shows under "Your impact". These are the ones
  // that used to overflow, and the reason text scaling was capped at 1.3x.
  List<Widget> impactTiles() => const [
    StatTile(label: 'Trees alive', value: '12', emoji: '\u{1F333}'),
    StatTile(
      label: 'Items returned',
      value: '148',
      emoji: '\u{267B}',
      tint: AppColors.info,
    ),
    StatTile(
      label: 'CO\u2082 offset',
      value: '24 kg',
      emoji: '\u{1F32B}',
      tint: AppColors.teal,
    ),
    StatTile(
      label: 'Earned all time',
      value: '1240',
      emoji: '\u{2B50}',
      tint: AppColors.amber,
    ),
  ];

  group('StatGrid absorbs large text', () {
    for (final entry in sizes.entries) {
      for (final scale in scales) {
        testWidgets('${entry.key} at ${scale}x does not overflow', (
          tester,
        ) async {
          final error = await layoutAt(
            tester,
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              child: StatGrid(tiles: impactTiles()),
            ),
            size: entry.value,
            scale: scale,
          );

          expect(
            error,
            isNull,
            reason:
                'StatGrid overflowed at ${entry.key} ${entry.value} and '
                '${scale}x text. A stat row must take its natural height.',
          );
        });
      }
    }

    // The regression guard for the bug itself: a locked cell height is what
    // used to fail, so prove the replacement is genuinely height-driven.
    testWidgets('grows taller as text scale rises', (tester) async {
      final heights = <double>[];
      for (final scale in [1.0, 2.0]) {
        await layoutAt(
          tester,
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 20),
            child: StatGrid(tiles: impactTiles()),
          ),
          size: const Size(360, 800),
          scale: scale,
        );
        heights.add(tester.getSize(find.byType(StatGrid)).height);
      }

      expect(
        heights[1],
        greaterThan(heights[0]),
        reason: 'bigger text needs a taller grid, not a clipped one',
      );
    });

    testWidgets('an odd tile count keeps its columns aligned', (tester) async {
      final error = await layoutAt(
        tester,
        StatGrid(tiles: impactTiles().take(3).toList()),
        size: const Size(360, 800),
        scale: 2.0,
      );
      expect(error, isNull);
      // Three tiles over two rows: the lone tile keeps a column's width.
      expect(find.byType(StatTile), findsNWidgets(3));
    });

    testWidgets('no tiles renders nothing rather than an empty row', (
      tester,
    ) async {
      await layoutAt(
        tester,
        const StatGrid(tiles: []),
        size: const Size(360, 800),
        scale: 1.0,
      );
      expect(tester.getSize(find.byType(StatGrid)), Size.zero);
    });
  });

  group('shared states absorb large text', () {
    final cases = <String, Widget>{
      'EmptyState': const EmptyState(
        emoji: '\u{1F333}',
        title: 'No trees registered yet',
        message:
            'You can register a tree that is already standing, or plant a new '
            'sapling and track it from the start.',
        actionLabel: 'Register an existing tree',
      ),
      'ErrorRetry': const ErrorRetry(
        message:
            'We could not reach Dhara just now. Check your connection and try '
            'again.',
      ),
      'StatusPill': const StatusPill(
        label: 'Needs a check-in',
        color: AppColors.amber,
        icon: Icons.schedule_rounded,
      ),
      'SectionHeader': const SectionHeader(
        title: 'Trees needing a check-in',
        action: 'See all',
      ),
    };

    for (final c in cases.entries) {
      for (final scale in [1.0, 2.0, 3.0]) {
        testWidgets('${c.key} at ${scale}x on a small screen', (tester) async {
          final error = await layoutAt(
            tester,
            // 320 wide is the tightest case these have to survive.
            SizedBox(width: 320, child: c.value),
            size: sizes['small']!,
            scale: scale,
          );
          expect(error, isNull, reason: '${c.key} overflowed at ${scale}x');
        });
      }
    }
  });

  // The badge catalog is a sliver grid, which must be told its cell shape
  // before it lays anything out. A fixed ratio there is the same bug as the
  // dashboard's, and it cannot be solved with intrinsic heights.
  group('badge grid absorbs large text', () {
    List<BadgeItem> catalog() => [
      for (var i = 0; i < 9; i++)
        BadgeItem(
          code: 'b$i',
          // A deliberately long title: these wrap to two lines and are what
          // pushes a locked cell over its height.
          title: 'Dedicated grove keeper $i',
          tier: const ['bronze', 'silver', 'gold', 'platinum'][i % 4],
          metric: 'trees_planted',
          threshold: (i + 1) * 5,
          earnedAt: i.isEven ? DateTime.utc(2026, 10, 1) : null,
        ),
    ];

    Future<Object?> badgesAt(
      WidgetTester tester, {
      required Size size,
      required double scale,
    }) async {
      tester.view.physicalSize = size * tester.view.devicePixelRatio;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        ProviderScope(
          overrides: [
            badgesProvider.overrideWith((ref) async => catalog()),
            badgeStatsProvider.overrideWithValue(
              const BadgeStats(
                treesPlanted: 12,
                treesAlive: 10,
                verifications: 30,
                bottlesReturned: 148,
                streak: 6,
                creditsLifetime: 1240,
              ),
            ),
            currentProfileProvider.overrideWithValue(
              const Profile(
                id: 'p1',
                userId: 'u1',
                name: 'Asha',
                email: 'asha@example.com',
                treesPlanted: 12,
                treesAlive: 10,
              ),
            ),
          ],
          child: MaterialApp(
            theme: AppTheme.light(),
            home: MediaQuery(
              data: MediaQueryData(
                size: size,
                textScaler: TextScaler.linear(scale),
              ),
              child: const BadgesScreen(),
            ),
          ),
        ),
      );
      await tester.pump();
      await tester.pump(const Duration(seconds: 1));
      return tester.takeException();
    }

    for (final scale in [1.0, 1.3, 2.0, 3.0]) {
      testWidgets('small screen at ${scale}x does not overflow', (
        tester,
      ) async {
        final error = await badgesAt(
          tester,
          size: sizes['small']!,
          scale: scale,
        );
        expect(error, isNull, reason: 'badge grid overflowed at ${scale}x');
      });
    }

    testWidgets('drops to two columns once the text is large', (tester) async {
      // Measured through the tile's own card, since each badge is one
      // DharaCard and the grid decides how wide that card gets.
      await badgesAt(tester, size: sizes['common']!, scale: 1.0);
      final threeUp = tester.getSize(find.byType(DharaCard).first).width;

      await badgesAt(tester, size: sizes['common']!, scale: 2.0);
      final twoUp = tester.getSize(find.byType(DharaCard).first).width;

      expect(
        twoUp,
        greaterThan(threeUp),
        reason: 'fewer columns means each badge is wider',
      );
    });
  });
}
