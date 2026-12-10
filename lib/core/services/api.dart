import 'dart:convert';

import 'package:appwrite/enums.dart' as enums;
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../config/env.dart';
import 'appwrite.dart';

/// Thrown when the server rejects a call for a business reason (out of radius,
/// duplicate photo, illegal custody move). [code] is a stable machine string
/// the UI can branch on.
class ApiFailure implements Exception {
  const ApiFailure(this.code, this.message, {this.details});

  final String code;
  final String message;
  final Map<String, dynamic>? details;

  @override
  String toString() => 'ApiFailure($code): $message';
}

/// Gateway to the single `api` Appwrite Function.
///
/// Security model: the client never sends its own user ID for anything that
/// mints credits. It sends a short-lived JWT; the function resolves the caller
/// from that token. A tampered request just fails to authenticate.
class Api {
  Api(this._ref);

  final Ref _ref;

  String? _jwt;
  DateTime? _jwtExpiry;

  /// Appwrite JWTs last 15 minutes. Refresh a minute early to avoid racing
  /// the boundary mid-request.
  Future<String> _freshJwt() async {
    final now = DateTime.now();
    final cached = _jwt;
    final expiry = _jwtExpiry;
    if (cached != null && expiry != null && now.isBefore(expiry)) {
      return cached;
    }
    final token = await _ref.read(accountProvider).createJWT();
    _jwt = token.jwt;
    _jwtExpiry = now.add(const Duration(minutes: 14));
    return token.jwt;
  }

  void invalidateJwt() {
    _jwt = null;
    _jwtExpiry = null;
  }

  Future<Map<String, dynamic>> post(
    String path, [
    Map<String, dynamic> body = const {},
  ]) async {
    final jwt = await _freshJwt();

    final execution = await _ref.read(functionsProvider).createExecution(
          functionId: Env.apiFunctionId,
          path: path,
          method: enums.ExecutionMethod.pOST,
          body: jsonEncode(body),
          // Deliberately not 'x-appwrite-jwt': Appwrite rejects any
          // caller-supplied header starting with "x-appwrite" and fails the
          // execution with a 500 before the function runs. Every call through
          // here was dead until this was renamed.
          headers: {
            'x-dhara-jwt': jwt,
            'content-type': 'application/json',
          },
        );

    final raw = execution.responseBody;
    if (raw.isEmpty) {
      // An empty body with a non-2xx status means the function itself crashed.
      throw ApiFailure(
        'function_error',
        execution.errors.isNotEmpty
            ? 'Server error. Please try again.'
            : 'No response from server. Please try again.',
      );
    }

    Map<String, dynamic> decoded;
    try {
      final parsed = jsonDecode(raw);
      if (parsed is! Map<String, dynamic>) {
        throw const FormatException('Expected a JSON object');
      }
      decoded = parsed;
    } on FormatException {
      throw const ApiFailure('bad_response', 'Unexpected server response.');
    }

    if (decoded['ok'] == true) {
      final data = decoded['data'];
      return data is Map<String, dynamic> ? data : <String, dynamic>{};
    }

    final error = decoded['error'];
    if (error is Map<String, dynamic>) {
      throw ApiFailure(
        (error['code'] ?? 'unknown') as String,
        (error['message'] ?? 'Request failed') as String,
        details: error['details'] is Map<String, dynamic>
            ? error['details'] as Map<String, dynamic>
            : null,
      );
    }
    throw const ApiFailure('unknown', 'Request failed. Please try again.');
  }

  /// Like [post], but tries once more when the server gave no answer at all.
  ///
  /// The first call into a freshly started function runtime can fail at the
  /// platform level with an empty reply (seen right after a deploy: HTTP 500
  /// "general_unknown" and no function logs), and the very next call works.
  /// For a read or an idempotent write a second try is harmless.
  ///
  /// Never use this for anything that moves credits. If the first call had
  /// actually landed, a blind retry could repeat the payout.
  Future<Map<String, dynamic>> postIdempotent(
    String path, [
    Map<String, dynamic> body = const {},
    Duration retryDelay = const Duration(milliseconds: 800),
  ]) async {
    try {
      return await post(path, body);
    } on ApiFailure catch (e) {
      if (e.code != 'function_error') rethrow;
      await Future<void>.delayed(retryDelay);
      return post(path, body);
    }
  }

