import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/tree.dart';
import '../../../state/auth_controller.dart';
import '../../../state/planting_controller.dart';
import '../../../state/trees_controller.dart';
import '../../widgets/common.dart';
import '../../widgets/motion.dart';
import '../../widgets/tree_tracking_widgets.dart';
import '../home/dashboard_shell.dart';
import '../notifications/notifications_screen.dart';
import 'add_tree_sheet.dart';
import 'planting_requests_screen.dart';
import 'recover_tree_screen.dart';
import 'tree_detail_screen.dart';
import 'verify_tree_screen.dart';

/// Colour and icon per tree status, shared by the list and detail screens.
({Color color, IconData icon}) treeStatusStyle(TreeStatus status) =>
    switch (status) {
      TreeStatus.alive => (color: AppColors.green, icon: Icons.eco_rounded),
      TreeStatus.atRisk => (
          color: AppColors.amber,
          icon: Icons.notifications_active_rounded,
        ),
      TreeStatus.missed => (
          color: AppColors.danger,
          icon: Icons.error_outline_rounded,
        ),
      TreeStatus.pendingReview => (
          color: AppColors.info,
          icon: Icons.hourglass_bottom_rounded,
        ),
      TreeStatus.dead => (
          color: AppColors.inkFaint,
          icon: Icons.close_rounded,
        ),
      TreeStatus.rejected => (
          color: AppColors.danger,
          icon: Icons.block_rounded,
        ),
    };

/// How the list is narrowed.
///
/// `needsAction` is first among the real filters because it is the only one
/// that answers "what do I have to do today" — the question the list exists
/// for. Overdue trees are a subset of it, kept separately because a user who
/// has let several slip wants to see exactly those.
enum TreeFilter {
  all('All'),
  needsAction('Needs action'),
  alive('Alive'),
  overdue('Overdue'),
  closed('Closed');

  const TreeFilter(this.label);
  final String label;

  bool matches(Tree tree) => switch (this) {
        TreeFilter.all => true,
        TreeFilter.needsAction => tree.needsAction,
        // Living and not behind: a tree that owes a check-in belongs under
        // "needs action", and listing it here too made the two chips show the
        // same cards.
        TreeFilter.alive => tree.status.countsAsLiving && !tree.isOverdue,
        TreeFilter.overdue => tree.isOverdue && !tree.isClosed,
        TreeFilter.closed => tree.isClosed,
      };
}

class TreesScreen extends ConsumerStatefulWidget {
  const TreesScreen({super.key});

  @override
  ConsumerState<TreesScreen> createState() => _TreesScreenState();
}

class _TreesScreenState extends ConsumerState<TreesScreen> {
  /// View state, so it lives here rather than in a provider. The dashboard
  /// keeps this tab alive in an IndexedStack, so a chosen filter survives a
  /// trip to another tab, which is what a user expects of a filter.
  TreeFilter _filter = TreeFilter.all;

