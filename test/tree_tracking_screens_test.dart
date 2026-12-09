import 'dart:async';
import 'dart:convert';

import 'package:dhara/core/services/api.dart';
import 'package:dhara/core/services/location.dart';
import 'package:dhara/core/services/weather.dart';
import 'package:dhara/data/models/tree.dart';
import 'package:dhara/state/auth_controller.dart';
import 'package:dhara/state/trees_controller.dart';
import 'package:dhara/state/weather_controller.dart';
import 'package:dhara/ui/screens/trees/recover_tree_screen.dart';
import 'package:dhara/ui/screens/trees/tree_detail_screen.dart';
import 'package:dhara/ui/screens/trees/trees_screen.dart';
import 'package:dhara/ui/widgets/camera_capture.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'support/fake_location_backend.dart';

final _now = DateTime.now();
final _past = _now.subtract(const Duration(days: 3));
final _future = _now.add(const Duration(days: 3));

/// Bangalore, matching [pos] in the location fake so the recovery screen reads
/// as standing at the tree.
const _lat = 12.9716;
const _lng = 77.5946;

Tree tree({
  String id = 't1',
  TreeStatus status = TreeStatus.alive,
  int misses = 0,
  int missedPeriods = 0,
  int recoveries = 0,
  DateTime? opens,
  DateTime? closes,
  TreeHealth health = TreeHealth.unknown,
  DateTime? lastApproved,
  int heightCm = 0,
  int verifications = 0,
  String nickname = 'My neem',
}) => Tree(
  id: id,
  ownerId: 'u1',
  speciesCode: 'neem',
  speciesName: 'Neem',
  nickname: nickname,
  lat: _lat,
  lng: _lng,
  plantedAt: DateTime(2026, 3, 14),
  status: status,
  consecutiveMisses: misses,
  missedPeriods: missedPeriods,
  recoveryCount: recoveries,
  nextVerifyAfter: opens,
  verifyWindowEnd: closes,
  health: health,
  lastApprovedAt: lastApproved,
  heightCm: heightCm,
  verificationCount: verifications,
);

/// Signed out, so nothing in a header reaches for the network. The screens
/// under test read the profile only for their decorative stat row.
class _SignedOut extends AuthController {
  @override
  Future<AuthState> build() async => const AuthSignedOut();
}

class _Trees extends TreesController {
  _Trees(this.rows);

  final List<Tree> rows;

  @override
  Future<List<Tree>> build() async => rows;
}

/// Stands in for the whole check-in pipeline: vision, upload and the function
/// call. What the screens are being tested on is how they report the answer.
class _StubbedRecovery extends TreesController {
  _StubbedRecovery(this.rows, {this.result, this.failure});

  final List<Tree> rows;
  final TreeSubmission? result;
  final Object? failure;

  int calls = 0;
  String? sentCondition;
  String? sentConditionNote;
  String? sentGrowthNote;
  int? sentHeight;

  @override
  Future<List<Tree>> build() async => rows;

  @override
  Future<TreeSubmission> recover({
    required String treeId,
    required String photoPath,
    required LocationFix fix,
    required int heightCm,
    String condition = '',
    String conditionNote = '',
    String growthNote = '',
  }) async {
    calls++;
    sentCondition = condition;
    sentConditionNote = conditionNote;
    sentGrowthNote = growthNote;
    sentHeight = heightCm;
    if (failure != null) throw failure!;
    return result!;
  }
}

/// `/tree/history` without a server. Subclassed rather than faked wholesale so
/// the response still travels through [TreeHistory.fromMap].
class _FakeApi extends Api {
  _FakeApi(super.ref, {this.response, this.failure});

  final Map<String, dynamic>? response;
  final Object? failure;

  int calls = 0;

  @override
  Future<Map<String, dynamic>> treeHistory(String treeId) async {
    calls++;
    if (failure != null) throw failure!;
    return response ?? const {};
  }
}

