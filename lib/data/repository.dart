// This Appwrite server still routes documents through /collections/:id/documents
// — the newer /tables/:id/rows endpoints return 404 — so the deprecated
// Databases API is the correct one to call here. Confining every read to this
// file keeps that single compromise in one place instead of spreading
// suppressions across the controllers.
// ignore_for_file: deprecated_member_use

import 'package:appwrite/appwrite.dart';
import 'package:appwrite/models.dart' as models;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/config/env.dart';
import '../core/services/appwrite.dart';
import 'models/footprint.dart';
import 'models/item.dart';
import 'models/notification.dart';
import 'models/profile.dart';
import 'models/reward.dart';
import 'models/tree.dart';

/// Read side of the app.
///
/// Every write that mints, moves or spends credits goes through the `api`
/// Appwrite Function instead: those rules must not be enforceable from a
/// client. Reads are safe to do directly because each privileged collection is
/// `documentSecurity: true` and the function grants per-document read access to
/// the owning user, so a query can only ever return rows the caller may see.
///
/// The one write that lives here is marking a notification read. It carries no
/// value for anyone to forge — the worst a tampered client could do is hide its
/// own reminders — so routing it through the function would add a round trip
/// and a deploy for nothing.
class Repository {
  const Repository(this._db);

  final Databases _db;

  Future<List<models.Document>> _list(
    String collectionId,
    List<String> queries,
  ) async {
    final res = await _db.listDocuments(
      databaseId: Env.databaseId,
      collectionId: collectionId,
      queries: queries,
    );
    return res.documents;
  }

  // --- Trees ---------------------------------------------------------------

