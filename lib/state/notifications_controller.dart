import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../data/models/notification.dart';
import '../data/repository.dart';
import 'auth_controller.dart';

/// The in-app notification list.
///
/// Signed out reads as an empty list, not an error. The provider is watched by
/// the bell in two tab headers, and a thrown error there would put a retry
/// button in a header on the login screen for a user who has nothing to
/// retry — the other controllers in this folder take the same position.
class NotificationsController extends AsyncNotifier<List<AppNotification>> {
  @override
  Future<List<AppNotification>> build() async {
    final userId = ref.watch(currentUserIdProvider);
    if (userId == null) return const [];
    return ref.watch(repositoryProvider).notifications(userId);
  }

  Future<void> refresh() async {
    state = AsyncValue.data(await build());
  }

  /// Marks one row read.
  ///
  /// The local copy is updated before the write lands, because this runs as the
  /// user taps through to a tree: waiting for the server would leave the row
  /// they just opened still bold when they came back. A failed write only costs
  /// a read receipt, so it is swallowed rather than surfaced — but the row goes
  /// back to unread, so nothing on screen claims a receipt that was not saved.
  ///
  /// The badge count is invalidated only after the write lands. Doing it first
  /// re-read the server's count while the old value was still stored, which put
  /// the number straight back.
  Future<void> markRead(String id) async {
    final rows = state.value;
    if (rows == null) return;

    final target = rows.where((n) => n.id == id).firstOrNull;
    if (target == null || target.isRead) return;

    state = AsyncValue.data([
      for (final n in rows) n.id == id ? n.markRead() : n,
    ]);

    try {
      await ref.read(repositoryProvider).markNotificationRead(id);
      _invalidateCount();
    } catch (_) {
      state = AsyncValue.data(rows);
    }
  }

  /// Marks everything unread read.
  ///
  /// One write per row server-side, so the list is updated optimistically and
  /// then reloaded: the server is the only thing that knows whether every write
  /// actually landed. Nothing here is allowed to throw — it is fired from a
  /// button with nowhere to report an error, and losing a read receipt is not
  /// worth telling anyone about.
  Future<void> markAllRead() async {
    final userId = ref.read(currentUserIdProvider);
    final rows = state.value;
    if (userId == null || rows == null || rows.every((n) => n.isRead)) return;

    state = AsyncValue.data([for (final n in rows) n.markRead()]);

    try {
      await ref.read(repositoryProvider).markAllNotificationsRead(userId);
      state = AsyncValue.data(await build());
    } catch (_) {
      state = AsyncValue.data(rows);
    }
    _invalidateCount();
  }

  void _invalidateCount() => ref.invalidate(unreadNotificationsProvider);
}

final notificationsControllerProvider =
    AsyncNotifierProvider<NotificationsController, List<AppNotification>>(
      NotificationsController.new,
      // `retry: null`, as elsewhere in this folder: Riverpod 3 would retry a
      // failure ten times across about forty seconds, and the centre would show
      // a shimmer for all of it rather than saying it could not load and
      // offering the retry button.
      retry: (_, _) => null,
    );

/// How many notifications are unread.
///
/// Its own query rather than a count over the loaded list: the list is capped
/// at 50 rows, so counting it would quietly understate a long backlog. Reads
/// zero while signed out and while the first load is in flight, which is right
/// for a badge — a bell with a spinner on it says nothing useful.
final unreadNotificationsProvider = FutureProvider<int>((ref) async {
  final userId = ref.watch(currentUserIdProvider);
  if (userId == null) return 0;
  return ref.watch(repositoryProvider).unreadNotificationCount(userId);
}, retry: (_, _) => null);

/// The unread count as the bell draws it: zero on an error, zero on a load.
///
/// A badge is decoration. Propagating a failed count into the header would turn
/// a network blip into a broken-looking tab bar.
final unreadBadgeProvider = Provider<int>((ref) {
  return ref.watch(unreadNotificationsProvider).value ?? 0;
});
