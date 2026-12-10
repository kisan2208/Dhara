import 'dart:convert';

import 'package:appwrite/appwrite.dart';
import 'package:appwrite/models.dart' as models;
import 'package:dhara/core/services/api.dart';
import 'package:dhara/core/services/appwrite.dart';
import 'package:dhara/data/models/notification.dart';
import 'package:dhara/data/models/tree.dart';
import 'package:dhara/state/trees_controller.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Tree tree({
  TreeStatus status = TreeStatus.alive,
  int misses = 0,
  int missedPeriods = 0,
  DateTime? opens,
  DateTime? closes,
  TreeHealth health = TreeHealth.unknown,
  DateTime? lastApproved,
}) => Tree(
  id: 't1',
  ownerId: 'u1',
  speciesCode: 'neem',
  speciesName: 'Neem',
  lat: 12.9,
  lng: 77.6,
  plantedAt: DateTime.now().subtract(const Duration(days: 200)),
  status: status,
  consecutiveMisses: misses,
  missedPeriods: missedPeriods,
  nextVerifyAfter: opens,
  verifyWindowEnd: closes,
  health: health,
  lastApprovedAt: lastApproved,
);

final past = DateTime.now().subtract(const Duration(days: 2));
final future = DateTime.now().add(const Duration(days: 2));

class _Account extends Fake implements Account {
  @override
  dynamic noSuchMethod(Invocation i) {
    if (i.memberName == #createJWT) {
      return Future.value(models.Jwt(jwt: 'token'));
    }
    return super.noSuchMethod(i);
  }
}

/// Records the path and body of the one execution it is given.
class _Functions extends Fake implements Functions {
  String? path;
  Map<String, dynamic>? body;

