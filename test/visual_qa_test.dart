import 'dart:io';

import 'package:dhara/core/theme/app_colors.dart';
import 'package:dhara/core/theme/app_theme.dart';
import 'package:dhara/ui/screens/trees/add_tree_sheet.dart';
import 'package:dhara/ui/widgets/celebrate.dart';
import 'package:dhara/ui/widgets/common.dart';
import 'package:dhara/ui/widgets/stats.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Renders components and writes them to `docs/ui_ux_screenshots/` so the
/// design can be reviewed as pixels rather than as source.
///
/// Refresh them with:
///
/// ```sh
/// flutter test test/visual_qa_test.dart --update-goldens
/// ```
///
/// These are review artefacts first and regression guards second.
///
/// A note on the type. The app sets Plus Jakarta Sans through `google_fonts`,
/// which fetches over the network; a widget test has no network, so every
/// string rendered as a filled box and the first run of these shots was
/// unreadable. Roboto ships inside the Flutter SDK, so it is loaded here and
/// applied over the theme. Judge layout, spacing, hierarchy, colour and
/// alignment from these — the letterforms are not the shipping ones.
const _dir = '../docs/ui_ux_screenshots';

/// Registers Roboto from the SDK's bundled artefacts as a usable test font.
///
/// The directory is found by walking up from the test runner's own executable
/// rather than hard-coded: `flutter_tester` sits a few levels under
/// `bin/cache/artifacts`, and exactly how many has changed between SDK
/// versions.
Future<void> loadTestFont() async {
  Directory? fonts;
  var probe = File(Platform.resolvedExecutable).parent;
  for (var i = 0; i < 6; i++) {
    final candidate = Directory('${probe.path}/material_fonts');
    if (candidate.existsSync()) {
      fonts = candidate;
      break;
    }
    probe = probe.parent;
  }
  if (fonts == null) return;

  final loader = FontLoader('Roboto');
  var added = 0;
  for (final name in const [
    'Roboto-Regular.ttf',
    'Roboto-Medium.ttf',
    'Roboto-Bold.ttf',
    'Roboto-Black.ttf',
  ]) {
    final file = File('${fonts.path}/$name');
    if (!file.existsSync()) continue;
    loader.addFont(Future.value(file.readAsBytesSync().buffer.asByteData()));
    added++;
  }
  if (added > 0) await loader.load();
}

/// The app's theme with the test font substituted for the networked one.
///
/// `textTheme` alone is not enough: `AppTheme` names Plus Jakarta Sans
/// explicitly on the button, app bar, chip and snackbar styles too, and those
/// kept rendering as empty boxes in the first readable run of these shots.
ThemeData shotTheme() {
  final base = AppTheme.light();
  TextStyle? r(TextStyle? s) => s?.copyWith(fontFamily: 'Roboto');

  return base.copyWith(
    textTheme: base.textTheme.apply(fontFamily: 'Roboto'),
    primaryTextTheme: base.primaryTextTheme.apply(fontFamily: 'Roboto'),
    appBarTheme: base.appBarTheme.copyWith(
      titleTextStyle: r(base.appBarTheme.titleTextStyle),
    ),
    textButtonTheme: TextButtonThemeData(
      style: base.textButtonTheme.style?.copyWith(
        textStyle: WidgetStatePropertyAll(
          r(base.textButtonTheme.style?.textStyle?.resolve({})),
        ),
      ),
    ),
    filledButtonTheme: FilledButtonThemeData(
      style: base.filledButtonTheme.style?.copyWith(
        textStyle: WidgetStatePropertyAll(
          r(base.filledButtonTheme.style?.textStyle?.resolve({})),
        ),
      ),
    ),
    outlinedButtonTheme: OutlinedButtonThemeData(
      style: base.outlinedButtonTheme.style?.copyWith(
        textStyle: WidgetStatePropertyAll(
          r(base.outlinedButtonTheme.style?.textStyle?.resolve({})),
        ),
      ),
    ),
    chipTheme: base.chipTheme.copyWith(
      labelStyle: r(base.chipTheme.labelStyle),
    ),
    snackBarTheme: base.snackBarTheme.copyWith(
      contentTextStyle: r(base.snackBarTheme.contentTextStyle),
    ),
  );
}