  // --- Profile -------------------------------------------------------------

  /// Creates the profile row on first login. Idempotent server-side.
  Future<Map<String, dynamic>> bootstrapProfile({
    required String name,
    String? referredBy,
  }) =>
      post('/profile/bootstrap', {
        'name': name,
        if (referredBy != null && referredBy.isNotEmpty) 'referredBy': referredBy,
      });

  // --- Trees ---------------------------------------------------------------

  Future<Map<String, dynamic>> plantTree({
    required String speciesCode,
    required String nickname,
    required double lat,
    required double lng,
    required double accuracyM,
    required String photoFileId,
    required String phash,
    required bool mocked,
    String? addressLabel,
    double plantConfidence = 0,
    int heightCm = 0,
    List<String> labels = const [],
    double altitudeM = 0,
    double altitudeAccuracyM = 0,
    double headingDeg = 0,
    double speedMps = 0,
    DateTime? fixCapturedAt,
  }) =>
      post('/tree/plant', {
        'speciesCode': speciesCode,
        'nickname': nickname,
        'lat': lat,
        'lng': lng,
        'accuracyM': accuracyM,
        'photoFileId': photoFileId,
        'phash': phash,
        'mocked': mocked,
        'addressLabel': addressLabel,
        'plantConfidence': plantConfidence,
        'heightCm': heightCm,
        'labels': labels,
        'altitudeM': altitudeM,
        'altitudeAccuracyM': altitudeAccuracyM,
        'headingDeg': headingDeg,
        'speedMps': speedMps,
        // UTC: this is stored as an instant, and a local-time string would be
        // ambiguous without also shipping the offset.
        'fixCapturedAt': fixCapturedAt?.toUtc().toIso8601String(),
      });

  /// Registers a tree that was already standing.
  ///
  /// `EXISTING_TREE_REGISTRATION`, the second of the two workflows. It pays
  /// nothing — `tree.register_credits` is 0 — so this call never has a credit
  /// figure to report, and the screen says so before the member does the work
  /// rather than after.
  ///
  /// [photoFileIds] is ordered and the order matters: the first is the primary
  /// reference every later comparison is measured against. [phashes] runs
  /// parallel to it. A full-grown tree photographed from one side is genuinely
  /// hard to recognise from the other, which is why one view is not enough.
  Future<Map<String, dynamic>> registerTree({
    required String speciesCode,
    required String nickname,
    required double lat,
    required double lng,
    required double accuracyM,
    required List<String> photoFileIds,
    required List<String> phashes,
    required bool mocked,
    String? addressLabel,
    double plantConfidence = 0,
    int heightCm = 0,
    String condition = '',
    String conditionNote = '',
    double altitudeM = 0,
    double altitudeAccuracyM = 0,
    double headingDeg = 0,
    double speedMps = 0,
    DateTime? fixCapturedAt,
  }) =>
      post('/tree/register', {
        'speciesCode': speciesCode,
        'nickname': nickname,
        'lat': lat,
        'lng': lng,
        'accuracyM': accuracyM,
        'photoFileIds': photoFileIds,
        'phashes': phashes,
        'mocked': mocked,
        'addressLabel': addressLabel,
        'plantConfidence': plantConfidence,
        'heightCm': heightCm,
        // Left out rather than sent blank, as in [_checkIn]: an absent
        // condition means the owner did not say.
        if (condition.isNotEmpty) 'condition': condition,
        if (conditionNote.trim().isNotEmpty)
          'conditionNote': conditionNote.trim(),
        'altitudeM': altitudeM,
        'altitudeAccuracyM': altitudeAccuracyM,
        'headingDeg': headingDeg,
        'speedMps': speedMps,
        'fixCapturedAt': fixCapturedAt?.toUtc().toIso8601String(),
      });