  @override
  Widget build(BuildContext context) {
    final trees = ref.watch(treesControllerProvider);
    final profile = ref.watch(currentProfileProvider);

    // Gates the "plant another" button below. Reads null while the first load is
    // in flight or if it failed, which is right — there is nothing to add *to*
    // yet. On a refresh it still holds the previous list, so the button does not
    // blink out mid pull-to-refresh.
    final all = trees.value ?? const <Tree>[];
    final hasTrees = all.isNotEmpty;

    return LightStatusBar(
      child: Scaffold(
        backgroundColor: AppColors.canvas,
        // Only once there is a tree to add to. The empty state below already
        // offers "Plant a tree" as its own centred button, and two identical
        // buttons on one screen leaves the user picking between them for no
        // reason.
        //
        // The padding lifts it clear of the shell's floating nav bar. This
        // Scaffold has no bottomNavigationBar of its own, so it measures from
        // the screen edge and would otherwise park the button underneath the
        // bar, completely covered and untappable.
        floatingActionButton: !hasTrees
            ? null
            : Padding(
                padding: EdgeInsets.only(bottom: dashboardBottomInset(context)),
                child: FloatingActionButton.extended(
                  onPressed: () {
                    Haptics.press();
                    showAddTreeSheet(context);
                  },
                  backgroundColor: AppColors.green,
                  foregroundColor: Colors.white,
                  icon: const Icon(Icons.add_rounded),
                  label: const Text(
                    // Not "plant another": one of the two things behind this
                    // button is registering a tree somebody else planted years
                    // ago, and the label has to leave room for that.
                    'Add a tree',
                    style: TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
              ).animate(delay: 250.ms).scale(curve: Curves.easeOutBack).fadeIn().gated,
        body: RefreshIndicator(
          onRefresh: () =>
              ref.read(treesControllerProvider.notifier).refresh(),
          color: AppColors.green,
          child: CustomScrollView(
            slivers: [
              SliverToBoxAdapter(
                child: GradientHeader(
                  padding: const EdgeInsets.fromLTRB(20, 12, 20, 22),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          const Expanded(
                            child: Text(
                              'My trees',
                              style: TextStyle(
                                color: Colors.white,
                                fontSize: 24,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          // The reminders the server has been writing for
                          // months and nothing ever showed. Here rather than in
                          // a sixth tab: every notification so far is about a
                          // tree.
                          const NotificationBell(),
                        ],
                      ),
                      const SizedBox(height: 4),
                      Text(
                        'Check in every month to keep earning.',
                        style: TextStyle(
                          color: Colors.white.withValues(alpha: 0.75),
                          fontSize: 13,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      if (profile != null) ...[
                        const SizedBox(height: 18),
                        Row(
                          children: [
                            _HeaderStat(
                              label: 'Planted',
                              value: profile.treesPlanted,
                            ),
                            _HeaderStat(
                              label: 'Alive',
                              value: profile.treesAlive,
                            ),
                            _HeaderStat(
                              label: 'Vesting',
                              value: profile.creditsPending,
                            ),
                          ],
                        ),
                      ],
                    ],
                  ),
                ).animate().fadeIn(duration: 320.ms).gated,
              ),

              const SliverToBoxAdapter(child: _PlantingEntry()),

              if (hasTrees)
                SliverToBoxAdapter(
                  child: _FilterBar(
                    trees: all,
                    selected: _filter,
                    onSelect: (next) => setState(() => _filter = next),
                  ),
                ),

              ...switch (trees) {
                AsyncError(:final error) => [
                    SliverFillRemaining(
                      hasScrollBody: false,
                      child: ErrorRetry(
                        message: friendlyMessage(error),
                        onRetry: () => ref.invalidate(treesControllerProvider),
                      ),
                    ),
                  ],
                AsyncLoading() => const [
                    SliverToBoxAdapter(
                      child: Padding(
                        padding: EdgeInsets.only(top: 20),
                        child: LoadingList(count: 3, height: 104),
                      ),
                    ),
                  ],
                AsyncValue(:final value) =>
                  _list(context, value ?? const [], _filter),
              },

              // Clears the nav bar, plus the button floating above it when there
              // is one. Without the extra the last card scrolls to a stop under
              // the FAB, and on a tree that is due for a check-in that is
              // exactly where its "Check in now" button sits.
              SliverToBoxAdapter(
                child: SizedBox(
                  height: dashboardBottomInset(context) + (hasTrees ? 76 : 24),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  List<Widget> _list(BuildContext context, List<Tree> trees, TreeFilter filter) {
    if (trees.isEmpty) {
      return [
        SliverFillRemaining(
          hasScrollBody: false,
          child: EmptyState(
            emoji: '\u{1F331}',
            title: 'No trees yet',
            message:
                'Plant one and photograph it, or register a tree already '
                'growing near you. Credits build up each month you check in '
                'on it.',
            actionLabel: 'Add a tree',
            onAction: () => showAddTreeSheet(context),
          ),
        ),
      ];
    }

    // Anything needing action first; the rest keep newest-first order. Recovery
    // outranks an open window: a tree that has already missed a month is the
    // one at risk of missing another.
    final sorted = [...trees.where(filter.matches)]..sort((a, b) {
      final rank = _urgency(a).compareTo(_urgency(b));
      if (rank != 0) return rank;
      return b.plantedAt.compareTo(a.plantedAt);
    });

    if (sorted.isEmpty) {
      return [
        SliverToBoxAdapter(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(20, 10, 20, 0),
            child: DharaCard(
              child: Text(
                switch (filter) {
                  TreeFilter.needsAction =>
                    'Nothing needs doing right now. Every tree is up to date.',
                  TreeFilter.overdue =>
                    'No tree has missed a check-in. Keep it that way.',
                  TreeFilter.closed => 'No tree has been closed.',
                  TreeFilter.alive => 'No tree is up to date right now.',
                  TreeFilter.all => 'Nothing to show.',
                },
                style: const TextStyle(
                  fontSize: 12.5,
                  height: 1.45,
                  fontWeight: FontWeight.w600,
                  color: AppColors.inkSoft,
                ),
              ),
            ),
          ),
        ),
      ];
    }

    return [
      SliverPadding(
        padding: const EdgeInsets.fromLTRB(20, 6, 20, 0),
        sliver: SliverList.separated(
          itemCount: sorted.length,
          separatorBuilder: (_, _) => const SizedBox(height: 12),
          itemBuilder: (context, i) => _TreeCard(tree: sorted[i])
              .animate(delay: (55 * i).ms)
              .fadeIn()
              .slideY(begin: 0.12, end: 0).gated,
        ),
      ),
    ];
  }
}

/// Lower sorts first: recoverable, then due, then everything else.
int _urgency(Tree tree) {
  if (tree.isRecoverable) return 0;
  if (tree.isVerifiable) return 1;
  if (tree.isClosed) return 3;
  return 2;
}

/// The way in to "ask the NGO for a place to plant", above the tree list.
///
/// Shown whether or not the member has any trees: somebody with nowhere to
/// plant is exactly who this is for, and the empty state's "Add a tree" button
/// has nothing to offer them.
///
/// It is also the only place a reply gets noticed. A proposed slot needs an
/// answer and the request itself lives two taps away, so when one is waiting
/// this card says so and changes colour. Nothing here earns credits; the tree
/// does, once it is in the ground.
class _PlantingEntry extends ConsumerWidget {
  const _PlantingEntry();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final waiting = ref.watch(plantingNeedingAnswerProvider);
    final hasReply = waiting > 0;

    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 0),
      child: DharaCard(
        onTap: () => PlantingRequestsScreen.push(context),
        color: hasReply ? AppColors.limeSoft : AppColors.surface,
        padding: const EdgeInsets.all(14),
        child: Row(
          children: [
            Icon(
              hasReply ? Icons.event_available_rounded : Icons.park_rounded,
              size: 22,
              color: hasReply ? AppColors.amber : AppColors.green,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    hasReply
                        ? waiting == 1
                              ? 'A planting place is ready for you'
                              : '$waiting planting places are ready for you'
                        : 'Need a place to plant?',
                    style: const TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w800,
                      color: AppColors.forest,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    hasReply
                        ? 'Tap to confirm the time, or ask for another.'
                        : 'Our partner NGO will suggest a spot and a time to '
                              'meet.',
                    style: const TextStyle(
                      fontSize: 12,
                      height: 1.35,
                      fontWeight: FontWeight.w600,
                      color: AppColors.inkSoft,
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(width: 6),
            const Icon(Icons.chevron_right_rounded, color: AppColors.inkFaint),
          ],
        ),
      ),
    );
  }
}

class _FilterBar extends StatelessWidget {
  const _FilterBar({
    required this.trees,
    required this.selected,
    required this.onSelect,
  });

  final List<Tree> trees;
  final TreeFilter selected;
  final ValueChanged<TreeFilter> onSelect;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(0, 16, 0, 2),
      child: SingleChildScrollView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.symmetric(horizontal: 20),
        child: Row(
          children: TreeFilter.values.map((filter) {
            final count = trees.where(filter.matches).length;
            final active = filter == selected;
            // An empty filter is still offered, greyed, rather than hidden:
            // chips that appear and vanish as trees change state make the row
            // impossible to learn.
            final tint = filter == TreeFilter.overdue && count > 0
                ? AppColors.danger
                : AppColors.green;

            return Padding(
              padding: const EdgeInsets.only(right: 8),
              child: ChoiceChip(
                selected: active,
                onSelected: (_) {
                  Haptics.select();
                  onSelect(filter);
                },
                label: Text('${filter.label} $count'),
                labelStyle: TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w700,
                  color: active
                      ? Colors.white
                      : count == 0
                          ? AppColors.inkFaint
                          : AppColors.inkSoft,
                ),
                selectedColor: tint,
                backgroundColor: AppColors.surface,
                showCheckmark: false,
                side: BorderSide(color: active ? tint : AppColors.outline),
              ),
            );
          }).toList(),
        ),
      ),
    );
  }
}

class _HeaderStat extends StatelessWidget {
  const _HeaderStat({required this.label, required this.value});

  final String label;
  final int value;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AnimatedCounter(
            value: value,
            style: const TextStyle(
              color: Colors.white,
              fontSize: 22,
              fontWeight: FontWeight.w900,
              height: 1.1,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            label,
            style: TextStyle(
              color: Colors.white.withValues(alpha: 0.7),
              fontSize: 11.5,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ),
    );
  }
}

/// One tree, with everything needed to answer "how is it, and what do I owe
/// it?" without opening the detail screen.
class _TreeCard extends StatelessWidget {
  const _TreeCard({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    final style = treeStatusStyle(tree.status);
    final format = DateFormat('d MMM yyyy');

    // The newest approved photo if there is one: on a tree a year old the
    // planting photo is no longer what it looks like. Falls back to the
    // planting photo, then to the emoji.
    final thumb = (tree.lastApprovedPhotoFileId?.isNotEmpty ?? false)
        ? tree.lastApprovedPhotoFileId
        : tree.plantPhotoFileId;

    return DharaCard(
      onTap: () => TreeDetailScreen.push(context, tree.id),
      padding: const EdgeInsets.all(15),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              TreePhoto(fileId: thumb, size: 58, radius: 16),
              const SizedBox(width: 13),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      tree.displayName,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 15,
                        fontWeight: FontWeight.w800,
                        color: AppColors.forest,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      '${tree.speciesName} \u00B7 planted '
                      '${format.format(tree.plantedAt)}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 11.5,
                        fontWeight: FontWeight.w600,
                        color: AppColors.inkSoft,
                      ),
                    ),
                    const SizedBox(height: 7),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        StatusPill(
                          label: tree.status.label,
                          color: style.color,
                          icon: style.icon,
                          compact: true,
                        ),
                        TreeHealthPill(health: tree.health, compact: true),
                        if (tree.missedPeriods > 0)
                          StatusPill(
                            label: tree.missedPeriods == 1
                                ? '1 month missed'
                                : '${tree.missedPeriods} months missed',
                            color: AppColors.amber,
                            icon: Icons.event_busy_rounded,
                            compact: true,
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),

          const Divider(height: 20, color: AppColors.outline),

          _Facts(tree: tree),

          const SizedBox(height: 12),
          _Progress(tree: tree),

          // One action, chosen by what the tree actually needs. An open window
          // wins over a gap because checking in now is also what closes the
          // gap, and two buttons would make the user choose between them.
          if (tree.isVerifiable)
            _CardAction(
              label: tree.untilWindowCloses == null
                  ? 'Check in now'
                  : 'Check in \u00B7 ${_closesIn(tree.untilWindowCloses!)} left',
              icon: Icons.camera_alt_rounded,
              color: style.color,
              onTap: () => VerifyTreeScreen.push(context, tree),
            )
          else if (tree.isRecoverable)
            _CardAction(
              label: 'Recover tree',
              icon: Icons.restart_alt_rounded,
              color: AppColors.danger,
              note: tree.consecutiveMisses == 1
                  ? 'One check-in missed. Recover it and the months ahead '
                      'count again.'
                  : '${tree.consecutiveMisses} check-ins missed. Your tree is '
                      'still yours \u2014 recover it to start earning again.',
              onTap: () => RecoverTreeScreen.push(context, tree),
            )
          else if (tree.isClosed)
            _ClosedNote(tree: tree)
          else if (tree.untilVerifyOpens case final wait?) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                const Icon(
                  Icons.schedule_rounded,
                  size: 14,
                  color: AppColors.inkFaint,
                ),
                const SizedBox(width: 6),
                Text(
                  'Nothing to do \u00B7 next check-in ${_opensIn(wait)}',
                  style: const TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w600,
                    color: AppColors.inkFaint,
                  ),
                ),
              ],
            ),
          ],
        ],
      ),
    );
  }
}