Map<String, dynamic> historyResponse({
  List<Map<String, dynamic>> verifications = const [],
  List<Map<String, dynamic>> missed = const [],
  String blockedReason = '',
}) => {
  'verifications': verifications,
  'missedPeriods': missed,
  'summary': {
    'total': missed.length,
    'open': missed.where((m) => m['recovered'] != true).length,
    'recovered': missed.where((m) => m['recovered'] == true).length,
    'openPeriodKeys': [
      for (final m in missed)
        if (m['recovered'] != true) m['periodKey'],
    ],
  },
  'canCheckIn': blockedReason.isEmpty,
  'checkInKind': 'recovery',
  'blockedReason': blockedReason,
};

Map<String, dynamic> verification({
  required String id,
  required String status,
  required DateTime at,
  int credits = 0,
  int heightCm = 0,
  String kind = '',
  int missedBefore = 0,
}) => {
  r'$id': id,
  'treeId': 't1',
  'status': status,
  'verifiedAt': at.toIso8601String(),
  'creditsAwarded': credits,
  'heightCm': heightCm,
  'kind': kind,
  'missedPeriodsBefore': missedBefore,
};

/// A forecast for today wherever the tests run, so the care card settles
/// instead of hanging on a real request.
String forecastBody() {
  final today = DateTime.now().toUtc();
  String d(int off) {
    final x = today.add(Duration(days: off));
    return '${x.year}-${x.month.toString().padLeft(2, '0')}-'
        '${x.day.toString().padLeft(2, '0')}';
  }

  return jsonEncode({
    'utc_offset_seconds': 0,
    'daily': {
      'time': [for (var i = -3; i <= 3; i++) d(i)],
      'precipitation_sum': List.filled(7, 0),
      'temperature_2m_max': List.filled(7, 30),
    },
  });
}

List<Override> base({
  required List<Tree> trees,
  TreesController Function()? controller,
  Api Function(Ref ref)? api,
}) => [
  authControllerProvider.overrideWith(_SignedOut.new),
  treesControllerProvider.overrideWith(controller ?? () => _Trees(trees)),
  speciesProvider.overrideWith((ref) async => const <Species>[]),
  weatherServiceProvider.overrideWithValue(
    WeatherService(
      client: MockClient((_) async => http.Response(forecastBody(), 200)),
    ),
  ),
  if (api != null) apiProvider.overrideWith(api),
];

/// The card's call to action, as opposed to the same words in a header.
Finder action(String text) => find.descendant(
  of: find.byType(FilledButton),
  matching: find.textContaining(text),
);

Future<void> show(WidgetTester tester, Widget child, List<Override> o) async {
  tester.view.physicalSize = const Size(1200, 9000);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      overrides: o,
      child: MaterialApp(home: child),
    ),
  );
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 400));
}

/// Scrolls to the foot of the screen.
///
/// The cards all live in one sliver and are built whatever the viewport height,
/// but the timeline below them is a lazy [SliverList]: until it is scrolled
/// near, its rows do not exist to be found at all.
///
/// Driven through the scroll position rather than [WidgetTester.drag] because
/// the map sits in the middle of this screen and swallows a pan gesture — a
/// drag aimed at the centre of the viewport moves the map, not the page. The
/// jump repeats because `maxScrollExtent` is only an estimate until the lazy
/// slivers below have actually been built.
Future<void> scrollToEnd(WidgetTester tester) async {
  final scrollable = find
      .descendant(
        of: find.byType(CustomScrollView),
        matching: find.byType(Scrollable),
      )
      .first;

  for (var i = 0; i < 4; i++) {
    final position = tester.state<ScrollableState>(scrollable).position;
    if (position.pixels >= position.maxScrollExtent) break;
    position.jumpTo(position.maxScrollExtent);
    await tester.pump(const Duration(milliseconds: 60));
  }
  await tester.pump(const Duration(milliseconds: 300));
}

/// Unmounts the screen and lets the entrance animations' timers fire. One still
/// pending when a test ends fails it, whatever the test was checking.
Future<void> finish(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 5));
}