  Future<Map<String, dynamic>> verifyTree({
    required String treeId,
    required double lat,
    required double lng,
    required double accuracyM,
    required String photoFileId,
    required String phash,
    required bool mocked,
    required int heightCm,
    double plantConfidence = 0,
    List<String> labels = const [],
    String condition = '',
    String conditionNote = '',
    String growthNote = '',
  }) =>
      _checkIn(
        '/tree/verify',
        treeId: treeId,
        lat: lat,
        lng: lng,
        accuracyM: accuracyM,
        photoFileId: photoFileId,
        phash: phash,
        mocked: mocked,
        heightCm: heightCm,
        plantConfidence: plantConfidence,
        labels: labels,
        condition: condition,
        conditionNote: conditionNote,
        growthNote: growthNote,
      );

  /// A check-in on a tree that has already missed at least one period.
  ///
  /// Takes the same body and returns the same response as [verifyTree]. The
  /// route only shapes the wording the user sees: the server reads the tree's
  /// own schedule to decide what kind of check-in this really is, so claiming a
  /// recovery on an up-to-date tree gains nothing. Missed months are never paid
  /// for by either route.
  Future<Map<String, dynamic>> recoverTree({
    required String treeId,
    required double lat,
    required double lng,
    required double accuracyM,
    required String photoFileId,
    required String phash,
    required bool mocked,
    required int heightCm,
    double plantConfidence = 0,
    List<String> labels = const [],
    String condition = '',
    String conditionNote = '',
    String growthNote = '',
  }) =>
      _checkIn(
        '/tree/recover',
        treeId: treeId,
        lat: lat,
        lng: lng,
        accuracyM: accuracyM,
        photoFileId: photoFileId,
        phash: phash,
        mocked: mocked,
        heightCm: heightCm,
        plantConfidence: plantConfidence,
        labels: labels,
        condition: condition,
        conditionNote: conditionNote,
        growthNote: growthNote,
      );

  /// One tree's full record: its timeline, the periods it missed, and whether a
  /// check-in is possible right now.
  ///
  /// One round trip rather than three client queries, and the only way to read
  /// the missed-period rows at all — they are granted to the owner per
  /// document, so a blind client query cannot assemble the same answer.
  ///
  /// [postIdempotent] is correct here precisely because this moves nothing: a
  /// retry after the platform swallows the first call costs a read. The two
  /// check-in routes above must never do that.
  Future<Map<String, dynamic>> treeHistory(String treeId) =>
      postIdempotent('/tree/history', {'treeId': treeId});

  /// The body both check-in routes take.
  ///
  /// Note what is absent: a status, a verification date, a credit figure, an AI
  /// verdict. The client is untrusted, so it sends only observations — where it
  /// stood, what it photographed, and what the owner says they can see.
  Future<Map<String, dynamic>> _checkIn(
    String path, {
    required String treeId,
    required double lat,
    required double lng,
    required double accuracyM,
    required String photoFileId,
    required String phash,
    required bool mocked,
    required int heightCm,
    required double plantConfidence,
    required List<String> labels,
    required String condition,
    required String conditionNote,
    required String growthNote,
  }) =>
      post(path, {
        'treeId': treeId,
        'lat': lat,
        'lng': lng,
        'accuracyM': accuracyM,
        'photoFileId': photoFileId,
        'phash': phash,
        'mocked': mocked,
        'heightCm': heightCm,
        'plantConfidence': plantConfidence,
        'labels': labels,
        // Left out rather than sent blank: the server reads an absent condition
        // as "the owner did not say", which is not the same as an empty answer.
        if (condition.isNotEmpty) 'condition': condition,
        if (conditionNote.trim().isNotEmpty)
          'conditionNote': conditionNote.trim(),
        if (growthNote.trim().isNotEmpty) 'growthNote': growthNote.trim(),
      });

  // --- Custody chain -------------------------------------------------------

  /// Sender step: locks the items and returns a short-lived handshake token.
  Future<Map<String, dynamic>> issueTransfer({
    required List<String> codes,
    double? lat,
    double? lng,
  }) =>
      post('/transfer/issue', {
        'codes': codes,
        'lat': lat,
        'lng': lng,
      });

  /// Receiver step: consumes the token and advances each item one legal state.
  Future<Map<String, dynamic>> claimTransfer({
    required String token,
    double? lat,
    double? lng,
  }) =>
      post('/transfer/claim', {
        'token': token,
        'lat': lat,
        'lng': lng,
      });

  Future<Map<String, dynamic>> lookupItem(String code) =>
      post('/item/lookup', {'code': code});