  @override
  dynamic noSuchMethod(Invocation i) {
    if (i.memberName != #createExecution) return super.noSuchMethod(i);
    path = i.namedArguments[#path] as String?;
    body =
        jsonDecode(i.namedArguments[#body] as String) as Map<String, dynamic>;
    return Future.value(
      models.Execution.fromMap({
        r'$id': 'e1',
        r'$createdAt': '2026-10-18T00:00:00.000Z',
        r'$updatedAt': '2026-10-18T00:00:00.000Z',
        r'$permissions': <String>[],
        'resourceId': 'api',
        'resourceType': 'functions',
        'deploymentId': 'd',
        'trigger': 'http',
        'status': 'completed',
        'requestMethod': 'POST',
        'requestPath': path ?? '',
        'requestHeaders': <Map<String, dynamic>>[],
        'responseStatusCode': 200,
        'responseBody': '{"ok":true,"data":{}}',
        'responseHeaders': <Map<String, dynamic>>[],
        'logs': '',
        'errors': '',
        'duration': 0.1,
      }),
    );
  }
}

({Api api, _Functions fn}) apiHarness() {
  final fn = _Functions();
  final container = ProviderContainer(
    overrides: [
      accountProvider.overrideWithValue(_Account()),
      functionsProvider.overrideWithValue(fn),
    ],
  );
  addTearDown(container.dispose);
  return (api: container.read(apiProvider), fn: fn);
}

void main() {
  group('Tree parsing', () {
    // Every tracking field is optional server-side, because the collection
    // already held rows when they were added. A row from before this feature
    // has to read as "nothing is known", not as a default that looks like a
    // finding.
    test('an old document with none of the new fields parses', () {
      final old = Tree.fromMap({
        r'$id': 't1',
        'ownerId': 'u1',
        'speciesCode': 'neem',
        'speciesName': 'Neem',
        'lat': 12.9,
        'lng': 77.6,
        'plantedAt': '2026-01-04T09:00:00.000Z',
        'status': 'alive',
      });

      expect(old.health, TreeHealth.unknown);
      expect(old.healthConfidence, 0);
      expect(old.healthAssessedAt, isNull);
      expect(old.healthSource, '');
      expect(old.lastApprovedPhotoFileId, isNull);
      expect(old.lastApprovedAt, isNull);
      expect(old.missedPeriods, 0);
      expect(old.recoveryCount, 0);
      expect(old.lastRecoveredAt, isNull);
      expect(old.lastMissedPeriodKey, '');
      expect(old.identityVerdict, IdentityVerdict.none);
      expect(old.identityConfidence, 0);
      expect(old.closedAt, isNull);
      expect(old.closedReason, '');
      expect(old.sinceLastApproved, isNull);
    });

    test('reads a full tracking row', () {
      final full = Tree.fromMap({
        r'$id': 't2',
        'ownerId': 'u1',
        'speciesCode': 'neem',
        'speciesName': 'Neem',
        'lat': 12.9,
        'lng': 77.6,
        'plantedAt': '2026-01-04T09:00:00.000Z',
        'status': 'missed',
        'consecutiveMisses': 2,
        'healthStatus': 'needs_care',
        'healthConfidence': 0.72,
        'healthAssessedAt': '2026-11-02T09:00:00.000Z',
        'healthSource': 'ai',
        'lastApprovedPhotoFileId': 'file_9',
        'lastApprovedAt': '2026-09-02T09:00:00.000Z',
        'missedPeriods': 3,
        'recoveryCount': 1,
        'lastRecoveredAt': '2026-06-02T09:00:00.000Z',
        'lastMissedPeriodKey': '2026-11',
        'identityVerdict': 'UNCERTAIN',
        'identityConfidence': 0.64,
      });

      expect(full.health, TreeHealth.needsCare);
      expect(full.healthConfidence, closeTo(0.72, 1e-9));
      expect(full.healthSource, 'ai');
      expect(full.lastApprovedPhotoFileId, 'file_9');
      expect(full.missedPeriods, 3);
      expect(full.recoveryCount, 1);
      expect(full.lastMissedPeriodKey, '2026-11');
      expect(full.identityVerdict, IdentityVerdict.uncertain);
      expect(full.identityConfidence, closeTo(0.64, 1e-9));
    });

    // The server stores these as plain strings rather than enum attributes so a
    // new label can ship without a migration. The cost is that the app can be
    // handed a word it has never heard of, and it must not throw on one.
    test('an unknown health or identity value reads as unknown', () {
      final odd = Tree.fromMap({
        r'$id': 't3',
        'plantedAt': '2026-01-04T09:00:00.000Z',
        'status': 'alive',
        'healthStatus': 'thriving_wildly',
        'identityVerdict': 'maybe_ish',
      });
      expect(odd.health, TreeHealth.unknown);
      expect(odd.identityVerdict, IdentityVerdict.none);
    });

    test('a numeric field arriving as a string still counts', () {
      final odd = Tree.fromMap({
        r'$id': 't4',
        'plantedAt': '2026-01-04T09:00:00.000Z',
        'status': 'alive',
        'missedPeriods': '4',
        'healthConfidence': '0.5',
      });
      expect(odd.missedPeriods, 4);
      expect(odd.healthConfidence, closeTo(0.5, 1e-9));
    });

    // Equatable decides whether the UI rebuilds. A tree whose condition or
    // missed count changed while its id and status did not has to compare
    // unequal, or the card goes on showing the old answer after a check-in.
    test('a changed condition or missed count makes two trees unequal', () {
      expect(tree(health: TreeHealth.healthy), isNot(tree()));
      expect(tree(missedPeriods: 2), isNot(tree()));
      expect(tree(lastApproved: past), isNot(tree()));
      expect(tree(), tree());
    });
  });

  group('TreeHealth', () {
    test('round-trips every wire value the server writes', () {
      for (final h in TreeHealth.values) {
        expect(TreeHealth.parse(h.wire), h);
      }
    });

    test(
      'an absent value is not assessed, which is not the same as uncertain',
      () {
        expect(TreeHealth.parse(null), TreeHealth.unknown);
        expect(TreeHealth.unknown.isAssessed, isFalse);
        expect(TreeHealth.uncertain.isAssessed, isTrue);
      },
    );

    test('damage and suspected death are the ones worth raising', () {
      expect(TreeHealth.damaged.isConcerning, isTrue);
      expect(TreeHealth.deadSuspected.isConcerning, isTrue);
      expect(TreeHealth.needsCare.isConcerning, isFalse);
      expect(TreeHealth.healthy.isConcerning, isFalse);
    });

    test('every state has a label a person can read', () {
      for (final h in TreeHealth.values) {
        expect(h.label, isNotEmpty);
      }
    });
  });

  group('IdentityVerdict', () {
    test('round-trips every wire value', () {
      for (final v in IdentityVerdict.values) {
        expect(IdentityVerdict.parse(v.wire), v);
      }
    });

    test('no comparison is distinct from one that settled nothing', () {
      // 'Not assessed' claims nothing. 'Uncertain' is a comparison that was
      // made and came out ambiguous, which is a reason to hold a check-in.
      expect(IdentityVerdict.parse(''), IdentityVerdict.none);
      expect(IdentityVerdict.none.isCompared, isFalse);
      expect(IdentityVerdict.uncertain.isCompared, isTrue);
    });
  });

  // The distinction the whole feature rests on. `isVerifiable` means the
  // on-time window is open right now and nothing else; it goes false the
  // moment the window closes, which is exactly when a tree starts needing
  // recovery instead.
  group('what a tree needs doing', () {
    test('an up-to-date tree inside its window is verifiable, not overdue', () {
      final t = tree(opens: past, closes: future);
      expect(t.isVerifiable, isTrue);
      expect(t.isOverdue, isFalse);
      expect(t.isRecoverable, isFalse);
      expect(t.needsAction, isTrue);
      expect(t.isClosed, isFalse);
    });

    test('a closed window with no misses leaves nothing to do', () {
      final t = tree(opens: future);
      expect(t.isVerifiable, isFalse);
      expect(t.isOverdue, isFalse);
      expect(t.needsAction, isFalse);
    });

    test('a missed tree is overdue and recoverable, never verifiable', () {
      // `closes` alone is not enough: with no `nextVerifyAfter` at all the
      // existing getter treats the window as open, which is how a tree with no
      // schedule yet behaves. Both ends are set here so this is genuinely a
      // closed window.
      final t = tree(
        status: TreeStatus.missed,
        misses: 2,
        opens: DateTime.now().subtract(const Duration(days: 40)),
        closes: past,
      );
      expect(t.isVerifiable, isFalse);
      expect(t.isOverdue, isTrue);
      expect(t.isRecoverable, isTrue);
      expect(t.needsAction, isTrue);
      expect(t.canEverEarnAgain, isTrue);
    });

    // at_risk is the server's first rung: one miss inside the grace period.
    test('an at-risk tree is overdue even with the counter at zero', () {
      expect(tree(status: TreeStatus.atRisk).isOverdue, isTrue);
    });

    test('the counter alone makes a tree overdue', () {
      expect(tree(status: TreeStatus.alive, misses: 1).isOverdue, isTrue);
      expect(tree(status: TreeStatus.alive, misses: 1).isRecoverable, isTrue);
    });

    // Going quiet never loses a tree. Only an audited decision closes one, so
    // however long the gap, the owner is offered a way back.
    test('a long gap is still recoverable', () {
      final t = tree(
        status: TreeStatus.missed,
        misses: 11,
        opens: DateTime.now().subtract(const Duration(days: 340)),
        closes: past,
      );
      expect(t.isRecoverable, isTrue);
      expect(t.isClosed, isFalse);
    });

    test('a closed tree is neither verifiable nor recoverable', () {
      for (final status in [TreeStatus.dead, TreeStatus.rejected]) {
        final t = tree(status: status, misses: 3, opens: past, closes: future);
        expect(t.isVerifiable, isFalse, reason: status.name);
        expect(t.isRecoverable, isFalse, reason: status.name);
        expect(t.needsAction, isFalse, reason: status.name);
        expect(t.isClosed, isTrue, reason: status.name);
        expect(t.canEverEarnAgain, isFalse, reason: status.name);
      }
    });

    // A registration still in the queue owes nothing: the member does not
    // control how long a review takes, and offering a recovery would be asking
    // them to fix something that is not theirs.
    test('a tree still awaiting its first review is not recoverable', () {
      final t = tree(status: TreeStatus.pendingReview, misses: 2);
      expect(t.isOverdue, isTrue);
      expect(t.isRecoverable, isFalse);
      expect(t.isClosed, isFalse);
    });

    test('time since the last approved check-in, not the last attempt', () {
      final t = tree(
        lastApproved: DateTime.now().subtract(const Duration(days: 70)),
      );
      expect(t.sinceLastApproved!.inDays, 70);
    });
  });

  group('TreeVerification parsing', () {
    test('an old row without the new fields reads as a plain check-in', () {
      final row = TreeVerification.fromMap({
        r'$id': 'v1',
        'treeId': 't1',
        'monthKey': '2026-03',
        'status': 'approved',
        'verifiedAt': '2026-03-04T09:00:00.000Z',
      });

      expect(row.kind, TreeVerificationKind.unknown);
      expect(row.isLate, isFalse);
      expect(row.missedPeriodsBefore, 0);
      expect(row.periodKey, '');
      expect(row.health, TreeHealth.unknown);
      expect(row.identityVerdict, IdentityVerdict.none);
      expect(row.userCondition, TreeHealth.unknown);
      expect(row.conditionNote, '');
      expect(row.growthNote, '');
      expect(row.closedAGap, isFalse);
    });

    test('reads a recovery row', () {
      final row = TreeVerification.fromMap({
        r'$id': 'v2',
        'treeId': 't1',
        'monthKey': '2026-09',
        'status': 'manual_review',
        'verifiedAt': '2026-09-04T09:00:00.000Z',
        'kind': 'recovery',
        'isLate': true,
        'missedPeriodsBefore': 3,
        'periodKey': '2026-08',
        'healthStatus': 'damaged',
        'healthConfidence': 0.8,
        'healthEvidence': 'Leaves stripped\nTrunk intact',
        'identityVerdict': 'SAME_TREE_LIKELY',
        'identityConfidence': 0.91,
        'identityModel': 'gemini-2.5-flash',
        'comparedToFileId': 'file_1',
        'userCondition': 'damaged',
        'conditionNote': 'A goat got to it.',
        'growthNote': 'Taller than last year.',
      });

      expect(row.kind, TreeVerificationKind.recovery);
      expect(row.isLate, isTrue);
      expect(row.missedPeriodsBefore, 3);
      expect(row.periodKey, '2026-08');
      expect(row.health, TreeHealth.damaged);
      expect(row.identityVerdict, IdentityVerdict.sameTreeLikely);
      expect(row.userCondition, TreeHealth.damaged);
      expect(row.conditionNote, 'A goat got to it.');
      expect(row.closedAGap, isTrue);
    });

    test('every kind round-trips, and an unknown one does not throw', () {
      for (final k in TreeVerificationKind.values) {
        expect(TreeVerificationKind.parse(k.wire), k);
      }
      expect(
        TreeVerificationKind.parse('backdated'),
        TreeVerificationKind.unknown,
      );
    });

    // A late check-in that closed a gap is a recovery in all but name, and the
    // timeline has to read it as one.
    test('a late row with misses behind it counts as closing a gap', () {
      final row = TreeVerification.fromMap({
        r'$id': 'v3',
        'status': 'approved',
        'verifiedAt': '2026-09-04T09:00:00.000Z',
        'kind': 'late',
        'missedPeriodsBefore': 1,
      });
      expect(row.closedAGap, isTrue);
    });
  });

  group('TreeMissedPeriod', () {
    test('reads a server row', () {
      final row = TreeMissedPeriod.fromMap({
        r'$id': 'p1',
        'treeId': 't1',
        'userId': 'u1',
        'periodKey': '2026-07',
        'windowOpenedAt': '2026-07-01T00:00:00.000Z',
        'windowClosedAt': '2026-07-08T00:00:00.000Z',
        'detectedAt': '2026-07-09T03:00:00.000Z',
        'consecutiveIndex': 2,
        'recovered': true,
        'recoveredAt': '2026-09-04T09:00:00.000Z',
        'recoveryVerificationId': 'v2',
        'treeStatusAfter': 'missed',
      });

      expect(row.periodKey, '2026-07');
      expect(row.consecutiveIndex, 2);
      expect(row.recovered, isTrue);
      expect(row.isOpen, isFalse);
      expect(row.month, DateTime(2026, 7));
    });

    test('a row with only an id and a period is still readable', () {
      final row = TreeMissedPeriod.fromMap({
        r'$id': 'p2',
        'periodKey': '2026-11',
      });
      expect(row.isOpen, isTrue);
      expect(row.consecutiveIndex, 1);
      expect(row.recoveredAt, isNull);
    });

    // A malformed period key must not take a history screen down with it.
    test(
      'a period key that is not YYYY-MM has no month, and does not throw',
      () {
        expect(TreeMissedPeriod.fromMap({'periodKey': ''}).month, isNull);
        expect(TreeMissedPeriod.fromMap({'periodKey': '2026'}).month, isNull);
        expect(
          TreeMissedPeriod.fromMap({'periodKey': 'last-July'}).month,
          isNull,
        );
        expect(
          TreeMissedPeriod.fromMap({'periodKey': '2026-13'}).month,
          isNull,
        );
        expect(
          TreeMissedPeriod.fromMap({'periodKey': '2026-00'}).month,
          isNull,
        );
      },
    );
  });

  group('TreeHistory', () {
    Map<String, dynamic> response() => {
      'tree': {
        r'$id': 't1',
        'plantedAt': '2026-01-04T09:00:00.000Z',
        'status': 'missed',
      },
      'verifications': [
        {
          r'$id': 'v1',
          'status': 'approved',
          'verifiedAt': '2026-03-04T09:00:00.000Z',
          'creditsAwarded': 10,
          'heightCm': 40,
        },
        {
          r'$id': 'v2',
          'status': 'manual_review',
          'verifiedAt': '2026-09-04T09:00:00.000Z',
          'creditsAwarded': 0,
          'heightCm': 90,
          'kind': 'recovery',
        },
      ],
      'missedPeriods': [
        {r'$id': 'p1', 'periodKey': '2026-07', 'recovered': true},
        {r'$id': 'p2', 'periodKey': '2026-08'},
      ],
      'summary': {
        'total': 2,
        'open': 1,
        'recovered': 1,
        'openPeriodKeys': ['2026-08'],
        'firstMissedPeriodKey': '2026-07',
        'lastMissedPeriodKey': '2026-08',
      },
      'canCheckIn': true,
      'checkInKind': 'recovery',
      'blockedReason': '',
      'nextVerifyAfter': '2026-10-01T00:00:00.000Z',
      'verifyWindowEnd': '2026-10-08T00:00:00.000Z',
    };

    test('reads the whole envelope', () {
      final h = TreeHistory.fromMap(response());

      expect(h.tree?.status, TreeStatus.missed);
      expect(h.verifications, hasLength(2));
      expect(h.missedPeriods, hasLength(2));
      expect(h.canCheckIn, isTrue);
      expect(h.checkInKind, TreeVerificationKind.recovery);
      expect(h.totalMissed, 2);
      expect(h.openMissed, 1);
      expect(h.recoveredMissed, 1);
      expect(h.openPeriodKeys, ['2026-08']);
      expect(h.firstMissedPeriodKey, '2026-07');
      expect(h.openPeriods, hasLength(1));
      expect(h.recoveredPeriods, hasLength(1));
    });

    // Credits may only ever be counted from approved rows. A submission still
    // under review has moved nothing, and adding it here is how a balance on
    // screen came to disagree with the ledger.
    test('counts credits from approved rows only', () {
      final h = TreeHistory.fromMap(response());
      expect(h.approved, hasLength(1));
      expect(h.creditsEarned, 10);
    });

    test('an empty response does not throw and claims nothing', () {
      final h = TreeHistory.fromMap(const {});
      expect(h.tree, isNull);
      expect(h.verifications, isEmpty);
      expect(h.missedPeriods, isEmpty);
      expect(h.canCheckIn, isFalse);
      expect(h.creditsEarned, 0);
      expect(h.recoveryWindowPassed, isFalse);
    });

    test('a malformed row is skipped rather than losing the rest', () {
      final h = TreeHistory.fromMap({
        'verifications': [
          'not a row',
          {r'$id': 'v1', 'status': 'approved', 'creditsAwarded': 5},
        ],
      });
      expect(h.verifications, hasLength(1));
      expect(h.creditsEarned, 5);
    });

    test('names the one state the owner cannot act their way out of', () {
      final h = TreeHistory.fromMap({
        'canCheckIn': false,
        'blockedReason': 'recovery_window_passed',
      });
      expect(h.recoveryWindowPassed, isTrue);

      final waiting = TreeHistory.fromMap({
        'canCheckIn': false,
        'blockedReason': 'window_not_open',
      });
      expect(waiting.recoveryWindowPassed, isFalse);
    });
  });

  group('TreeSubmission', () {
    TreeSubmission at({
      int credits = 0,
      bool review = false,
      TreeVerificationKind kind = TreeVerificationKind.unknown,
    }) => TreeSubmission(
      creditsAwarded: credits,
      needsReview: review,
      kind: kind,
    );

    // Held for review is its own outcome. It is not a failure, and calling it a
    // success is what left people believing credits had landed.
    test('held for review is neither approved nor an error', () {
      final held = at(review: true);
      expect(held.needsReview, isTrue);
      expect(held.isApproved, isFalse);
      expect(held.creditsAwarded, 0);
    });

    test('approved and paid reads as approved', () {
      final paid = at(credits: 12);
      expect(paid.isApproved, isTrue);
      expect(paid.totalCredits, 12);
    });

    test('the kind comes from the server, not the route that was called', () {
      expect(at(kind: TreeVerificationKind.recovery).isRecovery, isTrue);
      // The recovery route can return an ordinary on-time check-in: the server
      // reads the schedule, and the client's choice of route does not decide.
      expect(at(kind: TreeVerificationKind.onTime).isRecovery, isFalse);
    });
  });

  group('what the client sends', () {
    Future<void> send(Api api, {String condition = '', bool recovery = true}) {
      final call = recovery ? api.recoverTree : api.verifyTree;
      return call(
        treeId: 't1',
        lat: 12.9,
        lng: 77.6,
        accuracyM: 6,
        photoFileId: 'file_1',
        phash: 'abcd',
        mocked: false,
        heightCm: 90,
        plantConfidence: 0.8,
        labels: const ['plant:0.90'],
        condition: condition,
      );
    }

    test('a recovery goes to its own route, a check-in to the other', () async {
      final a = apiHarness();
      await send(a.api);
      expect(a.fn.path, '/tree/recover');

      final b = apiHarness();
      await send(b.api, recovery: false);
      expect(b.fn.path, '/tree/verify');
    });

    // The client is untrusted. It reports where it stood and what it
    // photographed; a status, a verification date, a credit figure or an AI
    // verdict coming from here would be a number the server had to either
    // ignore or trust, and neither is acceptable.
    test('never a status, a date, a credit figure or a verdict', () async {
      final a = apiHarness();
      await send(a.api, condition: 'damaged');

      for (final forbidden in [
        'status',
        'healthStatus',
        'verifiedAt',
        'lastVerifiedAt',
        'creditsAwarded',
        'credits',
        'kind',
        'identityVerdict',
        'needsReview',
        'missedPeriods',
        'periodKey',
        'userId',
      ]) {
        expect(
          a.fn.body!.containsKey(forbidden),
          isFalse,
          reason: 'the client must not send $forbidden',
        );
      }

      // What it does send: observations.
      expect(a.fn.body!['treeId'], 't1');
      expect(a.fn.body!['lat'], 12.9);
      expect(a.fn.body!['photoFileId'], 'file_1');
      expect(a.fn.body!['phash'], 'abcd');
      expect(a.fn.body!['heightCm'], 90);
      expect(a.fn.body!['condition'], 'damaged');
    });

    // An absent condition means "the owner did not say", which the server
    // treats differently from an empty answer.
    test(
      'an unanswered condition or note is left out, not sent blank',
      () async {
        final a = apiHarness();
        await send(a.api);
        expect(a.fn.body!.containsKey('condition'), isFalse);
        expect(a.fn.body!.containsKey('conditionNote'), isFalse);
        expect(a.fn.body!.containsKey('growthNote'), isFalse);
      },
    );

    test('notes are trimmed, and whitespace alone is not a note', () async {
      final a = apiHarness();
      await a.api.recoverTree(
        treeId: 't1',
        lat: 0,
        lng: 0,
        accuracyM: 5,
        photoFileId: 'f',
        phash: 'p',
        mocked: false,
        heightCm: 0,
        conditionNote: '  A goat got to it.  ',
        growthNote: '   ',
      );
      expect(a.fn.body!['conditionNote'], 'A goat got to it.');
      expect(a.fn.body!.containsKey('growthNote'), isFalse);
    });

    test('history asks for one tree and nothing else', () async {
      final a = apiHarness();
      await a.api.treeHistory('t1');
      expect(a.fn.path, '/tree/history');
      expect(a.fn.body, {'treeId': 't1'});
    });
  });

  group('DeepLink', () {
    test('reads a plain tree link', () {
      expect(
        DeepLink.parse('dhara://tree/abc123'),
        const DeepLink(id: 'abc123', action: DeepLinkAction.open),
      );
    });

    test('reads the verify and recover actions', () {
      expect(
        DeepLink.parse('dhara://tree/abc123/verify'),
        const DeepLink(id: 'abc123', action: DeepLinkAction.verify),
      );
      expect(
        DeepLink.parse('dhara://tree/abc123/recover'),
        const DeepLink(id: 'abc123', action: DeepLinkAction.recover),
      );
    });

    // Appwrite document IDs are mixed case. Routing the link through a URI
    // parser lowercased the host, and the tree lookup then found nothing.
    test('keeps a mixed-case document id exactly as written', () {
      expect(DeepLink.parse('dhara://tree/6aA42571B')?.id, '6aA42571B');
    });

    test('tolerates surrounding whitespace and a trailing slash', () {
      expect(DeepLink.parse('  dhara://tree/t1  ')?.id, 't1');
      expect(DeepLink.parse('dhara://tree/t1/')?.action, DeepLinkAction.open);
    });

    // A malformed link must yield null rather than throw: this is parsed inside
    // a list builder, where an exception costs the whole notification centre.
    test('anything malformed is null, not an exception', () {
      for (final raw in [
        null,
        '',
        '   ',
        'dhara://tree/',
        'dhara://tree',
        'dhara://profile/u1',
        'https://dhara.app/tree/t1',
        'dhara://tree/t1/delete',
        'dhara://tree/t1/verify/now',
        'tree/t1',
        'dhara:/tree/t1',
      ]) {
        expect(DeepLink.parse(raw), isNull, reason: '$raw');
      }
    });

    /// A planting notification's link.
    ///
    /// The server first sent these as a bare `/planting/<id>` path, copied
    /// from an older codebase whose parser was path-based. This one keys on
    /// the scheme, so the link parsed to null and every planting notification
    /// — place ready, new time proposed, planting complete — was silently
    /// untappable. Nothing failed; the chevron just never appeared.
    test('a planting link parses to the request, not to a tree', () {
      final link = DeepLink.parse('dhara://planting/req123');
      expect(link, isNotNull);
      expect(link!.target, DeepLinkTarget.planting);
      expect(link.id, 'req123');
      // One screen, and what can be done there follows the request's status.
      expect(link.action, DeepLinkAction.open);
    });

    test('a tree link still reads as a tree', () {
      expect(DeepLink.parse('dhara://tree/t1')?.target, DeepLinkTarget.tree);
    });

    test('the two targets are not interchangeable', () {
      // Same id, different thing. Equality has to tell them apart or a planting
      // link could be mistaken for a tree link in any collection or cache.
      expect(
        DeepLink.parse('dhara://planting/x1'),
        isNot(DeepLink.parse('dhara://tree/x1')),
      );
    });

    test('a planting id is kept byte-exact, like a tree id', () {
      expect(DeepLink.parse('dhara://planting/6aA42571B')?.id, '6aA42571B');
    });

    test('a malformed planting link is refused rather than half-read', () {
      for (final raw in [
        'dhara://planting/',
        'dhara://planting',
        '/planting/r1',
        'planting/r1',
      ]) {
        expect(DeepLink.parse(raw), isNull, reason: raw);
      }
    });
  });

  group('AppNotification', () {
    test('reads a server row', () {
      final row = AppNotification.fromMap({
        r'$id': 'n1',
        'userId': 'u1',
        'title': 'Check-in due',
        'body': 'Your neem is due this week.',
        'type': 'verify_due',
        'refId': 't1',
        'deepLink': 'dhara://tree/t1/verify',
        'isRead': false,
        'createdAt': '2026-11-02T09:00:00.000Z',
      });

      expect(row.type, NotificationType.verifyDue);
      expect(row.isRead, isFalse);
      expect(row.deepLink?.action, DeepLinkAction.verify);
      expect(row.deepLink?.id, 't1');
    });

    // These rows have been written since the first release, long before
    // anything read them, so an old one may be missing almost everything.
    test('a row with nothing but an id is readable', () {
      final row = AppNotification.fromMap({r'$id': 'n2'});
      expect(row.title, '');
      expect(row.body, '');
      expect(row.type, NotificationType.system);
      expect(row.isRead, isFalse);
      expect(row.deepLink, isNull);
    });

    test('a type the app has never heard of still shows as a notification', () {
      final row = AppNotification.fromMap({r'$id': 'n3', 'type': 'carbon_tip'});
      expect(row.type, NotificationType.system);
    });

    test('every type the server writes round-trips and has a label', () {
      for (final t in NotificationType.values) {
        expect(NotificationType.parse(t.wire), t);
        expect(t.label, isNotEmpty);
      }
    });

    test('an unreadable link is kept verbatim rather than discarded', () {
      final row = AppNotification.fromMap({
        r'$id': 'n4',
        'deepLink': 'dhara://tree/t1/explode',
      });
      expect(row.deepLink, isNull);
      expect(row.deepLinkRaw, 'dhara://tree/t1/explode');
    });

    test('marking read changes only that', () {
      final row = AppNotification(
        id: 'n5',
        title: 'Credits',
        createdAt: DateTime(2026, 11, 2),
      );
      final read = row.markRead();
      expect(read.isRead, isTrue);
      expect(read.id, row.id);
      expect(read.title, row.title);
      expect(read.createdAt, row.createdAt);
      expect(read, isNot(row));
    });
  });
}
