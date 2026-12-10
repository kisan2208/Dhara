import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/theme/app_colors.dart';
import '../../../core/utils/errors.dart';
import '../../../core/utils/formatters.dart';
import '../../../core/utils/haptics.dart';
import '../../../data/models/planting_request.dart';
import '../../../state/planting_controller.dart';
import '../../widgets/common.dart';
import 'add_tree_sheet.dart';
import 'planting_requests_screen.dart'
    show formatPlantingSlot, plantingStatusStyle;

/// One planting request: what was asked for, what the NGO answered, and the
/// member's two buttons.
///
/// Read out of the shared list by id rather than taking a copy, so an accept or
/// a cancel is reflected here the moment the server confirms it.
class PlantingDetailScreen extends ConsumerStatefulWidget {
  const PlantingDetailScreen({super.key, required this.requestId});

  final String requestId;

  static Future<void> push(BuildContext context, String requestId) {
    Haptics.tap();
    return Navigator.of(context).push<void>(
      MaterialPageRoute(
        builder: (_) => PlantingDetailScreen(requestId: requestId),
      ),
    );
  }

  @override
  ConsumerState<PlantingDetailScreen> createState() =>
      _PlantingDetailScreenState();
}

class _PlantingDetailScreenState extends ConsumerState<PlantingDetailScreen> {
  bool _busy = false;

