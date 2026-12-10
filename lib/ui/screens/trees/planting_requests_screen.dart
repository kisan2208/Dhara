import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/formatters.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/planting_request.dart';
import '../../../state/planting_controller.dart';
import '../../widgets/common.dart';
import '../../widgets/motion.dart';
import 'planting_detail_screen.dart';
import 'planting_request_screen.dart';

/// Colour and icon per request status, shared by the list and detail screens —
/// the same arrangement as `treeStatusStyle` in trees_screen.dart.
///
/// Amber on both [PlantingStatus.scheduled] and [PlantingStatus.declined]
/// because both are waiting on somebody: the member in the first case, the NGO
/// in the second.
({Color color, IconData icon}) plantingStatusStyle(PlantingStatus status) =>
    switch (status) {
      PlantingStatus.open => (
        color: AppColors.info,
        icon: Icons.hourglass_bottom_rounded,
      ),
      PlantingStatus.scheduled => (
        color: AppColors.amber,
        icon: Icons.event_available_rounded,
      ),
      PlantingStatus.confirmed => (
        color: AppColors.green,
        icon: Icons.check_circle_rounded,
      ),
      PlantingStatus.declined => (
        color: AppColors.amber,
        icon: Icons.schedule_rounded,
      ),
      PlantingStatus.completed => (
        color: AppColors.green,
        icon: Icons.eco_rounded,
      ),
      PlantingStatus.cancelled => (
        color: AppColors.inkFaint,
        icon: Icons.close_rounded,
      ),
    };

/// "Sat, 5 Dec 2026 · 9:30 am", in local time.
///
/// Its own formatter rather than one of [Fmt]'s because this is the only place
/// in the app that shows a date *and* a time somebody has to turn up at, and
/// the weekday is the part people actually plan around.
String formatPlantingSlot(DateTime when) =>
    DateFormat('EEE, d MMM yyyy \u00B7 h:mm a').format(when.toLocal());

/// Every request the member has made, and a way to make another.
class PlantingRequestsScreen extends ConsumerWidget {
  const PlantingRequestsScreen({super.key});

  static Future<void> push(BuildContext context) {
    Haptics.press();
    return Navigator.of(context).push<void>(
      MaterialPageRoute(builder: (_) => const PlantingRequestsScreen()),
    );
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final requests = ref.watch(plantingControllerProvider);

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(title: const Text('Planting places')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: () => PlantingRequestScreen.push(context),
        backgroundColor: AppColors.green,
        foregroundColor: Colors.white,
        icon: const Icon(Icons.add_rounded),
        label: const Text(
          'Request a place',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
      ),
      body: RefreshIndicator(
        onRefresh: () =>
            ref.read(plantingControllerProvider.notifier).refresh(),
        color: AppColors.green,
        child: switch (requests) {
          // Only when there is nothing to show instead: a failed reload keeps
          // the list it already had, so replacing it with a full-page error
          // would throw away a meeting point somebody may be reading.
          AsyncError(:final error) when !requests.hasValue => ListView(
            // A scrollable child keeps pull-to-refresh working on the error
            // state, which is the state a member most wants to retry from.
            physics: const AlwaysScrollableScrollPhysics(),
            children: [
              SizedBox(
                height: MediaQuery.sizeOf(context).height * 0.6,
                child: ErrorRetry(
                  message: friendlyMessage(error),
                  onRetry: () => ref.invalidate(plantingControllerProvider),
                ),
              ),
            ],
          ),
          AsyncValue(:final value?) => _List(requests: value),
          _ => const Padding(
            padding: EdgeInsets.only(top: 18),
            child: LoadingList(count: 3, height: 112),
          ),
        },
      ),
    );
  }
}

class _List extends StatelessWidget {
  const _List({required this.requests});

  final List<PlantingRequest> requests;

  @override
  Widget build(BuildContext context) {
    if (requests.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          SizedBox(
            height: MediaQuery.sizeOf(context).height * 0.7,
            child: EmptyState(
              emoji: '\u{1F331}',
              title: 'No requests yet',
              message:
                  'Nowhere to plant? Ask our partner NGO. They reply with a '
                  'site, a time and where to meet. Planting is what earns, '
                  'month by month, once the tree is in the ground.',
              actionLabel: 'Request a place',
              onAction: () => PlantingRequestScreen.push(context),
            ),
          ),
        ],
      );
    }

    return ListView.separated(
      // Clears the floating button, which otherwise sits on top of the last
      // card's status pill.
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 96),
      itemCount: requests.length,
      separatorBuilder: (_, _) => const SizedBox(height: 12),
      itemBuilder: (context, i) => PlantingRequestCard(request: requests[i])
          .animate(delay: (50 * i).ms)
          .fadeIn()
          .slideY(begin: 0.1, end: 0)
          .gated,
    );
  }
}

/// One request, with enough on it to answer "has anybody replied, and do they
/// need something from me?" without opening it.
class PlantingRequestCard extends StatelessWidget {
  const PlantingRequestCard({super.key, required this.request});

  final PlantingRequest request;

  @override
  Widget build(BuildContext context) {
    final style = plantingStatusStyle(request.status);
    final place = request.addressLabel.trim().isNotEmpty
        ? request.addressLabel.trim()
        : 'A map pin you shared';

    return DharaCard(
      onTap: () => PlantingDetailScreen.push(context, request.id),
      padding: const EdgeInsets.all(15),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Expanded(
                child: Text(
                  place,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                    color: AppColors.forest,
                  ),
                ),
              ),
              const SizedBox(width: 8),
              StatusPill(
                label: request.status.label,
                color: style.color,
                icon: style.icon,
                compact: true,
              ),
            ],
          ),
          const SizedBox(height: 8),
          // The slot once there is one: a date and a place to stand is the
          // whole answer this request was asking for.
          Text(
            request.hasReply
                ? '${formatPlantingSlot(request.meetingAt!)}\n'
                      '${request.siteAddress}'
                : 'Sent ${Fmt.fullDate(request.createdAt)}',
            style: const TextStyle(
              fontSize: 12.5,
              height: 1.4,
              fontWeight: FontWeight.w600,
              color: AppColors.inkSoft,
            ),
          ),
          if (request.needsAnswer) ...[
            const SizedBox(height: 10),
            const Row(
              children: [
                Icon(
                  Icons.priority_high_rounded,
                  size: 14,
                  color: AppColors.amber,
                ),
                SizedBox(width: 6),
                Expanded(
                  child: Text(
                    'Tap to confirm or decline',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w800,
                      color: AppColors.amber,
                    ),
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