/// Advances time in small steps without requiring the tree to go quiet.
///
/// `pumpAndSettle` is the right tool until something animates forever — a
/// looping shimmer, a confetti burst — and then it never returns. A single
/// large `pump` is not a substitute: `flutter_animate` starts an entrance from
/// a delayed callback, so one jump fires the callback but leaves the controller
/// at zero, which is how the award sheet first photographed completely blank.
/// Stepping gives each controller frames to actually advance.
Future<void> pumpFrames(
  WidgetTester tester, {
  Duration total = const Duration(milliseconds: 1500),
  Duration step = const Duration(milliseconds: 50),
}) async {
  for (var elapsed = Duration.zero; elapsed < total; elapsed += step) {
    await tester.pump(step);
  }
}

/// A phone-shaped frame at a fixed size, so screenshots are comparable.
Widget frame(
  Widget child, {
  double width = 360,
  double scale = 1.0,
  Color background = AppColors.canvas,
}) => MaterialApp(
  debugShowCheckedModeBanner: false,
  theme: shotTheme(),
  home: MediaQuery(
    data: MediaQueryData(textScaler: TextScaler.linear(scale)),
    child: Scaffold(
      backgroundColor: background,
      body: Center(
        child: SizedBox(
          width: width,
          child: SingleChildScrollView(
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 20),
              child: child,
            ),
          ),
        ),
      ),
    ),
  ),
);

Future<void> shoot(
  WidgetTester tester,
  String name,
  Widget app, {
  bool settle = true,
}) async {
  await tester.pumpWidget(app);
  if (settle) {
    // Entrance animations finish; these are static shots.
    await tester.pumpAndSettle(const Duration(milliseconds: 50));
  } else {
    // For anything that animates forever — the loading shimmer — settling
    // never returns, so advance to a representative frame instead.
    await pumpFrames(tester, total: const Duration(milliseconds: 600));
  }
  await expectLater(
    find.byType(MaterialApp),
    matchesGoldenFile('$_dir/$name.png'),
  );
}