  Future<bool> _confirm({
    required String title,
    required String body,
    required String yes,
    required String no,
  }) async {
    final answer = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: Text(no),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: Text(yes),
          ),
        ],
      ),
    );
    return answer ?? false;
  }

  /// Runs one of the three server calls and reports what happened.
  ///
  /// A refusal is followed by a reload, because the usual reason for one is
  /// that the NGO moved this request on while the screen was open: the answer
  /// `invalid_state` means the member is looking at a request that no longer
  /// exists in that state, and showing them the current truth is more use than
  /// the message alone.
  Future<void> _run(
    Future<PlantingRequest> Function() action,
    String done,
  ) async {
    setState(() => _busy = true);
    try {
      await action();
      if (!mounted) return;
      Haptics.success();
      showSnack(context, done);
    } catch (e) {
      if (!mounted) return;
      Haptics.error();
      showSnack(context, friendlyMessage(e), isError: true);
      await ref.read(plantingControllerProvider.notifier).refresh();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _accept() => _run(
    () => ref
        .read(plantingControllerProvider.notifier)
        .respond(widget.requestId, accept: true),
    'Confirmed. See you there.',
  );

  Future<void> _decline() async {
    final ok = await _confirm(
      title: 'Cannot make this time?',
      body: 'The NGO will be asked to propose another one. Your request stays '
          'open.',
      yes: 'Decline this time',
      no: 'Go back',
    );
    if (!ok) return;
    await _run(
      () => ref
          .read(plantingControllerProvider.notifier)
          .respond(widget.requestId, accept: false),
      'Thanks. The NGO will propose another time.',
    );
  }

  Future<void> _cancel() async {
    final ok = await _confirm(
      title: 'Cancel this request?',
      body: 'The NGO will stop looking for a place for you. You can ask again '
          'any time.',
      yes: 'Cancel request',
      no: 'Keep it',
    );
    if (!ok) return;
    await _run(
      () =>
          ref.read(plantingControllerProvider.notifier).cancel(widget.requestId),
      'Request cancelled.',
    );
  }

  /// Puts the site's coordinates on the clipboard, the way the GPS stamp card
  /// does its own.
  ///
  /// Decimal and comma separated, because that is the one form every maps app
  /// accepts. Offered instead of opening a map directly: the app has no URL
  /// launcher, and the address above is what the NGO actually sent — the pin is
  /// a bonus when there is one.
  Future<void> _copySite(PlantingRequest request) async {
    Haptics.tap();
    await Clipboard.setData(
      ClipboardData(
        text: '${request.siteLat!.toStringAsFixed(6)}, '
            '${request.siteLng!.toStringAsFixed(6)}',
      ),
    );
    if (mounted) showSnack(context, 'Site coordinates copied');
  }

  @override
  Widget build(BuildContext context) {
    final request = ref.watch(plantingRequestProvider(widget.requestId));
    final loading = ref.watch(plantingControllerProvider).isLoading;

    return Scaffold(
      backgroundColor: AppColors.canvas,
      appBar: AppBar(title: const Text('Planting request')),
      body: SafeArea(
        child: switch (request) {
          null when loading => const Center(child: CircularProgressIndicator()),
          null => const EmptyState(
            emoji: '\u{1F50D}',
            title: 'Request not found',
            message: 'It is no longer in your list. Go back and pull down to '
                'refresh.',
          ),
          final found => _body(found),
        },
      ),
    );
  }

  Widget _body(PlantingRequest request) {
    final style = plantingStatusStyle(request.status);

    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 32),
      children: [
        Row(
          children: [
            StatusPill(
              label: request.status.label,
              color: style.color,
              icon: style.icon,
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Text(
                'Sent ${Fmt.fullDate(request.createdAt)}',
                style: const TextStyle(
                  fontSize: 12,
                  fontWeight: FontWeight.w600,
                  color: AppColors.inkFaint,
                ),
              ),
            ),
          ],
        ),
        const SizedBox(height: 16),

        if (request.hasReply) ...[
          _Section(
            title: 'Your planting plan',
            children: [
              _Fact(
                icon: Icons.park_rounded,
                label: 'Planting site',
                value: request.siteAddress,
              ),
              _Fact(
                icon: Icons.event_rounded,
                label: 'When',
                value: formatPlantingSlot(request.meetingAt!),
              ),
              _Fact(
                icon: Icons.flag_rounded,
                label: 'Meet at',
                value: request.meetingPoint.trim().isEmpty
                    ? 'The NGO did not say \u2014 ask them when they call'
                    : request.meetingPoint,
              ),
              if (request.replyNotes.trim().isNotEmpty)
                _Fact(
                  icon: Icons.notes_rounded,
                  label: 'From the NGO',
                  value: request.replyNotes,
                ),
              if (request.hasSitePin)
                Align(
                  alignment: Alignment.centerLeft,
                  child: OutlinedButton.icon(
                    onPressed: () => _copySite(request),
                    icon: const Icon(Icons.copy_rounded, size: 16),
                    label: const Text('Copy site coordinates'),
                  ),
                ),
            ],
          ),
          const SizedBox(height: 14),
        ],

        ..._actions(request),

        _Section(
          title: 'What you asked for',
          children: [
            _Fact(
              icon: Icons.place_rounded,
              label: 'Your place',
              value: request.addressLabel.trim().isNotEmpty
                  ? request.addressLabel
                  : request.hasPin
                  ? 'A map pin you shared'
                  : '\u2014',
            ),
            _Fact(
              icon: Icons.date_range_rounded,
              label: 'Your dates',
              value: _preferred(request),
            ),
            if (request.note.trim().isNotEmpty)
              _Fact(
                icon: Icons.notes_rounded,
                label: 'Your note',
                value: request.note,
              ),
            // The member's own answer, with the date they gave it. Shown
            // whatever the status, because after the NGO proposes a new time
            // the status says `scheduled` again and this is the only record
            // that the last slot was turned down.
            if (request.respondedAt case final at?)
              _Fact(
                icon: Icons.history_rounded,
                label: 'Your last answer',
                value:
                    '${request.userResponse == 'accepted' ? 'Confirmed' : 'Declined'} '
                    '\u00B7 ${Fmt.fullDate(at)}',
              ),
          ],
        ),

        if (request.canCancel) ...[
          const SizedBox(height: 10),
          Center(
            child: TextButton(
              onPressed: _busy ? null : _cancel,
              style: TextButton.styleFrom(foregroundColor: AppColors.danger),
              child: const Text('Cancel this request'),
            ),
          ),
        ],
      ],
    );
  }

  /// What the member can do, which is decided entirely by the status.
  ///
  /// Accept and decline appear only on `scheduled`, which is the one state the
  /// server will take an answer from. Everything else says what is happening
  /// instead of offering a button that would come back `invalid_state`.
  List<Widget> _actions(PlantingRequest request) => switch (request.status) {
    PlantingStatus.scheduled => [
      FilledButton.icon(
        onPressed: _busy ? null : _accept,
        icon: const Icon(Icons.check_rounded, size: 18),
        label: const Text('I will be there'),
        style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
      ),
      const SizedBox(height: 10),
      OutlinedButton(
        onPressed: _busy ? null : _decline,
        style: OutlinedButton.styleFrom(
          minimumSize: const Size.fromHeight(48),
        ),
        child: const Text('I cannot make this time'),
      ),
      const SizedBox(height: 18),
    ],
    PlantingStatus.open => [
      const _Note(
        'The NGO has your request. A place and a time will show up here, and '
        'you will get a notification when they reply.',
      ),
      const SizedBox(height: 14),
    ],
    PlantingStatus.declined => [
      const _Note(
        'You said that time does not work. The NGO has been asked to propose '
        'another one.',
      ),
      const SizedBox(height: 14),
    ],
    PlantingStatus.confirmed => [
      const _Note(
        'You are confirmed and the NGO is expecting you. If something changes, '
        'tell them when they call \u2014 this one cannot be called off from '
        'the app.',
      ),
      const SizedBox(height: 14),
    ],
    PlantingStatus.completed => [
      const _Note(
        'Planted. Add the tree here and photograph it, then check in on it '
        'every month \u2014 that is what earns.',
      ),
      const SizedBox(height: 10),
      FilledButton.icon(
        onPressed: () => showAddTreeSheet(context),
        icon: const Icon(Icons.eco_rounded, size: 18),
        label: const Text('Add your tree'),
        style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
      ),
      const SizedBox(height: 18),
    ],
    PlantingStatus.cancelled => const [],
  };

  String _preferred(PlantingRequest request) {
    final from = request.preferredFrom;
    final to = request.preferredTo;
    if (from != null && to != null) {
      return '${Fmt.fullDate(from)} to ${Fmt.fullDate(to)}';
    }
    if (from != null) return 'From ${Fmt.fullDate(from)}';
    if (to != null) return 'By ${Fmt.fullDate(to)}';
    return 'No preference';
  }
}

