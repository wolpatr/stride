import 'package:stride/core/config/api_endpoints.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/features/activity/models/activity_streams.dart';

/// Fetches one JSON object from an authenticated Stride API endpoint.
///
/// In production this wraps `ApiClient.getJsonObject` (token-refreshing,
/// profile-scoped).
typedef ActivityJsonFetcher = Future<Map<String, dynamic>> Function(
  String endpoint, {
  required AppErrorCode failureCode,
  String? expectedOrigin,
  String? expectedProfileId,
});

/// Reads an activity's streams and laps from the existing Stride API.
///
/// Streams are always requested with a bounded `max_points` budget instead of
/// the endpoint's full-resolution default, and laps are read page by page.
class ActivityStreamsService {
  const ActivityStreamsService({
    required ActivityJsonFetcher fetchJson,
    ApiEndpoints endpoints = ApiEndpoints.defaults,
  }) : _fetchJson = fetchJson,
       _endpoints = endpoints;

  /// The bound the map/replay requests by default.
  static const int defaultMaxPoints = activityStreamMaxPoints;

  /// Matches the server's cap for a child-collection page.
  static const int _lapPageSize = 200;

  final ActivityJsonFetcher _fetchJson;
  final ApiEndpoints _endpoints;

  /// Fetches the activity's samples on one timeline, bounded to [maxPoints].
  Future<ActivityStreams> fetchStreams(
    String activityId, {
    String? expectedOrigin,
    String? expectedProfileId,
    int maxPoints = defaultMaxPoints,
  }) async {
    final budget = maxPoints.clamp(2, 10000);
    final endpoint =
        '${_endpoints.activityStreamsEndpoint(activityId)}?max_points=$budget';
    try {
      final json = await _fetchJson(
        endpoint,
        failureCode: AppErrorCode.activityUploadFailed,
        expectedOrigin: expectedOrigin,
        expectedProfileId: expectedProfileId,
      );
      if (json['offsets_ms'] is! List) {
        throw const FormatException('Streams response has no offsets_ms');
      }
      return ActivityStreams.fromApiJson(json);
    } on AppException {
      rethrow;
    } catch (error) {
      throw AppException(AppErrorCode.unexpectedResponseFormat, cause: error);
    }
  }

  /// Fetches every page of the activity's laps.
  Future<List<ActivityLap>> fetchLaps(
    String activityId, {
    String? expectedOrigin,
    String? expectedProfileId,
  }) async {
    final laps = <ActivityLap>[];
    var pageNumber = 1;
    try {
      while (true) {
        final endpoint =
            '${_endpoints.activityLapsEndpoint(activityId)}'
            '?num_records=$_lapPageSize&page_number=$pageNumber';
        final json = await _fetchJson(
          endpoint,
          failureCode: AppErrorCode.activityUploadFailed,
          expectedOrigin: expectedOrigin,
          expectedProfileId: expectedProfileId,
        );
        final items = json['items'];
        if (items is! List) {
          throw const FormatException('Laps response has no items');
        }
        for (final item in items) {
          if (item is Map) {
            laps.add(ActivityLap.fromApiJson(Map<String, dynamic>.from(item)));
          }
        }
        final next = json['next'];
        if (next == null) {
          break;
        }
        final nextPage = next is num ? next.toInt() : int.tryParse('$next');
        if (nextPage == null || nextPage <= pageNumber) {
          break;
        }
        pageNumber = nextPage;
      }
      return List.unmodifiable(laps);
    } on AppException {
      rethrow;
    } catch (error) {
      throw AppException(AppErrorCode.unexpectedResponseFormat, cause: error);
    }
  }
}
