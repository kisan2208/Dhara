import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/notification.dart';
import '../../../state/notifications_controller.dart';
import '../../../state/trees_controller.dart';
import '../../widgets/common.dart';
import '../../widgets/motion.dart';
import '../trees/planting_detail_screen.dart';
import '../trees/recover_tree_screen.dart';
import '../trees/tree_detail_screen.dart';
import '../trees/verify_tree_screen.dart';

/// Everything the server has told this user, oldest habit first: read it, then
/// act on it.
///
/// Reached from the bell in the trees and profile headers rather than a sixth
/// tab. Five tabs is already the most a bottom bar carries well, and a
/// notification list is somewhere you visit, not somewhere you work.
class NotificationsScreen extends ConsumerWidget {
  const NotificationsScreen({super.key});

  static Future<void> push(BuildContext context) {
    Haptics.press();
    return Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => const NotificationsScreen()),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final rows = ref.watch(notificationsControllerProvider);
    final unread = rows.value?.where((n) => !n.isRead).length ?? 0;

    // Warms the tree list while the user is still reading. Every deep link
    // below resolves against it, and a tap that landed before the first load
    // had finished fell back to the tree's own screen instead of opening the
    // recovery flow the notification was about.
    ref.watch(treesControllerProvider);

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          if (unread > 0)
            TextButton(
              onPressed: () {
                Haptics.tap();
                ref
                    .read(notificationsControllerProvider.notifier)
                    .markAllRead();
              },
              child: const Text('Mark all read'),
            ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: () =>
            ref.read(notificationsControllerProvider.notifier).refresh(),
        color: AppColors.green,
        child: switch (rows) {
          AsyncError(:final error) => ListView(
            // A scrollable child keeps pull-to-refresh working on the error
            // state, which is the one state a user most wants to retry from.
            physics: const AlwaysScrollableScrollPhysics(),
            children: [
              SizedBox(
                height: MediaQuery.sizeOf(context).height * 0.6,
                child: ErrorRetry(
                  message: friendlyMessage(error),
                  onRetry: () =>
                      ref.invalidate(notificationsControllerProvider),
                ),
              ),
            ],
          ),
          AsyncLoading() => const Padding(
            padding: EdgeInsets.only(top: 18),
            child: LoadingList(count: 4, height: 76),
          ),
          AsyncValue(:final value) => _List(rows: value ?? const []),
        },
      ),
    );
  }
}

class _List extends ConsumerWidget {
  const _List({required this.rows});

  final List<AppNotification> rows;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (rows.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          SizedBox(
            height: MediaQuery.sizeOf(context).height * 0.6,
            child: const EmptyState(
              emoji: '\u{1F514}',
              title: 'Nothing new',
              message:
                  'Check-in reminders and credit updates will show up here.',
            ),
          ),
        ],
      );
    }

    // Grouped by day so a burst of reminders from one morning reads as one
    // event rather than five identical-looking rows.
    final groups = <String, List<AppNotification>>{};
    for (final row in rows) {
      groups.putIfAbsent(_dayKey(row.createdAt), () => []).add(row);
    }

    return ListView(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        for (final entry in groups.entries) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 20, 20, 10),
            child: Text(
              entry.key,
              style: const TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w800,
                color: AppColors.inkSoft,
              ),
            ),
          ),
          ...entry.value.asMap().entries.map(
            (e) => Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: _NotificationRow(
                row: e.value,
              ).animate(delay: (35 * e.key).ms).fadeIn().gated,
            ),
          ),
        ],
      ],
    );
  }
}

String _dayKey(DateTime at) {
  final local = at.toLocal();
  final today = DateTime.now();
  final midnight = DateTime(today.year, today.month, today.day);
  final day = DateTime(local.year, local.month, local.day);
  final diff = midnight.difference(day).inDays;

  if (diff == 0) return 'Today';
  if (diff == 1) return 'Yesterday';
  if (diff < 7) return DateFormat('EEEE').format(local);
  return DateFormat('d MMMM yyyy').format(local);
}

class _NotificationRow extends ConsumerWidget {
  const _NotificationRow({required this.row});

  final AppNotification row;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final style = _typeStyle(row.type);
    final unread = !row.isRead;