class _Section extends StatelessWidget {
  const _Section({required this.title, required this.children});

  final String title;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: const TextStyle(
              fontSize: 14,
              fontWeight: FontWeight.w800,
              color: AppColors.forest,
            ),
          ),
          const SizedBox(height: 12),
          ...children,
        ],
      ),
    );
  }
}

class _Fact extends StatelessWidget {
  const _Fact({required this.icon, required this.label, required this.value});

  final IconData icon;
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 18, color: AppColors.green),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  label,
                  style: const TextStyle(
                    fontSize: 11.5,
                    fontWeight: FontWeight.w700,
                    color: AppColors.inkFaint,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  value,
                  style: const TextStyle(
                    fontSize: 14,
                    height: 1.35,
                    fontWeight: FontWeight.w700,
                    color: AppColors.forest,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// What is happening, when there is nothing for the member to press.
class _Note extends StatelessWidget {
  const _Note(this.text);

  final String text;

  @override
  Widget build(BuildContext context) {
    return DharaCard(
      color: AppColors.limeSoft,
      padding: const EdgeInsets.all(14),
      child: Text(
        text,
        style: const TextStyle(
          fontSize: 12.5,
          height: 1.45,
          fontWeight: FontWeight.w600,
          color: AppColors.forest,
        ),
      ),
    );
  }
}