/// The dates and measurements, two to a row.
class _Facts extends StatelessWidget {
  const _Facts({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    final format = DateFormat('d MMM yyyy');

    return Column(
      children: [
        Row(
          children: [
            // Deliberately the approved date, not lastVerifiedAt: an attempt
            // that was held or rejected proves nothing about the tree, and
            // showing it here read as a successful check-in.
            _Fact(
              label: 'Last approved',
              value: tree.lastApprovedAt == null
                  ? 'None yet'
                  : format.format(tree.lastApprovedAt!),
            ),
            _Fact(
              label: 'Next check-in',
              value: tree.isVerifiable
                  ? 'Open now'
                  : tree.nextVerifyAfter == null
                      ? '\u2014'
                      : format.format(tree.nextVerifyAfter!),
            ),
          ],
        ),
        const SizedBox(height: 10),
        Row(
          children: [
            _Fact(
              label: 'Height',
              value: tree.heightCm > 0 ? '${tree.heightCm} cm' : 'Not measured',
            ),
            _Fact(
              label: 'Recoveries',
              value: tree.recoveryCount == 0 ? 'None' : '${tree.recoveryCount}',
            ),
          ],
        ),
      ],
    );
  }
}

class _Fact extends StatelessWidget {
  const _Fact({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Expanded(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: const TextStyle(
              fontSize: 10.5,
              fontWeight: FontWeight.w700,
              color: AppColors.inkFaint,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(
              fontSize: 12.5,
              fontWeight: FontWeight.w800,
              color: AppColors.forest,
            ),
          ),
        ],
      ),
    );
  }
}