  Future<List<Tree>> myTrees(String userId, {int limit = 100}) async {
    final docs = await _list(Col.trees, [
      Query.equal('ownerId', userId),
      Query.orderDesc('plantedAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => Tree.fromMap(d.data)).toList();
  }

  Future<Tree?> treeById(String treeId) async {
    try {
      final doc = await _db.getDocument(
        databaseId: Env.databaseId,
        collectionId: Col.trees,
        documentId: treeId,
      );
      return Tree.fromMap(doc.data);
    } on AppwriteException catch (e) {
      if (e.code == 404) return null;
      rethrow;
    }
  }

  Future<List<TreeVerification>> verifications(
    String treeId, {
    int limit = 24,
  }) async {
    final docs = await _list(Col.treeVerifications, [
      Query.equal('treeId', treeId),
      Query.orderDesc('verifiedAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => TreeVerification.fromMap(d.data)).toList();
  }

  Future<List<Species>> species() async {
    final docs = await _list(Col.species, [
      Query.equal('isActive', true),
      Query.orderAsc('sortOrder'),
      Query.limit(100),
    ]);
    return docs.map((d) => Species.fromMap(d.data)).toList();
  }

  /// Every period this tree's check-in window closed on with nothing submitted,
  /// oldest first.
  ///
  /// Ordered on the client because `periodKey` is a 'YYYY-MM' string and sorts
  /// lexicographically, which is also chronologically — no index needed for a
  /// list this short. Rows are readable by the owner only, so this can only
  /// ever return periods for a tree the caller owns.
  Future<List<TreeMissedPeriod>> missedPeriods(
    String treeId, {
    int limit = 100,
  }) async {
    final docs = await _list(Col.treeMissedPeriods, [
      Query.equal('treeId', treeId),
      Query.limit(limit),
    ]);
    final rows = docs.map((d) => TreeMissedPeriod.fromMap(d.data)).toList()
      ..sort((a, b) => a.periodKey.compareTo(b.periodKey));
    return rows;
  }

  // --- Notifications -------------------------------------------------------

  Future<List<AppNotification>> notifications(
    String userId, {
    int limit = 50,
  }) async {
    final docs = await _list(Col.notifications, [
      Query.equal('userId', userId),
      Query.orderDesc('createdAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => AppNotification.fromMap(d.data)).toList();
  }

  /// How many are unread, for the badge on the bell.
  ///
  /// Reads `total` from the query rather than counting the returned documents,
  /// so a user with 200 unread rows does not have 200 documents fetched to
  /// draw one number. The limit of 1 is the smallest page Appwrite accepts.
  Future<int> unreadNotificationCount(String userId) async {
    final res = await _db.listDocuments(
      databaseId: Env.databaseId,
      collectionId: Col.notifications,
      queries: [
        Query.equal('userId', userId),
        Query.equal('isRead', false),
        Query.limit(1),
      ],
    );
    return res.total;
  }

  /// Marks one notification read.
  ///
  /// The one direct write in this file. It is safe here because the server
  /// grants the owner update permission on each row and `isRead` is the only
  /// field this touches: nothing about a read receipt can mint, move or spend
  /// a credit, so there is nothing for the function to enforce.
  Future<void> markNotificationRead(String id) async {
    await _db.updateDocument(
      databaseId: Env.databaseId,
      collectionId: Col.notifications,
      documentId: id,
      data: {'isRead': true},
    );
  }

  /// Marks every unread notification read.
  ///
  /// Appwrite has no bulk update for the client SDK, so this is one call per
  /// row. Failures are collected rather than thrown on the first one: leaving
  /// the rest unread because row three was already gone would make the action
  /// look broken on a retry.
  Future<void> markAllNotificationsRead(String userId, {int limit = 100}) async {
    final docs = await _list(Col.notifications, [
      Query.equal('userId', userId),
      Query.equal('isRead', false),
      Query.orderDesc('createdAt'),
      Query.limit(limit),
    ]);

    await Future.wait(
      docs.map((d) async {
        try {
          await markNotificationRead(d.$id);
        } catch (_) {
          // Already read, or gone. Either way the user's intent is satisfied.
        }
      }),
    );
  }

  // --- Custody chain -------------------------------------------------------

  /// Items currently in the caller's hands, newest movement first.
  Future<List<TrackedItem>> myItems(String userId, {int limit = 100}) async {
    final docs = await _list(Col.items, [
      Query.equal('holderId', userId),
      Query.orderDesc(r'$updatedAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => TrackedItem.fromMap(d.data)).toList();
  }

  Future<List<CustodyEvent>> custodyHistory(
    String itemId, {
    int limit = 50,
  }) async {
    final docs = await _list(Col.custodyEvents, [
      Query.equal('itemId', itemId),
      Query.orderDesc('occurredAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => CustodyEvent.fromMap(d.data)).toList();
  }

  // --- Credits and rewards -------------------------------------------------

  Future<List<Reward>> rewards() async {
    final docs = await _list(Col.rewards, [
      Query.equal('isActive', true),
      Query.orderAsc('sortOrder'),
      Query.limit(100),
    ]);
    return docs.map((d) => Reward.fromMap(d.data)).toList();
  }

  Future<List<Redemption>> myRedemptions(String userId, {int limit = 50}) async {
    final docs = await _list(Col.redemptions, [
      Query.equal('userId', userId),
      Query.orderDesc('requestedAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => Redemption.fromMap(d.data)).toList();
  }

  Future<List<CreditEntry>> ledger(String userId, {int limit = 60}) async {
    final docs = await _list(Col.creditLedger, [
      Query.equal('userId', userId),
      Query.orderDesc('occurredAt'),
      Query.limit(limit),
    ]);
    return docs.map((d) => CreditEntry.fromMap(d.data)).toList();
  }

  /// The bill account backing electricity redemptions, if one is on file.
  Future<Map<String, dynamic>?> primaryElectricityAccount(String userId) async {
    final docs = await _list(Col.electricityAccounts, [
      Query.equal('userId', userId),
      Query.orderDesc('submittedAt'),
      Query.limit(1),
    ]);
    return docs.isEmpty ? null : docs.first.data;
  }

  // --- Carbon footprint ----------------------------------------------------

  /// The caller's saved months, newest first. Each row is readable only by its
  /// owner, so the query can only ever return the caller's own.
  Future<List<FootprintEntry>> myFootprints(String userId, {int limit = 24}) async {
    final docs = await _list(Col.footprints, [
      Query.equal('userId', userId),
      Query.orderDesc('monthKey'),
      Query.limit(limit),
    ]);
    return docs.map((d) => FootprintEntry.fromMap(d.data)).toList();
  }

  // --- Gamification --------------------------------------------------------

  Future<List<LeaderboardEntry>> leaderboard({
    String period = 'all_time',
    int limit = 100,
  }) async {
    final docs = await _list(Col.leaderboard, [
      Query.equal('period', period),
      Query.orderAsc('rank'),
      Query.limit(limit),
    ]);
    return docs.map((d) => LeaderboardEntry.fromMap(d.data)).toList();
  }

  /// The badge catalog joined with what the caller has already earned, so the
  /// UI can show locked badges with live progress rather than hiding them.
  Future<List<BadgeItem>> badges(String userId) async {
    final results = await Future.wait([
      _list(Col.badges, [
        Query.equal('isActive', true),
        Query.orderAsc('sortOrder'),
        Query.limit(100),
      ]),
      _list(Col.userBadges, [
        Query.equal('userId', userId),
        Query.limit(100),
      ]),
    ]);

    final earnedAt = <String, DateTime>{};
    for (final doc in results[1]) {
      final code = doc.data['badgeCode'];
      final when = doc.data['earnedAt'];
      if (code is String && when is String) {
        final parsed = DateTime.tryParse(when);
        if (parsed != null) earnedAt[code] = parsed;
      }
    }

    return results[0]
        .map((d) => BadgeItem.fromMap(d.data, earnedAt: earnedAt[d.data['code']]))
        .toList();
  }

  // --- Profile -------------------------------------------------------------

  Future<Profile?> profile(String userId) async {
    try {
      final doc = await _db.getDocument(
        databaseId: Env.databaseId,
        collectionId: Col.profiles,
        documentId: userId,
      );
      return Profile.fromMap(doc.data);
    } on AppwriteException catch (e) {
      if (e.code == 404) return null;
      rethrow;
    }
  }
}

final repositoryProvider = Provider<Repository>(
  (ref) => Repository(ref.watch(databasesProvider)),
);
