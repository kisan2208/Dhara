import 'package:appwrite/appwrite.dart';
import 'package:dhara/core/services/api.dart';
import 'package:dhara/core/services/location.dart';
import 'package:dhara/data/models/notification.dart';
import 'package:dhara/data/models/tree.dart';
import 'package:dhara/data/repository.dart';
import 'package:dhara/state/auth_controller.dart';
import 'package:dhara/state/trees_controller.dart';
import 'package:dhara/ui/screens/notifications/notifications_screen.dart';
import 'package:dhara/ui/screens/trees/recover_tree_screen.dart';
import 'package:dhara/ui/screens/trees/tree_detail_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_riverpod/misc.dart' show Override;
import 'package:flutter_test/flutter_test.dart';

import 'support/fake_location_backend.dart';

final _now = DateTime.now();

AppNotification note({
  required String id,
  String title = 'Check-in due',
  String body = 'Your neem is due this week.',
  NotificationType type = NotificationType.verifyDue,
  String link = '',
  bool read = false,
  Duration ago = Duration.zero,
}) => AppNotification(
  id: id,
  userId: 'u1',
  title: title,
  body: body,
  type: type,
  deepLinkRaw: link,
  isRead: read,
  createdAt: _now.subtract(ago),
);

/// A repository with no Appwrite behind it.
///
/// Extends the real one, with a client that is never reached, so the controller
/// under test is the real controller calling real method signatures — a
/// hand-written stand-in would not notice a signature drifting.
class _FakeRepo extends Repository {
  _FakeRepo({this.rows = const [], this.failure}) : super(Databases(Client()));

  final List<AppNotification> rows;

  /// Mutable so a test can mend the network and press retry.
  Object? failure;

  final markedRead = <String>[];
  int markAllCalls = 0;
  int listCalls = 0;

  late List<AppNotification> _state = [...rows];

  @override
  Future<List<AppNotification>> notifications(
    String userId, {
    int limit = 50,
  }) async {
    listCalls++;
    if (failure != null) throw failure!;
    return _state;
  }

  @override
  Future<int> unreadNotificationCount(String userId) async {
    if (failure != null) throw failure!;
    return _state.where((n) => !n.isRead).length;
  }

  @override
  Future<void> markNotificationRead(String id) async {
    markedRead.add(id);
    _state = [for (final n in _state) n.id == id ? n.markRead() : n];
  }

  @override
  Future<void> markAllNotificationsRead(
    String userId, {
    int limit = 100,
  }) async {
    markAllCalls++;
    for (final n in _state.where((n) => !n.isRead)) {
      markedRead.add(n.id);
    }
    _state = [for (final n in _state) n.markRead()];
  }

  @override
  Future<List<Tree>> myTrees(String userId, {int limit = 100}) async =>
      const [];
}

/// Refuses every write, to prove a failed receipt does not lie to the user.
class _UnwritableRepo extends _FakeRepo {
  _UnwritableRepo({super.rows});

  @override
  Future<void> markNotificationRead(String id) async {
    markedRead.add(id);
    throw const ApiFailure('offline', 'No internet connection.');
  }

  @override
  Future<void> markAllNotificationsRead(
    String userId, {
    int limit = 100,
  }) async {
    markAllCalls++;
    throw const ApiFailure('offline', 'No internet connection.');
  }
}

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

Tree overdueTree() => Tree(
  id: 't1',
  ownerId: 'u1',
  speciesCode: 'neem',
  speciesName: 'Neem',
  nickname: 'My neem',
  lat: 12.9716,
  lng: 77.5946,
  plantedAt: DateTime(2026, 3, 14),
  status: TreeStatus.missed,
  consecutiveMisses: 2,
  missedPeriods: 2,
  nextVerifyAfter: _now.subtract(const Duration(days: 40)),
  verifyWindowEnd: _now.subtract(const Duration(days: 3)),
);

class _EmptyHistoryApi extends Api {
  _EmptyHistoryApi(super.ref);

  @override
  Future<Map<String, dynamic>> treeHistory(String treeId) async => const {};
}

List<Override> overrides(Repository repo, {List<Tree> trees = const []}) => [
  authControllerProvider.overrideWith(_SignedOut.new),
  // The screen only needs an id to query with, and overriding it directly keeps
  // a real Appwrite session out of the test.
  currentUserIdProvider.overrideWithValue('u1'),
  repositoryProvider.overrideWithValue(repo),
  treesControllerProvider.overrideWith(() => _Trees(trees)),
  speciesProvider.overrideWith((ref) async => const <Species>[]),
  apiProvider.overrideWith(_EmptyHistoryApi.new),
  locationServiceProvider.overrideWithValue(
    LocationService(backend: FakeLocationBackend()),
  ),
];

Future<void> show(WidgetTester tester, List<Override> o) async {
  tester.view.physicalSize = const Size(1100, 2600);
  tester.view.devicePixelRatio = 2;
  addTearDown(tester.view.reset);

  await tester.pumpWidget(
    ProviderScope(
      overrides: o,
      child: const MaterialApp(home: NotificationsScreen()),
    ),
  );
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 400));
}

