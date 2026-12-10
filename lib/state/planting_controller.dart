import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/services/api.dart';
import '../data/models/planting_request.dart';
import 'auth_controller.dart';

/// The signed-in member's planting requests, newest first.
///
/// Signed out reads as an empty list rather than an error, as the other
/// controllers in this folder do: the count derived below is watched by a card
/// on the Trees tab, and a thrown error there would put a retry button in front
/// of somebody with nothing to retry.
///
/// Every rule about what a request may do next lives on the server, so each
/// action here sends the call and then stores whatever the server says the
/// request now is. Guessing the next status on the client would let the list
/// disagree with the NGO's dashboard.
class PlantingController extends AsyncNotifier<List<PlantingRequest>> {
  @override
  Future<List<PlantingRequest>> build() async {
    final userId = ref.watch(currentUserIdProvider);
    if (userId == null) return const [];
    return _load();
  }

  Future<List<PlantingRequest>> _load() async {
    final data = await ref.read(apiProvider).myPlantingRequests();
    final raw = data['requests'];
    if (raw is! List) return const [];
    return raw
        .whereType<Map<String, dynamic>>()
        .map(PlantingRequest.fromMap)
        .toList(growable: false);
  }

  /// Reloads the list, keeping what is on screen if the reload fails.
  ///
  /// This is wired to a pull-to-refresh over a request somebody may be reading
  /// the meeting point of, so a network blip must not blank it. A first load
  /// that fails has nothing to protect and surfaces the error instead.
  Future<void> refresh() async {
    try {
      state = AsyncData(await _load());
    } catch (e, st) {
      if (!state.hasValue) state = AsyncError(e, st);
    }
  }

  Future<PlantingRequest> create({
    double? lat,
    double? lng,
    String addressLabel = '',
    String note = '',
    DateTime? preferredFrom,
    DateTime? preferredTo,
  }) async {
    final made = _one(
      await ref.read(apiProvider).requestPlanting(
            lat: lat,
            lng: lng,
            addressLabel: addressLabel,
            note: note,
            preferredFrom: preferredFrom,
            preferredTo: preferredTo,
          ),
    );
    state = AsyncData([made, ...?state.value]);
    return made;
  }

  Future<PlantingRequest> respond(String id, {required bool accept}) async =>
      _replace(
        _one(
          await ref.read(apiProvider).respondToPlanting(id: id, accept: accept),
        ),
      );

  Future<PlantingRequest> cancel(String id) async =>
      _replace(_one(await ref.read(apiProvider).cancelPlanting(id)));

  /// Swaps one request for the server's new copy of it, leaving the order
  /// alone: the list is sorted by when each request was made, and that does
  /// not change because somebody answered one.
  PlantingRequest _replace(PlantingRequest updated) {
    final current = state.value ?? const <PlantingRequest>[];
    state = AsyncData([
      for (final request in current)
        request.id == updated.id ? updated : request,
    ]);
    return updated;
  }

  /// Every write route answers with the single request it touched.
  static PlantingRequest _one(Map<String, dynamic> data) {
    final raw = data['request'];
    if (raw is! Map<String, dynamic>) {
      throw const ApiFailure('bad_response', 'Unexpected server response.');
    }
    return PlantingRequest.fromMap(raw);
  }
}

final plantingControllerProvider =
    AsyncNotifierProvider<PlantingController, List<PlantingRequest>>(
  PlantingController.new,
  // `retry: null`, as elsewhere in this folder: Riverpod 3 would otherwise
  // retry a failure ten times across about forty seconds, and the list would
  // shimmer for all of it rather than saying it could not load and offering
  // the retry button itself.
  retry: (_, _) => null,
);

/// One request, selected from the loaded list.
///
/// A selector rather than its own fetch, like `treeByIdProvider`: the detail
/// screen then updates itself the moment an accept or a cancel lands, with no
/// invalidation to remember and no second read of a row the app already holds.
final plantingRequestProvider = Provider.family<PlantingRequest?, String>((
  ref,
  id,
) {
  final requests = ref.watch(plantingControllerProvider).value;
  if (requests == null) return null;
  for (final request in requests) {
    if (request.id == id) return request;
  }
  return null;
});

/// How many requests are waiting on the member: a place and a time the NGO has
/// proposed and nobody has answered.
///
/// Read by the entry card on the Trees tab, which is the only thing that would
/// otherwise tell a member their slot is ready — the request lives on a screen
/// two taps away, and a reply nobody notices is a planting nobody turns up to.
final plantingNeedingAnswerProvider = Provider<int>((ref) {
  final requests = ref.watch(plantingControllerProvider).value ?? const [];
  return requests.where((request) => request.needsAnswer).length;
});