class _Progress extends StatelessWidget {
  const _Progress({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                '${tree.verificationCount} of ${tree.vestingMonths} '
                'check-ins done',
                style: const TextStyle(
                  fontSize: 11.5,
                  fontWeight: FontWeight.w700,
                  color: AppColors.inkSoft,
                ),
              ),
            ),
            Text(
              '${(tree.vestingProgress * 100).round()}%',
              style: const TextStyle(
                fontSize: 11.5,
                fontWeight: FontWeight.w800,
                color: AppColors.green,
              ),
            ),
          ],
        ),
        const SizedBox(height: 6),
        ClipRRect(
          borderRadius: BorderRadius.circular(999),
          child: LinearProgressIndicator(
            value: tree.vestingProgress,
            minHeight: 6,
            backgroundColor: AppColors.surfaceMuted,
            valueColor: const AlwaysStoppedAnimation(AppColors.green),
          ),
        ),
      ],
    );
  }
}

/// The card's single call to action, with the reason for it above the button
/// so the button never has to carry the whole explanation.
class _CardAction extends StatelessWidget {
  const _CardAction({
    required this.label,
    required this.icon,
    required this.color,
    required this.onTap,
    this.note,
  });

  final String label;
  final IconData icon;
  final Color color;
  final VoidCallback onTap;
  final String? note;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (note case final text?) ...[
          const SizedBox(height: 12),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(11),
            decoration: BoxDecoration(
              color: color.withValues(alpha: 0.09),
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.priority_high_rounded, size: 15, color: color),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    text,
                    style: const TextStyle(
                      fontSize: 11.5,
                      height: 1.45,
                      fontWeight: FontWeight.w700,
                      color: AppColors.ink,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ],
        const SizedBox(height: 12),
        SizedBox(
          width: double.infinity,
          child: FilledButton.icon(
            onPressed: () {
              Haptics.press();
              onTap();
            },
            icon: Icon(icon, size: 17),
            label: Text(label),
            style: FilledButton.styleFrom(
              backgroundColor: color,
              minimumSize: const Size.fromHeight(44),
            ),
          ),
        ),
      ],
    );
  }
}