Future<void> finish(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox());
  await tester.pump(const Duration(seconds: 5));
}

void main() {
  group('notification centre', () {
    testWidgets('lists what the server wrote, grouped by day', (tester) async {
      final repo = _FakeRepo(
        rows: [
          note(id: 'n1'),
          note(
            id: 'n2',
            title: '+12 credits',
            body: 'Your neem is looking good.',
            type: NotificationType.credits,
            ago: const Duration(days: 1),
            read: true,
          ),
          note(
            id: 'n3',
            title: 'Badge earned',
            type: NotificationType.badge,
            ago: const Duration(days: 30),
            read: true,
          ),
        ],
      );

      await show(tester, overrides(repo));

      expect(find.text('Check-in due'), findsOneWidget);
      expect(find.text('+12 credits'), findsOneWidget);
      expect(find.text('Badge earned'), findsOneWidget);
      expect(find.text('Today'), findsOneWidget);
      expect(find.text('Yesterday'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('offers to mark all read only while something is unread', (
      tester,
    ) async {
      await show(tester, overrides(_FakeRepo(rows: [note(id: 'n1')])));
      expect(find.text('Mark all read'), findsOneWidget);
      await finish(tester);

      await show(
        tester,
        overrides(_FakeRepo(rows: [note(id: 'n1', read: true)])),
      );
      expect(find.text('Mark all read'), findsNothing);
      await finish(tester);
    });

    testWidgets('nothing to show says so rather than looking broken', (
      tester,
    ) async {
      await show(tester, overrides(_FakeRepo()));

      expect(find.text('Nothing new'), findsOneWidget);
      expect(
        find.textContaining('reminders and credit updates'),
        findsOneWidget,
      );
      expect(find.text('Mark all read'), findsNothing);
      await finish(tester);
    });

    testWidgets('a failure explains itself and retries', (tester) async {
      final repo = _FakeRepo(
        rows: [note(id: 'n1')],
        failure: const ApiFailure('offline', 'No internet connection.'),
      );

      await show(tester, overrides(repo));

      expect(find.text('No internet connection.'), findsOneWidget);
      expect(find.text('Check-in due'), findsNothing);

      repo.failure = null;
      await tester.tap(find.text('Try again'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('Check-in due'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('tapping one marks it read, and says so at once', (
      tester,
    ) async {
      final repo = _FakeRepo(rows: [note(id: 'n1')]);
      await show(tester, overrides(repo));

      await tester.tap(find.text('Check-in due'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));

      expect(repo.markedRead, ['n1']);
      // Still listed, now without the unread emphasis.
      expect(find.text('Check-in due'), findsOneWidget);
      expect(find.text('Mark all read'), findsNothing);
      await finish(tester);
    });

    // A read receipt is worth nothing to anybody, so a failed write must not
    // cost the user their place — but the badge has to go back to the truth.
    testWidgets('a receipt that fails to save leaves the row unread', (
      tester,
    ) async {
      final repo = _UnwritableRepo(rows: [note(id: 'n1')]);
      await show(tester, overrides(repo));

      await tester.tap(find.text('Check-in due'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 300));

      expect(repo.markedRead, ['n1']);
      expect(find.text('Check-in due'), findsOneWidget);
      expect(find.text('Mark all read'), findsOneWidget);
      await finish(tester);
    });

    testWidgets('mark all read clears every row in one go', (tester) async {
      final repo = _FakeRepo(
        rows: [
          note(id: 'n1'),
          note(id: 'n2', title: 'Credits'),
        ],
      );
      await show(tester, overrides(repo));

      await tester.tap(find.text('Mark all read'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(repo.markAllCalls, 1);
      expect(repo.markedRead, containsAll(['n1', 'n2']));
      expect(find.text('Mark all read'), findsNothing);
      expect(find.text('Check-in due'), findsOneWidget);
      await finish(tester);
    });

    // Fired from a button with nowhere to report an error, so it has to fail
    // quietly — and leave the rows reading as the server still has them.
    testWidgets('mark all read failing does not throw, and does not lie', (
      tester,
    ) async {
      final repo = _UnwritableRepo(rows: [note(id: 'n1')]);
      await show(tester, overrides(repo));

      await tester.tap(find.text('Mark all read'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(tester.takeException(), isNull);
      expect(find.text('Mark all read'), findsOneWidget);
      expect(find.text('Check-in due'), findsOneWidget);
      await finish(tester);
    });
  });

  group('deep links', () {
    testWidgets('a recovery reminder opens the recovery flow', (tester) async {
      final repo = _FakeRepo(
        rows: [
          note(
            id: 'n1',
            title: 'Your neem needs a check-in',
            link: 'dhara://tree/t1/recover',
          ),
        ],
      );

      await show(tester, overrides(repo, trees: [overdueTree()]));

      await tester.tap(find.text('Your neem needs a check-in'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 500));

      expect(find.byType(RecoverTreeScreen), findsOneWidget);
      expect(find.text('Recover this tree'), findsOneWidget);
      expect(repo.markedRead, ['n1']);
      await finish(tester);
    });

    // A reminder outlives the gap it was about. Sending someone into a recovery
    // flow for a tree that is already back on track is a dead end, so the tree
    // itself is the fallback.
    testWidgets(
      'a recovery reminder for a tree already recovered opens the tree',
      (tester) async {
        final tree = Tree(
          id: 't1',
          ownerId: 'u1',
          speciesCode: 'neem',
          speciesName: 'Neem',
          lat: 12.9716,
          lng: 77.5946,
          plantedAt: DateTime(2026, 3, 14),
          status: TreeStatus.alive,
          nextVerifyAfter: _now.add(const Duration(days: 20)),
        );

        await show(
          tester,
          overrides(
            _FakeRepo(
              rows: [note(id: 'n1', link: 'dhara://tree/t1/recover')],
            ),
            trees: [tree],
          ),
        );

        await tester.tap(find.text('Check-in due'));
        await tester.pump();
        await tester.pump(const Duration(milliseconds: 500));

        expect(find.byType(RecoverTreeScreen), findsNothing);
        expect(find.byType(TreeDetailScreen), findsOneWidget);
        await finish(tester);
      },
    );

    testWidgets('a notification with no link stays put', (tester) async {
      final repo = _FakeRepo(
        rows: [note(id: 'n1', title: 'Welcome', type: NotificationType.system)],
      );

      await show(tester, overrides(repo));

      await tester.tap(find.text('Welcome'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.byType(NotificationsScreen), findsOneWidget);
      expect(find.byType(TreeDetailScreen), findsNothing);
      expect(repo.markedRead, ['n1']);
      await finish(tester);
    });

    // An unreadable link must behave like no link at all, not throw inside a
    // list builder and take the whole centre down.
    testWidgets('an unreadable link is harmless', (tester) async {
      final repo = _FakeRepo(
        rows: [note(id: 'n1', link: 'dhara://tree/t1/self-destruct')],
      );

      await show(tester, overrides(repo));

      await tester.tap(find.text('Check-in due'));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 400));

      expect(tester.takeException(), isNull);
      expect(find.byType(NotificationsScreen), findsOneWidget);
      expect(repo.markedRead, ['n1']);
      await finish(tester);
    });
  });

  group('the bell', () {
    testWidgets('counts the unread, and shows nothing when there are none', (
      tester,
    ) async {
      tester.view.physicalSize = const Size(900, 1600);
      tester.view.devicePixelRatio = 2;
      addTearDown(tester.view.reset);

      await tester.pumpWidget(
        ProviderScope(
          overrides: overrides(
            _FakeRepo(
              rows: [
                note(id: 'n1'),
                note(id: 'n2'),
              ],
            ),
          ),
          child: const MaterialApp(
            home: Scaffold(
              backgroundColor: Colors.black,
              body: NotificationBell(),
            ),
          ),
        ),
      );
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('2'), findsOneWidget);
      await finish(tester);

      await tester.pumpWidget(
        ProviderScope(
          overrides: overrides(_FakeRepo(rows: [note(id: 'n1', read: true)])),
          child: const MaterialApp(home: Scaffold(body: NotificationBell())),
        ),
      );
      await tester.pump(const Duration(milliseconds: 400));

      expect(find.text('1'), findsNothing);
      expect(find.byIcon(Icons.notifications_rounded), findsOneWidget);
      await finish(tester);
    });

    // A badge is decoration. A failed count must not put an error in a header.
    testWidgets('a count that fails reads as nothing to see', (tester) async {
      await tester.pumpWidget(
        ProviderScope(
          overrides: overrides(
            _FakeRepo(
              rows: [note(id: 'n1')],
              failure: const ApiFailure('offline', 'No internet connection.'),
            ),
          ),
          child: const MaterialApp(home: Scaffold(body: NotificationBell())),
        ),
      );
      await tester.pump(const Duration(milliseconds: 400));

      expect(tester.takeException(), isNull);
      expect(find.text('1'), findsNothing);
      expect(find.byIcon(Icons.notifications_rounded), findsOneWidget);
      await finish(tester);
    });
  });

  group('signed out', () {
    // Watched by a bell in two tab headers. An error there would put a retry
    // button in front of someone who has nothing to retry.
    testWidgets('reads as empty rather than failing', (tester) async {
      await show(tester, [
        authControllerProvider.overrideWith(_SignedOut.new),
        repositoryProvider.overrideWithValue(_FakeRepo(rows: [note(id: 'n1')])),
        treesControllerProvider.overrideWith(() => _Trees(const [])),
      ]);

      expect(find.text('Nothing new'), findsOneWidget);
      expect(find.text('Check-in due'), findsNothing);
      expect(find.text('Try again'), findsNothing);
      await finish(tester);
    });
  });
}