void main() {
  setUpAll(loadTestFont);

  final impact = <Widget>[
    const StatTile(label: 'Trees alive', value: '12', emoji: '\u{1F333}'),
    const StatTile(
      label: 'Items returned',
      value: '148',
      emoji: '\u{267B}',
      tint: AppColors.info,
    ),
    const StatTile(
      label: 'CO\u2082 offset',
      value: '24 kg',
      emoji: '\u{1F32B}',
      tint: AppColors.teal,
    ),
    const StatTile(
      label: 'Earned all time',
      value: '1240',
      emoji: '\u{2B50}',
      tint: AppColors.amber,
    ),
  ];

  testWidgets('impact stats at normal text', (tester) async {
    await shoot(
      tester,
      'stats_normal',
      frame(
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const SectionHeader(title: 'Your impact'),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              child: StatGrid(tiles: impact),
            ),
          ],
        ),
      ),
    );
  });

  // The case the old 1.3x cap was hiding. The grid should be taller, with
  // nothing clipped, and the section heading should have stacked its action.
  testWidgets('impact stats at 2x text', (tester) async {
    await shoot(
      tester,
      'stats_large_text',
      frame(
        Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const SectionHeader(title: 'Your impact', action: 'See all'),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 20),
              child: StatGrid(tiles: impact),
            ),
          ],
        ),
        scale: 2.0,
      ),
    );
  });

  testWidgets('empty state', (tester) async {
    await shoot(
      tester,
      'state_empty',
      frame(
        const SizedBox(
          height: 460,
          child: EmptyState(
            emoji: '\u{1F331}',
            title: 'No trees yet',
            message:
                'Plant one and photograph it, or register a tree already '
                'growing near you. Credits build up each month you check in '
                'on it.',
            actionLabel: 'Add a tree',
          ),
        ),
      ),
    );
  });

  testWidgets('error state', (tester) async {
    await shoot(
      tester,
      'state_error',
      frame(
        const SizedBox(
          height: 360,
          child: ErrorRetry(
            message:
                'We could not reach Dhara just now. Check your connection and '
                'try again.',
          ),
        ),
      ),
    );
  });

  testWidgets('loading skeleton', (tester) async {
    await shoot(
      tester,
      'state_loading',
      frame(const LoadingList(count: 3)),
      settle: false,
    );
  });

  // The same skeleton with the platform's "remove animations" setting on. The
  // shimmer sweep is gone and the bars are flat and still, which is the one
  // animation in the app that would otherwise repeat for as long as a load
  // takes.
  testWidgets('loading skeleton with motion off', (tester) async {
    await shoot(
      tester,
      'state_loading_reduced_motion',
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: shotTheme(),
        builder: (context, navigator) => MediaQuery(
          data: MediaQuery.of(context).copyWith(disableAnimations: true),
          child: navigator!,
        ),
        home: const Scaffold(
          backgroundColor: AppColors.canvas,
          body: Center(
            child: SizedBox(
              width: 360,
              child: Padding(
                padding: EdgeInsets.symmetric(vertical: 20),
                child: LoadingList(count: 3),
              ),
            ),
          ),
        ),
      ),
    );
  });

  testWidgets('status pills', (tester) async {
    await shoot(
      tester,
      'status_pills',
      frame(
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: DharaCard(
            child: Wrap(
              spacing: 8,
              runSpacing: 8,
              children: const [
                StatusPill(
                  label: 'Growing well',
                  color: AppColors.green,
                  icon: Icons.eco_rounded,
                ),
                StatusPill(
                  label: 'Needs a check-in',
                  color: AppColors.amber,
                  icon: Icons.schedule_rounded,
                ),
                StatusPill(
                  label: 'In review',
                  color: AppColors.info,
                  icon: Icons.search_rounded,
                ),
                StatusPill(
                  label: 'Missed its window',
                  color: AppColors.danger,
                  icon: Icons.error_outline_rounded,
                ),
              ],
            ),
          ),
        ),
      ),
    );
  });

  testWidgets('progress rings', (tester) async {
    await shoot(
      tester,
      'progress_rings',
      frame(
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: DharaCard(
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceEvenly,
              children: const [
                ProgressRing(
                  progress: 0.25,
                  semanticLabel: 'Vesting',
                  child: Text('25%'),
                ),
                ProgressRing(
                  progress: 0.6,
                  semanticLabel: 'Level',
                  child: Text('60%'),
                ),
                ProgressRing(
                  progress: 1.0,
                  semanticLabel: 'Done',
                  child: Text('100%'),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  });

  /// Opens a modal from a bare screen and shoots the result.
  ///
  /// Sheets are their own route, so they are captured through the whole app
  /// rather than by finding a widget.
  Future<void> shootSheet(
    WidgetTester tester,
    String name,
    Future<void> Function(BuildContext context) open, {
    bool motionOff = false,
  }) async {
    // A sheet is sized by the window, so the window has to be phone-shaped or
    // the shot shows a desktop-wide dialog.
    tester.view.physicalSize =
        const Size(390, 844) * tester.view.devicePixelRatio;
    addTearDown(tester.view.reset);

    await tester.pumpWidget(
      MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: shotTheme(),
        builder: (context, navigator) => MediaQuery(
          data: MediaQuery.of(context).copyWith(disableAnimations: motionOff),
          child: navigator!,
        ),
        home: Builder(
          builder: (context) => Scaffold(
            backgroundColor: AppColors.canvas,
            body: Center(
              child: TextButton(
                onPressed: () => open(context),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle(const Duration(milliseconds: 50));
    await expectLater(
      find.byType(MaterialApp),
      matchesGoldenFile('$_dir/$name.png'),
    );
    // Entrance delays leave timers pending once the shot is taken.
    await tester.pumpWidget(const SizedBox());
    await tester.pump(const Duration(seconds: 2));
  }

  // The fork between planting a sapling and registering a tree that is already
  // standing. This is the screen that has to keep those two apart, and state
  // what each one pays, before anybody walks to a tree.
  testWidgets('add a tree: the two ways in', (tester) async {
    await shootSheet(tester, 'tree_add_fork', showAddTreeSheet);
  });

  // A success state. Shown only after the backend confirms, and it says what
  // happened and what it paid.
  //
  // Captured with motion reduced, which is also what makes it a usable golden:
  // the celebrating variant throws fourteen confetti particles from a
  // seedless Random, so its pixels differ on every run. That shot passed alone
  // and failed in the full suite until this was changed. The confetti itself is
  // covered by `reduced_motion_test.dart`, which asserts on its presence rather
  // than its pixels.
  testWidgets('award sheet', (tester) async {
    await shootSheet(
      tester,
      'state_success_award',
      (context) => showAwardSheet(
        context,
        title: 'Tree registered',
        credits: 12,
        message:
            'Your neem is on the map. Check in next month to keep earning.',
        reasons: const ['Clear photo of the whole tree', 'Location confirmed'],
        balance: 1252,
        actionLabel: 'Nice',
      ),
      motionOff: true,
    );
  });

  // The same flow held for a human to look at. Not an error, and it must not
  // read like one: the submission counted, the credits are simply withheld.
  testWidgets('award sheet held for review', (tester) async {
    await shootSheet(
      tester,
      'state_success_review',
      (context) => showAwardSheet(
        context,
        title: 'Sent for review',
        credits: 12,
        needsReview: true,
        message:
            'A reviewer will look at this within a day. Nothing more to do.',
        actionLabel: 'Got it',
      ),
    );
  });
}
