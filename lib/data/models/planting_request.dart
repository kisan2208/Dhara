import 'package:equatable/equatable.dart';

/// Where a planting request has got to.
///
/// `wire` values mirror the `status` enum in scripts/schema.mjs and the
/// transition table in functions/api/src/lib/planting.js. The server owns every
/// rule about what may happen next; this only names the states so the screens
/// can describe them.
enum PlantingStatus {
  open('open', 'Waiting for the NGO'),
  scheduled('scheduled', 'Place and time ready'),
  confirmed('confirmed', 'Confirmed'),
  declined('declined', 'Waiting for a new time'),
  completed('completed', 'Planted'),
  cancelled('cancelled', 'Cancelled');

  const PlantingStatus(this.wire, this.label);

  final String wire;
  final String label;

  /// An unrecognised status reads as [open].
  ///
  /// That is the state that offers the member nothing but a way out, so a row
  /// from a server that has grown a status this build does not know cannot
  /// present an Accept button for a slot nobody proposed. It is not read as
  /// [cancelled] either: labelling a live request dead would be worse than
  /// labelling it unanswered, and an illegal cancel is refused server-side
  /// with `invalid_state` anyway.
  static PlantingStatus parse(Object? v) => PlantingStatus.values.firstWhere(
    (s) => s.wire == v,
    orElse: () => PlantingStatus.open,
  );
}

/// A member's request for a place to plant a tree, and the NGO's answer to it.
///
/// This moves no credits in either direction. The tree earns through
/// `/tree/plant` once it is in the ground, and then through its monthly
/// check-ins — arranging *where* to plant is logistics.
///
/// Every field but [id], [status] and [createdAt] is optional, because the
/// server omits what it does not have rather than sending blanks: a request
/// nobody has replied to yet carries no site, no time and no meeting point.
class PlantingRequest extends Equatable {
  const PlantingRequest({
    required this.id,
    required this.status,
    required this.createdAt,
    this.lat,
    this.lng,
    this.addressLabel = '',
    this.note = '',
    this.preferredFrom,
    this.preferredTo,
    this.siteLat,
    this.siteLng,
    this.siteAddress = '',
    this.meetingAt,
    this.meetingPoint = '',
    this.replyNotes = '',
    this.repliedAt,
    this.userResponse = '',
    this.respondedAt,
  });

  final String id;
  final PlantingStatus status;
  final DateTime createdAt;

  // What the member asked for.
  final double? lat;
  final double? lng;
  final String addressLabel;
  final String note;
  final DateTime? preferredFrom;
  final DateTime? preferredTo;

  // What the NGO answered.
  final double? siteLat;
  final double? siteLng;
  final String siteAddress;
  final DateTime? meetingAt;
  final String meetingPoint;
  final String replyNotes;
  final DateTime? repliedAt;

  /// `accepted`, `declined`, or empty while the member has not answered.
  ///
  /// Not the same question as [status]: when the NGO proposes a new time after
  /// a decline the status goes back to [PlantingStatus.scheduled] while this
  /// still records the answer given last time.
  final String userResponse;
  final DateTime? respondedAt;

  /// A reply is only useful if it has both halves of an appointment.
  bool get hasReply => siteAddress.trim().isNotEmpty && meetingAt != null;

  bool get hasPin => lat != null && lng != null;

  bool get hasSitePin => siteLat != null && siteLng != null;

  /// The member can answer only while a slot is waiting for them.
  bool get needsAnswer => status == PlantingStatus.scheduled;

  /// Mirrors `TRANSITIONS.cancel` server-side. A confirmed request is
  /// deliberately not cancellable from the app: the NGO is expecting this
  /// person at a place and a time, so calling off is a conversation.
  bool get canCancel =>
      status == PlantingStatus.open ||
      status == PlantingStatus.scheduled ||
      status == PlantingStatus.declined;

  /// Still in play, so it counts towards the server's cap on live requests.
  bool get isLive =>
      status != PlantingStatus.completed && status != PlantingStatus.cancelled;

  factory PlantingRequest.fromMap(Map<String, dynamic> m) => PlantingRequest(
    id: _text(m['id']),
    status: PlantingStatus.parse(m['status']),
    createdAt: _date(m['createdAt']) ?? DateTime.now(),
    lat: _coord(m['lat']),
    lng: _coord(m['lng']),
    addressLabel: _text(m['addressLabel']),
    note: _text(m['note']),
    preferredFrom: _date(m['preferredFrom']),
    preferredTo: _date(m['preferredTo']),
    siteLat: _coord(m['siteLat']),
    siteLng: _coord(m['siteLng']),
    siteAddress: _text(m['siteAddress']),
    meetingAt: _date(m['meetingAt']),
    meetingPoint: _text(m['meetingPoint']),
    replyNotes: _text(m['replyNotes']),
    repliedAt: _date(m['repliedAt']),
    userResponse: _text(m['userResponse']),
    respondedAt: _date(m['respondedAt']),
  );

  /// Local time throughout: every date on this record is a day or a moment the
  /// member will be standing somewhere, and a meeting shown in UTC is a
  /// meeting somebody turns up to at the wrong hour.
  static DateTime? _date(Object? v) =>
      v is String && v.isNotEmpty ? DateTime.tryParse(v)?.toLocal() : null;

  static double? _coord(Object? v) => v is num ? v.toDouble() : null;

  static String _text(Object? v) => v is String ? v : '';

  @override
  List<Object?> get props => [
    id,
    status,
    siteAddress,
    meetingAt,
    meetingPoint,
    userResponse,
  ];
}

/// Why a request cannot be sent yet, or null when it can.
///
/// Mirrors `validateRequest` in functions/api/src/lib/planting.js, which checks
/// all of this again and is the authority. This exists so the member hears
/// about it while they are still looking at the field, rather than after a
/// round trip. Kept free of widgets so the rules can be tested on their own.
String? plantingRequestProblem({
  required double? lat,
  required double? lng,
  required String address,
  DateTime? from,
  DateTime? to,
  DateTime? now,
}) {
  final hasPin = lat != null && lng != null;
  if (!hasPin && address.trim().length < 3) {
    return 'Share your location or type an area so the NGO can find you.';
  }

  if (from != null && to != null) {
    if (to.isBefore(from)) return 'The last date comes before the first.';
    // The form sends the *end* of the chosen day, so "until Friday" includes
    // Friday — which means a window of exactly 180 days is already past the
    // server's 180-day limit by those last hours. Refused here rather than
    // allowed and then bounced.
    if (to.difference(from).inDays >= 180) {
      return 'Pick a range of six months or less.';
    }
  }

  // Compared by day rather than by instant: a window ending today is still a
  // window, and the picker offers today as the earliest date.
  final today = now ?? DateTime.now();
  final midnight = DateTime(today.year, today.month, today.day);
  final last = to ?? from;
  if (last != null && last.isBefore(midnight)) {
    return 'Pick dates from today onwards.';
  }

  return null;
}