  /// Demo helper: mints serialized items so the chain can be exercised
  /// end-to-end without a real factory line.
  Future<Map<String, dynamic>> mintItems({
    required String productType,
    required int count,
    int sizeMl = 500,
    String productName = '',
    String brandName = '',
  }) =>
      post('/item/mint', {
        'productType': productType,
        'count': count,
        'sizeMl': sizeMl,
        'productName': productName,
        'brandName': brandName,
      });

  // --- Rewards -------------------------------------------------------------

  Future<Map<String, dynamic>> redeem({
    required String rewardId,
    Map<String, dynamic> payload = const {},
  }) =>
      post('/redeem', {'rewardId': rewardId, 'payload': payload});

  Future<Map<String, dynamic>> submitElectricityAccount({
    required String consumerNo,
    required String provider,
    required String providerCode,
    required String billFileId,
    required String ocrExcerpt,
    String? holderName,
    String? stateName,
  }) =>
      post('/electricity/submit', {
        'consumerNo': consumerNo,
        'provider': provider,
        'providerCode': providerCode,
        'billFileId': billFileId,
        'ocrExcerpt': ocrExcerpt,
        'holderName': holderName,
        'stateName': stateName,
      });

  // --- Feedback ------------------------------------------------------------

  Future<Map<String, dynamic>> submitFeedback({
    required String category,
    required String message,
    String? screenshotFileId,
    String? refType,
    String? refId,
    String appVersion = '',
    String platform = '',
    String deviceModel = '',
  }) =>
      post('/feedback/submit', {
        'category': category,
        'message': message,
        'screenshotFileId': screenshotFileId,
        'refType': refType,
        'refId': refId,
        'appVersion': appVersion,
        'platform': platform,
        'deviceModel': deviceModel,
      });

  // --- Planting requests ---------------------------------------------------

  /// Asks the partner NGO for a place to plant.
  ///
  /// Pays nothing, and is not retried blindly all the same: a repeat of a call
  /// that had already landed would put a second request in the NGO's inbox and
  /// spend one of the three the member is allowed.
  ///
  /// The server needs a pin or an address of at least three characters, and
  /// refuses the pair when only one coordinate arrives — so they are sent
  /// together or not at all, rather than letting a missing half be read as
  /// zero.
  Future<Map<String, dynamic>> requestPlanting({
    double? lat,
    double? lng,
    String addressLabel = '',
    String note = '',
    DateTime? preferredFrom,
    DateTime? preferredTo,
  }) =>
      post('/planting/request', {
        if (lat != null && lng != null) ...{'lat': lat, 'lng': lng},
        'addressLabel': addressLabel,
        'note': note,
        // UTC, as with the tree routes: these are stored as instants, and a
        // local-time string would be ambiguous without its offset.
        'preferredFrom': preferredFrom?.toUtc().toIso8601String(),
        'preferredTo': preferredTo?.toUtc().toIso8601String(),
      });

  /// The member's own requests, newest first. A read, so a cold function
  /// runtime gets the one retry.
  Future<Map<String, dynamic>> myPlantingRequests() =>
      postIdempotent('/planting/mine');

  /// Answers the slot the NGO proposed. [accept] false asks for another time.
  ///
  /// Only legal from `scheduled`; anything else comes back as `invalid_state`,
  /// because the NGO may have moved the request on while this screen was open.
  Future<Map<String, dynamic>> respondToPlanting({
    required String id,
    required bool accept,
  }) =>
      post('/planting/respond', {
        'id': id,
        'response': accept ? 'accept' : 'decline',
      });

  Future<Map<String, dynamic>> cancelPlanting(String id) =>
      post('/planting/cancel', {'id': id});

  // --- Gamification --------------------------------------------------------

  Future<Map<String, dynamic>> syncBadges() => post('/badges/sync');

  /// Asks the server to rebuild the public leaderboard snapshot. Cheap and
  /// safe to call often: the server skips the rebuild if it is already fresh.
  Future<Map<String, dynamic>> refreshLeaderboard({
    String period = 'all_time',
  }) =>
      post('/leaderboard/refresh', {'period': period});
}

final apiProvider = Provider<Api>((ref) => Api(ref));
