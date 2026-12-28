import 'dart:async';

import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/models/auth_session.dart';
import 'package:stride/core/utils/serial_task_queue.dart';
import 'package:stride/features/sync/models/sync_page.dart';
import 'package:stride/features/sync/models/synced_record.dart';
import 'package:stride/features/sync/repositories/sync_store.dart';
import 'package:stride/features/sync/services/sync_service.dart';

/// Keeps the local offline copy of the signed-in account in step with
/// `GET /sync`.
///
/// The walk applies each page atomically with its `next_cursor`, so an
/// interrupted sync resumes from the last completed page. A `410 sync-expired`
/// discards the profile's copy and starts again without a cursor.
class SyncRepository {
  SyncRepository({
    required SyncService service,
    required SyncStore store,
    required Future<ConnectionProfile?> Function() activeConnectionProfile,
    DateTime Function()? now,
  }) : _service = service,
       _store = store,
       _activeConnectionProfile = activeConnectionProfile,
       _now = now ?? DateTime.now;

  final SyncService _service;
  final SyncStore _store;
  final Future<ConnectionProfile?> Function() _activeConnectionProfile;
  final DateTime Function() _now;

  final Map<String, _InFlightSync> _inFlight = {};
  final SerialTaskQueue _queue = SerialTaskQueue();
  int _epoch = 0;

  /// Syncs the active connection's offline copy.
  ///
  /// Does nothing when no account is signed in. Concurrent calls for the same
  /// profile share one walk. Throws [AppException] when the sync fails; the
  /// pages already applied stay stored with their cursor.
  Future<void> syncNow() async {
    final profile = await _activeConnectionProfile();
    if (profile == null) {
      return;
    }
    final epoch = _epoch;
    final existing = _inFlight[profile.id];
    if (existing != null && existing.epoch == epoch) {
      return existing.future;
    }
    late final _InFlightSync entry;
    final future = _syncProfile(profile, epoch).whenComplete(() {
      if (identical(_inFlight[profile.id], entry)) {
        _inFlight.remove(profile.id);
      }
    });
    entry = _InFlightSync(epoch: epoch, future: future);
    _inFlight[profile.id] = entry;
    return future;
  }

  Future<void> _syncProfile(ConnectionProfile profile, int epoch) async {
    var cursor = await _store.readCursor(profileId: profile.id);
    var restartedAfterExpiry = false;

    while (true) {
      final SyncPage page;
      try {
        page = await _service.fetchPage(
          cursor: cursor,
          expectedOrigin: profile.origin,
          expectedProfileId: profile.id,
        );
      } on AppException catch (error) {
        if (error.problemType == SyncService.syncExpiredType &&
            !restartedAfterExpiry) {
          if (!await _clearProfile(profile, epoch)) {
            return;
          }
          cursor = null;
          restartedAfterExpiry = true;
          continue;
        }
        rethrow;
      }

      if (!await _applyPage(profile, page, epoch)) {
        return;
      }
      cursor = page.nextCursor;
      if (!page.hasMore) {
        return;
      }
    }
  }

  Future<bool> _applyPage(
    ConnectionProfile profile,
    SyncPage page,
    int epoch,
  ) {
    return _queue.run(() async {
      if (epoch != _epoch) {
        return false;
      }
      // The account or server may have changed, or local data may have been
      // deleted, while the request was in flight.
      final active = await _activeConnectionProfile();
      if (active?.id != profile.id) {
        return false;
      }
      await _store.applyPage(
        profileId: profile.id,
        changes: page.changes,
        nextCursor: page.nextCursor,
        updatedAt: _now().toUtc(),
      );
      return true;
    });
  }

  Future<bool> _clearProfile(ConnectionProfile profile, int epoch) {
    return _queue.run(() async {
      if (epoch != _epoch) {
        return false;
      }
      final active = await _activeConnectionProfile();
      if (active?.id != profile.id) {
        return false;
      }
      await _store.clearProfile(profile.id);
      return true;
    });
  }

  /// Returns the offline copy for [profileId], optionally limited to one
  /// record [type].
  Future<List<SyncedRecord>> listRecords({
    required String profileId,
    String? type,
  }) => _store.listRecords(profileId: profileId, type: type);

  /// Returns the stored sync cursor for [profileId].
  Future<String?> readCursor({required String profileId}) =>
      _store.readCursor(profileId: profileId);

  /// Discards the offline copy of every profile.
  Future<void> clearAll() {
    return _queue.run(() async {
      _epoch++;
      _inFlight.clear();
      await _store.clearAll();
    });
  }
}

class _InFlightSync {
  const _InFlightSync({required this.epoch, required this.future});

  final int epoch;
  final Future<void> future;
}
