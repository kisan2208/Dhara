import 'package:equatable/equatable.dart';

/// What a notification is about. Drives the icon and tint only — the row is
/// readable without it.
///
/// The server validates `type` against its own copy of this list, so an
/// unrecognised value here means the server grew a type the app does not know
/// yet. That lands on [system] rather than being dropped: a notification the
/// user cannot see is worse than one with a generic icon.
enum NotificationType {
  verifyDue('verify_due', 'Check-in due'),
  verifyResult('verify_result', 'Check-in result'),
  credits('credits', 'Credits'),
  badge('badge', 'Badge'),
  redemption('redemption', 'Reward'),
  custody('custody', 'Handover'),
  system('system', 'Update');

  const NotificationType(this.wire, this.label);
  final String wire;
  final String label;

  static NotificationType parse(Object? v) => NotificationType.values
      .firstWhere((t) => t.wire == v, orElse: () => NotificationType.system);
}

/// Where tapping a notification should take the user.
///
/// Only the shapes the server actually writes are understood. Anything else
/// yields null from [DeepLink.parse] so the notification still opens the
/// centre's own row rather than throwing inside a list builder.
enum DeepLinkAction { open, verify, recover }

/// What a notification's link points at.
///
/// Added when planting requests shipped. Before that every link was a tree, so
/// the id field was named for one — and a planting link written in the old
/// shape parsed to null, which made every planting notification silently
/// untappable.
enum DeepLinkTarget { tree, planting }

class DeepLink extends Equatable {
  const DeepLink({
    required this.id,
    required this.action,
    this.target = DeepLinkTarget.tree,
  });

  final DeepLinkTarget target;

  /// The tree or the planting request, depending on [target].
  final String id;
  final DeepLinkAction action;

  /// Reads `dhara://tree/<id>`, `dhara://tree/<id>/verify`,
  /// `dhara://tree/<id>/recover` and `dhara://planting/<id>`.
  ///
  /// A planting request has no sub-actions: there is one screen for it, and
  /// what can be done there depends on the request's status rather than on the
  /// link.
  ///
  /// Hand-parsed rather than passed to [Uri.parse] because a custom scheme with
  /// a host segment puts the tree ID in `host`, where Appwrite's mixed-case IDs
  /// come back lowercased — `dhara://tree/6aA42/verify` resolved to host
  /// `tree` and a path of `/6aA42/verify` only after the host was lowercased,
  /// and the lookup then missed. Splitting the string keeps the ID byte-exact.
  ///
  /// Returns null for anything malformed: an unknown scheme, a missing ID, a
  /// trailing segment that is not a known action, or an action with nothing to
  /// act on.
  static DeepLink? parse(String? raw) {
    if (raw == null) return null;
    final trimmed = raw.trim();

    const plantingPrefix = 'dhara://planting/';
    if (trimmed.startsWith(plantingPrefix)) {
      final id = trimmed.substring(plantingPrefix.length).split('/').firstWhere(
            (s) => s.isNotEmpty,
            orElse: () => '',
          );
      if (id.isEmpty) return null;
      return DeepLink(
        id: id,
        action: DeepLinkAction.open,
        target: DeepLinkTarget.planting,
      );
    }

    const prefix = 'dhara://tree/';
    if (!trimmed.startsWith(prefix)) return null;

    final rest = trimmed.substring(prefix.length);
    if (rest.isEmpty) return null;

    final parts = rest.split('/').where((s) => s.isNotEmpty).toList();
    if (parts.isEmpty || parts.length > 2) return null;

    final treeId = parts.first;
    if (parts.length == 1) {
      return DeepLink(id: treeId, action: DeepLinkAction.open);
    }

    return switch (parts[1]) {
      'verify' => DeepLink(id: treeId, action: DeepLinkAction.verify),
      'recover' => DeepLink(id: treeId, action: DeepLinkAction.recover),
      _ => null,
    };
  }

  @override
  List<Object?> get props => [target, id, action];
}

/// One row from the `notifications` collection.
///
/// The server has written these since the first release; the app only started
/// reading them with the notification centre, so rows years old must parse with
/// whatever they happen to carry.
class AppNotification extends Equatable {
  const AppNotification({
    required this.id,
    required this.title,
    required this.createdAt,
    this.userId = '',
    this.body = '',
    this.type = NotificationType.system,
    this.refId = '',
    this.deepLinkRaw = '',
    this.isRead = false,
  });

  final String id;
  final String userId;
  final String title;
  final String body;
  final NotificationType type;

  /// The tree, redemption or badge this is about, when there is one.
  final String refId;

  /// Kept as written rather than as a parsed object so an unrecognised link is
  /// still visible in a bug report instead of being silently discarded.
  final String deepLinkRaw;

  final bool isRead;
  final DateTime createdAt;

  factory AppNotification.fromMap(Map<String, dynamic> m) => AppNotification(
    id: (m[r'$id'] ?? '') as String,
    userId: (m['userId'] ?? '') as String,
    title: (m['title'] ?? '') as String,
    body: (m['body'] ?? '') as String,
    type: NotificationType.parse(m['type']),
    refId: (m['refId'] ?? '') as String,
    deepLinkRaw: (m['deepLink'] ?? '') as String,
    isRead: m['isRead'] == true,
    createdAt: _date(m['createdAt']) ?? DateTime.now(),
  );

  /// The destination, or null when the link is absent or unreadable.
  DeepLink? get deepLink => DeepLink.parse(deepLinkRaw);

  /// The local copy used while the write to the server is in flight, so the
  /// row stops looking unread the instant it is tapped.
  AppNotification markRead() => AppNotification(
    id: id,
    userId: userId,
    title: title,
    body: body,
    type: type,
    refId: refId,
    deepLinkRaw: deepLinkRaw,
    isRead: true,
    createdAt: createdAt,
  );

  @override
  List<Object?> get props => [id, isRead, title, body];
}

DateTime? _date(Object? v) {
  if (v is String && v.isNotEmpty) return DateTime.tryParse(v);
  return null;
}