    return DharaCard(
      onTap: () => _open(context, ref),
      color: unread ? AppColors.limeSoft.withValues(alpha: 0.5) : null,
      padding: const EdgeInsets.all(14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(
              color: style.color.withValues(alpha: 0.13),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Center(
              child: Icon(style.icon, size: 19, color: style.color),
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        row.title,
                        style: TextStyle(
                          fontSize: 13.5,
                          fontWeight: unread
                              ? FontWeight.w900
                              : FontWeight.w700,
                          color: AppColors.forest,
                        ),
                      ),
                    ),
                    if (unread)
                      Container(
                        width: 8,
                        height: 8,
                        margin: const EdgeInsets.only(left: 8, top: 4),
                        decoration: const BoxDecoration(
                          color: AppColors.green,
                          shape: BoxShape.circle,
                        ),
                      ),
                  ],
                ),
                if (row.body.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    row.body,
                    style: const TextStyle(
                      fontSize: 12,
                      height: 1.45,
                      fontWeight: FontWeight.w500,
                      color: AppColors.inkSoft,
                    ),
                  ),
                ],
                const SizedBox(height: 6),
                Text(
                  DateFormat('HH:mm').format(row.createdAt.toLocal()),
                  style: const TextStyle(
                    fontSize: 10.5,
                    fontWeight: FontWeight.w700,
                    color: AppColors.inkFaint,
                  ),
                ),
              ],
            ),
          ),
          if (row.deepLink != null)
            const Padding(
              padding: EdgeInsets.only(left: 4, top: 8),
              child: Icon(
                Icons.chevron_right_rounded,
                size: 19,
                color: AppColors.inkFaint,
              ),
            ),
        ],
      ),
    );
  }

  /// Marks the row read, then follows its link.
  ///
  /// Read first, and not awaited before navigating: the write is a receipt, and
  /// making the user watch a spinner before their tree opens would be the wrong
  /// trade. A link the app cannot parse simply leaves them on the list.
  Future<void> _open(BuildContext context, WidgetRef ref) async {
    final notifier = ref.read(notificationsControllerProvider.notifier);
    final link = row.deepLink;
    notifier.markRead(row.id);

    if (link == null) return;

    // A planting request is its own thing, with no sub-actions: one screen,
    // and what can be done there follows the request's status rather than the
    // link. Handled before the tree lookup, which would be meaningless here.
    if (link.target == DeepLinkTarget.planting) {
      await PlantingDetailScreen.push(context, link.id);
      return;
    }

    // The list is already loaded, so the tree is normally in hand. If it is
    // not — a notification about a tree that has since been removed — the
    // detail screen says so for itself rather than this doing nothing.
    final tree = ref.read(treeByIdProvider(link.id));
    if (!context.mounted) return;

    switch (link.action) {
      case DeepLinkAction.open:
        await TreeDetailScreen.push(context, link.id);
      case DeepLinkAction.verify:
        if (tree != null && tree.isVerifiable) {
          await VerifyTreeScreen.push(context, tree);
        } else {
          await TreeDetailScreen.push(context, link.id);
        }
      case DeepLinkAction.recover:
        // A reminder can outlive the gap it was about: a tree recovered since
        // the notification was written has nothing to recover, and opening an
        // empty recovery flow would be a dead end.
        if (tree != null && tree.isRecoverable) {
          await RecoverTreeScreen.push(context, tree);
        } else {
          await TreeDetailScreen.push(context, link.id);
        }
    }
  }
}

({Color color, IconData icon}) _typeStyle(NotificationType type) =>
    switch (type) {
      NotificationType.verifyDue => (
        color: AppColors.amber,
        icon: Icons.notifications_active_rounded,
      ),
      NotificationType.verifyResult => (
        color: AppColors.green,
        icon: Icons.eco_rounded,
      ),
      NotificationType.credits => (
        color: AppColors.green,
        icon: Icons.savings_rounded,
      ),
      NotificationType.badge => (
        color: AppColors.gold,
        icon: Icons.workspace_premium_rounded,
      ),
      NotificationType.redemption => (
        color: AppColors.info,
        icon: Icons.redeem_rounded,
      ),
      NotificationType.custody => (
        color: AppColors.info,
        icon: Icons.swap_horiz_rounded,
      ),
      NotificationType.system => (
        color: AppColors.inkFaint,
        icon: Icons.info_outline_rounded,
      ),
    };

/// The bell, with a count of what has not been read.
///
/// Drawn in the trees and profile headers, both of which sit on the dark
/// gradient, so it defaults to white.
class NotificationBell extends ConsumerWidget {
  const NotificationBell({super.key, this.color = Colors.white});

  final Color color;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final unread = ref.watch(unreadBadgeProvider);

    return Semantics(
      button: true,
      label: unread == 0 ? 'Notifications' : 'Notifications, $unread unread',
      child: ExcludeSemantics(
        child: IconButton(
          onPressed: () => NotificationsScreen.push(context),
          tooltip: 'Notifications',
          icon: Stack(
            clipBehavior: Clip.none,
            children: [
              Icon(Icons.notifications_rounded, color: color),
              if (unread > 0)
                Positioned(
                  right: -3,
                  top: -3,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 5,
                      vertical: 1,
                    ),
                    constraints: const BoxConstraints(minWidth: 16),
                    decoration: BoxDecoration(
                      color: AppColors.danger,
                      borderRadius: BorderRadius.circular(999),
                      border: Border.all(color: Colors.white, width: 1.4),
                    ),
                    child: Text(
                      unread > 9 ? '9+' : '$unread',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 9.5,
                        height: 1.3,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
