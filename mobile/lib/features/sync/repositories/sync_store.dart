import 'package:stride/features/sync/models/sync_change.dart';
import 'package:stride/features/sync/models/synced_record.dart';

/// Persistence backend for the account's offline copy of `GET /sync`.
///
/// Records and the cursor are scoped by the origin-qualified connection
/// profile id, so two servers or accounts never mix.
abstract class SyncStore {
  /// Returns the stored cursor for [profileId], or `null` on a first sync.
  Future<String?> readCursor({required String profileId});

  /// Applies [changes] and stores [nextCursor] for [profileId] in one
  /// transaction: a changed record replaces the stored copy, and a deletion
  /// removes it.
  Future<void> applyPage({
    required String profileId,
    required List<SyncChange> changes,
    required String nextCursor,
    required DateTime updatedAt,
  });

  /// Returns the stored records for [profileId], optionally limited to one
  /// [type], newest change first.
  Future<List<SyncedRecord>> listRecords({
    required String profileId,
    String? type,
  });

  /// Discards every record and the cursor of [profileId], used when the server
  /// answers `sync-expired` and the copy must be rebuilt from the start.
  Future<void> clearProfile(String profileId);

  /// Discards the offline copy of every profile.
  Future<void> clearAll();
}
