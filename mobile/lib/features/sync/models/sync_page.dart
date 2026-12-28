import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/utils/json_parsing.dart';
import 'package:stride/features/sync/models/sync_change.dart';

/// One page of `GET /sync` changes and the cursor that continues the walk.
class SyncPage {
  const SyncPage({
    required this.changes,
    required this.nextCursor,
    required this.hasMore,
  });

  final List<SyncChange> changes;
  final String nextCursor;
  final bool hasMore;

  /// Parses a `GET /sync` response body.
  static SyncPage fromJson(Map<String, Object?> body) {
    final rawChanges = body['changes'];
    final hasMore = jsonBool(body['has_more']);
    final nextCursor = jsonString(body['next_cursor']);
    if (rawChanges is! List ||
        hasMore == null ||
        nextCursor == null ||
        nextCursor.isEmpty) {
      throw const AppException(AppErrorCode.unexpectedResponseFormat);
    }
    return SyncPage(
      changes: [for (final change in rawChanges) SyncChange.fromJson(change)],
      nextCursor: nextCursor,
      hasMore: hasMore,
    );
  }
}