/// A tree that has been closed by a decision. Says who decided and why, because
/// this is the one state the owner cannot act their way out of.
class _ClosedNote extends StatelessWidget {
  const _ClosedNote({required this.tree});

  final Tree tree;

  @override
  Widget build(BuildContext context) {
    final reason = tree.closedReason.isNotEmpty
        ? tree.closedReason
        : tree.rejectReason ?? '';

    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Icon(Icons.lock_outline_rounded, size: 14, color: AppColors.inkFaint),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              reason.isEmpty
                  ? 'Closed after a review. It no longer earns credits.'
                  : 'Closed after a review: $reason',
              style: const TextStyle(
                fontSize: 11.5,
                height: 1.4,
                fontWeight: FontWeight.w600,
                color: AppColors.inkFaint,
              ),
            ),
          ),
        ],
      ),
    );
  }
}

String _closesIn(Duration d) {
  if (d.inDays >= 1) return '${d.inDays}d';
  if (d.inHours >= 1) return '${d.inHours}h';
  return '${d.inMinutes}m';
}

String _opensIn(Duration d) {
  if (d.inDays >= 2) return 'in ${d.inDays} days';
  if (d.inDays == 1) return 'tomorrow';
  if (d.inHours >= 1) return 'in ${d.inHours} hours';
  return 'shortly';
}