void main() {
  group('tree card', () {
    testWidgets('an overdue tree offers recovery, and says so plainly', (
      tester,
    ) async {
      await show(
        tester,
        const TreesScreen(),
        base(
          trees: [
            tree(
              status: TreeStatus.missed,
              misses: 2,
              missedPeriods: 2,
              opens: _now.subtract(const Duration(days: 40)),
              closes: _past,
              health: TreeHealth.needsCare,
              lastApproved: DateTime(2026, 9, 12),
            ),
          ],
        ),
      );

      expect(find.text('Recover tree'), findsOneWidget);
      expect(find.text('Check in now'), findsNothing);
      expect(find.text('2 months missed'), findsOneWidget);
      expect(find.text('Check-in missed'), findsOneWidget);
      expect(find.text('Needs care'), findsOneWidget);
      expect(find.textContaining('still yours'), findsOneWidget);
      // The last APPROVED date, not the last attempt.
      expect(find.text('Last approved'), findsOneWidget);
      expect(find.text('12 Sep 2026'), findsOneWidget);
      await finish(tester);
    });

    // The one thing an overdue tree must never read as.
    testWidgets('an overdue tree is never described as lost', (tester) async {
      await show(
        tester,
        const TreesScreen(),
        base(
          trees: [
            tree(
              status: TreeStatus.missed,
              misses: 6,
              missedPeriods: 6,
              opens: _now.subtract(const Duration(days: 190)),
              closes: _past,
            ),
          ],
        ),
      );

      expect(find.text('Recover tree'), findsOneWidget);
      expect(find.text('Lost'), findsNothing);
      expect(find.textContaining('dead'), findsNothing);
      await finish(tester);
    });

    testWidgets('a tree inside its window offers the check-in', (tester) async {
      await show(
        tester,
        const TreesScreen(),
        base(
          trees: [
            tree(
              opens: _past,
              closes: _future,
              health: TreeHealth.healthy,
              heightCm: 85,
              verifications: 3,
            ),
          ],
        ),
      );

      expect(action('Check in'), findsOneWidget);
      expect(find.text('Recover tree'), findsNothing);
      expect(find.text('Open now'), findsOneWidget);
      expect(find.text('Healthy'), findsOneWidget);
      expect(find.text('85 cm'), findsOneWidget);
      expect(find.text('3 of 12 check-ins done'), findsOneWidget);
      await finish(tester);
    });

    // An open window wins: checking in now is also what closes the gap, and two
    // buttons would make the user choose between them.
    testWidgets('a tree that is both due and behind offers only the check-in', (
      tester,
    ) async {
      await show(
        tester,
        const TreesScreen(),
        base(
          trees: [
            tree(
              status: TreeStatus.atRisk,
              misses: 1,
              missedPeriods: 1,
              opens: _past,
              closes: _future,
            ),
          ],
        ),
      );

      expect(action('Check in'), findsOneWidget);
      expect(find.text('Recover tree'), findsNothing);
      await finish(tester);
    });

    testWidgets('a tree waiting on its next window offers nothing to do', (
      tester,
    ) async {
      await show(
        tester,
        const TreesScreen(),
        base(trees: [tree(opens: _now.add(const Duration(days: 9)))]),
      );

      expect(find.text('Recover tree'), findsNothing);
      expect(action('Check in'), findsNothing);
      expect(find.textContaining('Nothing to do'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('a closed tree says a review closed it, and offers nothing', (
      tester,
    ) async {
      await show(
        tester,
        const TreesScreen(),
        base(trees: [tree(status: TreeStatus.dead, misses: 3)]),
      );

      expect(find.text('Recover tree'), findsNothing);
      expect(find.textContaining('Closed after a review'), findsOneWidget);
      await finish(tester);
    });
  });

  group('filters', () {
    List<Tree> mixed() => [
      tree(id: 'due', opens: _past, closes: _future, nickname: 'Due neem'),
      tree(
        id: 'over',
        status: TreeStatus.missed,
        misses: 2,
        opens: _now.subtract(const Duration(days: 40)),
        closes: _past,
        nickname: 'Overdue neem',
      ),
      tree(
        id: 'calm',
        opens: _now.add(const Duration(days: 9)),
        nickname: 'Calm neem',
      ),
      tree(id: 'gone', status: TreeStatus.dead, nickname: 'Closed neem'),
    ];

    testWidgets('counts each state and sorts the urgent first', (tester) async {
      await show(tester, const TreesScreen(), base(trees: mixed()));

      expect(find.text('All 4'), findsOneWidget);
      expect(find.text('Needs action 2'), findsOneWidget);
      expect(find.text('Alive 2'), findsOneWidget);
      expect(find.text('Overdue 1'), findsOneWidget);
      expect(find.text('Closed 1'), findsOneWidget);

      // Recovery outranks an open window: a tree that has already missed a
      // month is the one at risk of missing another.
      final cards = tester.widgetList<Text>(find.byType(Text)).toList();
      final overdueAt = cards.indexWhere((t) => t.data == 'Overdue neem');
      final dueAt = cards.indexWhere((t) => t.data == 'Due neem');
      expect(overdueAt, lessThan(dueAt));
      await finish(tester);
    });

    testWidgets('overdue narrows to the tree that is behind', (tester) async {
      await show(tester, const TreesScreen(), base(trees: mixed()));

      await tester.tap(find.text('Overdue 1'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('Overdue neem'), findsOneWidget);
      expect(find.text('Due neem'), findsNothing);
      expect(find.text('Closed neem'), findsNothing);
      await finish(tester);
    });

    testWidgets('an empty filter says so rather than looking broken', (
      tester,
    ) async {
      await show(
        tester,
        const TreesScreen(),
        base(
          trees: [tree(opens: _past, closes: _future)],
        ),
      );

      await tester.tap(find.text('Overdue 0'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(
        find.textContaining('No tree has missed a check-in'),
        findsOneWidget,
      );
      await finish(tester);
    });
  });

  group('tree detail', () {
    Tree overdue() => tree(
      status: TreeStatus.missed,
      misses: 2,
      missedPeriods: 2,
      opens: _now.subtract(const Duration(days: 40)),
      closes: _past,
      health: TreeHealth.needsCare,
      lastApproved: DateTime(2026, 9, 12),
      heightCm: 90,
      verifications: 3,
    );

    testWidgets('shows the timeline with misses, reviews and recoveries', (
      tester,
    ) async {
      await show(
        tester,
        const TreeDetailScreen(treeId: 't1'),
        base(
          trees: [overdue()],
          api: (ref) => _FakeApi(
            ref,
            response: historyResponse(
              verifications: [
                verification(
                  id: 'v1',
                  status: 'approved',
                  at: DateTime(2026, 6, 12),
                  credits: 10,
                  heightCm: 50,
                ),
                verification(
                  id: 'v2',
                  status: 'manual_review',
                  at: DateTime(2026, 9, 12),
                  heightCm: 80,
                  kind: 'recovery',
                  missedBefore: 2,
                ),
                verification(
                  id: 'v3',
                  status: 'rejected',
                  at: DateTime(2026, 10, 12),
                ),
              ],
              missed: [
                {r'$id': 'p1', 'periodKey': '2026-07', 'recovered': true},
                {r'$id': 'p2', 'periodKey': '2026-08'},
              ],
            ),
          ),
        ),
      );

      expect(find.text('Missed months'), findsOneWidget);

      await scrollToEnd(tester);

      expect(find.text('Tracking timeline'), findsOneWidget);
      expect(find.textContaining('Approved'), findsOneWidget);
      // Held for review is labelled as such, with the credit position stated.
      expect(find.textContaining('Under review'), findsWidgets);
      expect(find.textContaining('Rejected'), findsOneWidget);
      // The missed months are visibly in the timeline, not skipped over.
      expect(
        find.textContaining('No check-in \u00B7 earns nothing'),
        findsOneWidget,
      );
      expect(find.textContaining('closed by a recovery'), findsOneWidget);
      expect(find.text('Recovery'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('states the condition, who assessed it, and the credits', (
      tester,
    ) async {
      await show(
        tester,
        const TreeDetailScreen(treeId: 't1'),
        base(
          trees: [
            tree(
              health: TreeHealth.damaged,
              lastApproved: DateTime(2026, 9, 12),
              opens: _now.add(const Duration(days: 9)),
            ),
          ],
          api: (ref) => _FakeApi(
            ref,
            response: historyResponse(
              verifications: [
                verification(
                  id: 'v1',
                  status: 'approved',
                  at: DateTime(2026, 9, 12),
                  credits: 14,
                ),
                verification(
                  id: 'v2',
                  status: 'manual_review',
                  at: DateTime(2026, 10, 12),
                  credits: 0,
                ),
              ],
            ),
          ),
        ),
      );

      expect(find.text('Condition'), findsOneWidget);
      expect(find.text('Damaged'), findsWidgets);
      expect(
        find.textContaining('A tree in trouble is still a tree'),
        findsOneWidget,
      );
      expect(find.text('What this tree earned'), findsOneWidget);
      expect(find.text('From check-ins'), findsOneWidget);
      // Only the approved row counted; the one under review is named, not added.
      expect(find.textContaining('still under review'), findsOneWidget);
      expect(find.text('Then and now'), findsOneWidget);
      expect(find.textContaining('not proof on their own'), findsOneWidget);
      await finish(tester);
    });

    // The reported failure mode: a history call that fails must not blank the
    // screen. Everything already loaded with the tree row stays visible.
    testWidgets('a failed history keeps the tracking data on screen', (
      tester,
    ) async {
      await show(
        tester,
        const TreeDetailScreen(treeId: 't1'),
        base(
          trees: [overdue()],
          api: (ref) => _FakeApi(
            ref,
            failure: const ApiFailure('function_error', 'Server error.'),
          ),
        ),
      );

      // Everything from the tree row itself survives.
      expect(find.text('My neem'), findsWidgets);
      expect(find.text('Needs care'), findsWidgets);
      expect(find.text('Check-in missed'), findsOneWidget);
      expect(find.text('Last approved'), findsOneWidget);
      expect(find.text('90 cm'), findsOneWidget);
      expect(find.text('2 in a row'), findsOneWidget);
      expect(find.text('Recover tree'), findsOneWidget);

      // And the timeline alone says what went wrong, with a retry.
      await scrollToEnd(tester);
      expect(find.text('Try again'), findsOneWidget);
      await finish(tester);
    });

    // Heights come from what the owner typed, and a held or rejected
    // submission has not been accepted as true.
    testWidgets('the growth chart plots approved readings only', (
      tester,
    ) async {
      await show(
        tester,
        const TreeDetailScreen(treeId: 't1'),
        base(
          trees: [tree(opens: _now.add(const Duration(days: 9)))],
          api: (ref) => _FakeApi(
            ref,
            response: historyResponse(
              verifications: [
                verification(
                  id: 'v1',
                  status: 'approved',
                  at: DateTime(2026, 4, 12),
                  heightCm: 40,
                ),
                verification(
                  id: 'v2',
                  status: 'approved',
                  at: DateTime(2026, 7, 12),
                  heightCm: 70,
                ),
                // Neither of these may move the line.
                verification(
                  id: 'v3',
                  status: 'manual_review',
                  at: DateTime(2026, 8, 12),
                  heightCm: 400,
                ),
                verification(
                  id: 'v4',
                  status: 'rejected',
                  at: DateTime(2026, 9, 12),
                  heightCm: 900,
                ),
              ],
            ),
          ),
        ),
      );

      expect(find.text('Growth'), findsOneWidget);
      expect(find.textContaining('Grew 30 cm'), findsOneWidget);
      expect(find.textContaining('Grew 360 cm'), findsNothing);
      expect(find.textContaining('Grew 860 cm'), findsNothing);
      await finish(tester);
    });

    // The only overdue tree the owner cannot act on alone. Even then it is not
    // written off.
    testWidgets(
      'past the recovery window it points at a person, not a dead end',
      (tester) async {
        await show(
          tester,
          const TreeDetailScreen(treeId: 't1'),
          base(
            trees: [overdue()],
            api: (ref) => _FakeApi(
              ref,
              response: historyResponse(
                blockedReason: 'recovery_window_passed',
              ),
            ),
          ),
        );

        expect(find.text('Recover tree'), findsNothing);
        expect(find.textContaining('a person will look at it'), findsOneWidget);
        expect(find.textContaining('has not been written off'), findsOneWidget);
        await finish(tester);
      },
    );
  });

  group('recovery screen', () {
    late FakeLocationBackend phone;

    setUp(() {
      phone = FakeLocationBackend();
      phone.permission = LocationPermission.whileInUse;
    });

    List<Override> recoveryOverrides(TreesController Function() controller) => [
      ...base(trees: const [], controller: controller),
      locationServiceProvider.overrideWithValue(
        LocationService(backend: phone),
      ),
      apiProvider.overrideWith(
        (ref) => _FakeApi(
          ref,
          response: historyResponse(
            missed: [
              {r'$id': 'p1', 'periodKey': '2026-07'},
              {r'$id': 'p2', 'periodKey': '2026-08'},
            ],
          ),
        ),
      ),
    ];

    Future<void> openRecovery(
      WidgetTester tester,
      TreesController Function() controller, {
      required PhotoCapture capture,
    }) async {
      await show(
        tester,
        RecoverTreeScreen(
          tree: tree(
            status: TreeStatus.missed,
            misses: 2,
            missedPeriods: 2,
            opens: _now.subtract(const Duration(days: 40)),
            closes: _past,
            lastApproved: _now.subtract(const Duration(days: 70)),
            heightCm: 80,
          ),
          capture: capture,
        ),
        recoveryOverrides(controller),
      );
    }

    Future<String?> noPhoto(
      BuildContext context, {
      required String title,
      String hint = '',
      Widget? overlay,
    }) async => null;

    Future<String?> aPhoto(
      BuildContext context, {
      required String title,
      String hint = '',
      Widget? overlay,
    }) async => '/tmp/recovery.jpg';

    testWidgets('explains the gap and what recovery will and will not do', (
      tester,
    ) async {
      await openRecovery(
        tester,
        () => _StubbedRecovery(const []),
        capture: noPhoto,
      );

      expect(find.text('Recover this tree'), findsOneWidget);
      expect(find.textContaining('Last approved check-in'), findsOneWidget);
      expect(find.text('What recovering does'), findsOneWidget);
      expect(
        find.textContaining('months you missed earn nothing'),
        findsOneWidget,
      );
      expect(
        find.textContaining('only a reviewer can close one'),
        findsOneWidget,
      );
      expect(
        find.textContaining('back on the monthly schedule'),
        findsOneWidget,
      );
      // The months themselves, from the server's own rows.
      expect(find.text('July 2026'), findsOneWidget);
      expect(find.text('August 2026'), findsOneWidget);
      // Both photos of the pair, and the caption that limits what they prove.
      expect(find.text('Then and now'), findsOneWidget);
      expect(find.textContaining('not proof on their own'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('the photo button waits for a fix at the tree', (tester) async {
      final never = Completer<Position>();
      phone.readings = [() => never.future];

      await openRecovery(
        tester,
        () => _StubbedRecovery(const []),
        capture: noPhoto,
      );

      final button = tester.widget<FilledButton>(
        find.ancestor(
          of: find.text('Take the photo'),
          matching: find.byType(FilledButton),
        ),
      );
      expect(button.onPressed, isNull);
      expect(find.text('Finding you\u2026'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('standing at the tree unlocks the photo', (tester) async {
      await openRecovery(
        tester,
        () => _StubbedRecovery(const []),
        capture: noPhoto,
      );

      expect(find.text('You are at the tree'), findsOneWidget);
      final button = tester.widget<FilledButton>(
        find.ancestor(
          of: find.text('Take the photo'),
          matching: find.byType(FilledButton),
        ),
      );
      expect(button.onPressed, isNotNull);
      await finish(tester);
    });

    testWidgets('too far away, it says to walk closer and stays locked', (
      tester,
    ) async {
      phone.readings = [() => pos(lat: 12.99, lng: 77.62)];

      await openRecovery(
        tester,
        () => _StubbedRecovery(const []),
        capture: noPhoto,
      );

      expect(find.text('Walk closer'), findsOneWidget);
      final button = tester.widget<FilledButton>(
        find.ancestor(
          of: find.text('Take the photo'),
          matching: find.byType(FilledButton),
        ),
      );
      expect(button.onPressed, isNull);
      await finish(tester);
    });

    testWidgets('submits what the owner reported, and shows the credits', (
      tester,
    ) async {
      final controller = _StubbedRecovery(
        const [],
        result: const TreeSubmission(
          creditsAwarded: 12,
          needsReview: false,
          kind: TreeVerificationKind.recovery,
          recoveredPeriods: ['2026-07', '2026-08'],
          balance: 140,
          vestedCount: 4,
        ),
      );

      await openRecovery(tester, () => controller, capture: aPhoto);

      await tester.tap(find.text('Damaged'));
      await tester.pump();
      await tester.enterText(
        find.widgetWithText(
          TextField,
          'Anything a reviewer should know (optional)',
        ),
        'A goat got to it.',
      );
      await tester.pump();

      await tester.tap(find.text('Take the photo'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(controller.calls, 1);
      expect(controller.sentCondition, 'damaged');
      expect(controller.sentConditionNote, 'A goat got to it.');
      expect(controller.sentHeight, 80);

      expect(find.text('Back on track'), findsOneWidget);
      expect(find.textContaining('2 missed months are closed'), findsOneWidget);
      expect(find.textContaining('missed months earn nothing'), findsOneWidget);
      expect(find.textContaining('carry on from here'), findsOneWidget);
      await finish(tester);
    });

    // The outcome that must never be dressed up as success: the submission
    // landed, and no credits have moved.
    testWidgets('held for review is reported as review, not as a win', (
      tester,
    ) async {
      final controller = _StubbedRecovery(
        const [],
        result: const TreeSubmission(
          creditsAwarded: 0,
          needsReview: true,
          kind: TreeVerificationKind.recovery,
          reasons: ['identity_uncertain'],
        ),
      );

      await openRecovery(tester, () => controller, capture: aPhoto);
      await tester.tap(find.text('Take the photo'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.text('Sent for review'), findsOneWidget);
      expect(
        find.textContaining('No credits have been added yet'),
        findsOneWidget,
      );
      // No credit figure, and nothing claiming the tree is back on track.
      expect(find.text('credits'), findsNothing);
      expect(find.text('Back on track'), findsNothing);
      // The machine reason is translated, not shown raw.
      expect(
        find.textContaining('could not settle whether this is the same tree'),
        findsOneWidget,
      );
      expect(find.textContaining('identity_uncertain'), findsNothing);
      await finish(tester);
    });

    testWidgets('a rejection is reported as a rejection', (tester) async {
      final controller = _StubbedRecovery(
        const [],
        failure: const ApiFailure(
          'identity_different_tree',
          'This is not the tree you registered.',
        ),
      );

      await openRecovery(tester, () => controller, capture: aPhoto);
      await tester.tap(find.text('Take the photo'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 600));

      expect(find.text('This is not the tree you registered.'), findsOneWidget);
      expect(find.text('Sent for review'), findsNothing);
      expect(find.text('Back on track'), findsNothing);
      // Still on the screen, with the form intact, so the user can try again.
      expect(find.text('Take the photo'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('cancelling the camera submits nothing', (tester) async {
      final controller = _StubbedRecovery(const []);

      await openRecovery(tester, () => controller, capture: noPhoto);
      await tester.tap(find.text('Take the photo'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(controller.calls, 0);
      expect(find.text('Take the photo'), findsOneWidget);
      await finish(tester);
    });

    // Someone whose tree has gone needs an honest option. Saying so has to be
    // safe, so the screen states what it does and does not cause.
    testWidgets('reporting a possible death explains what that does', (
      tester,
    ) async {
      await openRecovery(
        tester,
        () => _StubbedRecovery(const []),
        capture: noPhoto,
      );

      await tester.tap(find.text('May be dead'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));

      expect(find.textContaining('does not close the tree'), findsOneWidget);
      await finish(tester);
    });
  });
}
