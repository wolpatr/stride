import 'package:stride/core/config/api_endpoints.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/network/api_client.dart';
import 'package:stride/features/sync/models/sync_page.dart';

/// Calls `GET /sync` for the server-side changes since a cursor.
class SyncService {
  SyncService({
    required ApiClient apiClient,
    ApiEndpoints endpoints = ApiEndpoints.defaults,
  }) : _apiClient = apiClient,
       _endpoints = endpoints;

  /// The problem `type` of the `410` the server answers when a cursor is older
  /// than its deletion retention window. The local copy must be discarded and
  /// rebuilt from the start.
  static const String syncExpiredType = 'urn:stride:error:sync-expired';

  /// The server's maximum page size for `GET /sync`.
  static const int _pageSize = 200;

  final ApiClient _apiClient;
  final ApiEndpoints _endpoints;

  /// Fetches one page of changes after [cursor], or from the beginning when
  /// [cursor] is `null`.
  Future<SyncPage> fetchPage({
    String? cursor,
    required String expectedOrigin,
    required String expectedProfileId,
  }) async {
    final query = <String>[
      'num_records=$_pageSize',
      if (cursor != null && cursor.isNotEmpty)
        'cursor=${Uri.encodeQueryComponent(cursor)}',
    ];
    final body = await _apiClient.getJsonObject(
      '${_endpoints.syncEndpoint}?${query.join('&')}',
      failureCode: AppErrorCode.syncFailed,
      expectedOrigin: expectedOrigin,
      expectedProfileId: expectedProfileId,
    );
    return SyncPage.fromJson(body);
  }
}
