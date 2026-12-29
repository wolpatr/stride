import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/services/platform/url_launcher_service.dart';
import 'package:stride/core/utils/gpx_document_builder.dart';
import 'package:stride/features/activity/controllers/local_activity_history_controller.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/models/local_activity_record.dart';
import 'package:stride/features/activity/models/recording_lap.dart';
import 'package:stride/features/activity/repositories/local_activity_repository.dart';
import 'package:stride/features/activity/screens/activity_details_screen.dart';
import 'package:stride/features/activity/services/activity_streams_service.dart';
import 'package:stride/features/activity/services/activity_upload_service.dart';
import 'package:stride/features/activity/services/gpx_route_parser.dart';
import 'package:stride/features/activity/widgets/activity_details_laps.dart';
import 'package:stride/features/activity/widgets/activity_replay_panel.dart';
import 'package:stride/features/activity/widgets/activity_route_charts.dart';
import 'package:stride/features/activity/widgets/activity_route_map.dart';
import 'package:stride/l10n/app_localizations_en.dart';
import 'package:stride/shared/adaptive/adaptive.dart';

import '../../../helpers/device_locale.dart';
import '../../../helpers/fake_share_service.dart';

final _l10n = AppLocalizationsEn();

LocalActivityRecord _record({
  String id = 'rec-1',
  LocalActivityUploadStatus status = LocalActivityUploadStatus.uploaded,
  String? serverActivityId = 'server-1',
}) {
  return LocalActivityRecord(
    id: id,
    activityType: ActivityType.run,
    startedAt: DateTime.utc(2024, 1, 1, 8),
    endedAt: DateTime.utc(2024, 1, 1, 9),
    elapsedDurationSeconds: 120,
    distanceMeters: 2000,
    averageSpeedMetersPerSecond: 3,
    pointCount: 3,
    activityFileName: '$id.gpx',
    uploadStatus: status,
    serverActivityId: serverActivityId,
    createdAt: DateTime.utc(2024, 1, 1),
    updatedAt: DateTime.utc(2024, 1, 1),
  );
}

Map<String, dynamic> _streamsJson({
  bool withElevation = true,
  bool withHr = true,
}) {
  return {
    'offsets_ms': [0, 60000, 120000],
    'latitude': [38.70, 38.71, 38.72],
    'longitude': [-9.1, -9.1, -9.1],
    'elevation': withElevation ? [10.0, 20.0, 30.0] : null,
    'heart_rate': withHr ? [120.0, 130.0, 140.0] : null,
    'speed': [3.0, 3.0, 3.0],
    'pace': [0.333, 0.333, 0.333],
    'distance': [0.0, 1000.0, 2000.0],
  };
}

void main() {
  setUp(() => useDeviceLocale(metricDeviceLocale));

  Future<void> pumpScreen(
    WidgetTester tester, {
    required LocalActivityRecord record,
    required _RouteController controller,
    ActivityStreamsService? streamsService,
  }) async {
    await tester.binding.setSurfaceSize(const Size(390, 3000));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    await tester.pumpWidget(
      AdaptiveApp(
        title: 'Test',
        home: ActivityDetailsScreen(
          urlLauncher: const UrlLauncherService(),
          recordId: record.id,
          controller: controller,
          tileServerUrlProvider: () async =>
              'https://tile.example/{z}/{x}/{y}.png',
          activityStreamsService: streamsService,
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 100));
  }

  testWidgets('fetches bounded streams and laps for an uploaded record', (
    tester,
  ) async {
    final record = _record();
    final controller = _RouteController(record: record);
    addTearDown(controller.dispose);
    final endpoints = <String>[];
    final service = ActivityStreamsService(
      fetchJson:
          (
            endpoint, {
            required failureCode,
            expectedOrigin,
            expectedProfileId,
          }) async {
            endpoints.add(endpoint);
            if (endpoint.contains('/streams')) {
              return _streamsJson();
            }
            return {
              'items': [
                {
                  'id': 'lap-1',
                  'total_distance': 1000.0,
                  'total_elapsed_time': 60.0,
                  'avg_heart_rate': 125,
                },
                {
                  'id': 'lap-2',
                  'total_distance': 1000.0,
                  'total_elapsed_time': 60.0,
                  'avg_heart_rate': 135,
                },
              ],
              'next': null,
            };
          },
    );

    await pumpScreen(
      tester,
      record: record,
      controller: controller,
      streamsService: service,
    );

    expect(endpoints.where((endpoint) => endpoint.contains('/streams')), [
      endsWith('/activities/server-1/streams?max_points=2000'),
    ]);
    expect(endpoints.where((endpoint) => endpoint.contains('/laps')), [
      endsWith('/activities/server-1/laps?num_records=200&page_number=1'),
    ]);
    expect(controller.routeCalls, 0);
    expect(find.byType(ActivityRouteMap), findsOneWidget);
    expect(find.byType(ActivityReplayPanel), findsOneWidget);
    expect(find.byType(ActivityElevationChart), findsOneWidget);
    expect(find.byType(ActivitySplitsChart), findsOneWidget);
  });

  testWidgets('respects privacy-null channels returned by the streams API', (
    tester,
  ) async {
    final record = _record();
    final controller = _RouteController(record: record);
    addTearDown(controller.dispose);
    final service = ActivityStreamsService(
      fetchJson:
          (
            endpoint, {
            required failureCode,
            expectedOrigin,
            expectedProfileId,
          }) async {
            if (endpoint.contains('/streams')) {
              return _streamsJson(withElevation: false, withHr: false);
            }
            return {'items': <Object?>[], 'next': null};
          },
    );
    await pumpScreen(
      tester,
      record: record,
      controller: controller,
      streamsService: service,
    );
    expect(find.byType(ActivityReplayPanel), findsOneWidget);
    expect(find.byType(ActivityElevationChart), findsNothing);
    expect(find.text(_l10n.activityReplayHeartRate), findsNothing);
    expect(find.text(_l10n.activityReplayElevation), findsNothing);
  });

  testWidgets('falls back to the local GPX route when remote fetch fails', (
    tester,
  ) async {
    final record = _record();
    final controller = _RouteController(
      record: record,
      route: const GpxRoute(
        segments: [
          [LatLng(38.70, -9.1), LatLng(38.71, -9.1), LatLng(38.72, -9.1)],
        ],
      ),
    );
    addTearDown(controller.dispose);
    final service = ActivityStreamsService(
      fetchJson: (
        endpoint, {
        required failureCode,
        expectedOrigin,
        expectedProfileId,
      }) async => throw const AppException(AppErrorCode.networkUnavailable),
    );
    await pumpScreen(
      tester,
      record: record,
      controller: controller,
      streamsService: service,
    );
    expect(controller.routeCalls, 1);
    expect(find.byType(ActivityRouteMap), findsOneWidget);
    expect(find.byType(ActivityReplayPanel), findsOneWidget);
  });

  testWidgets('local fallback uses stored manual laps for splits and seeks', (
    tester,
  ) async {
    final start = DateTime.utc(2024, 1, 1, 8);
    GpxTrackPoint point(int minutes, double latitude) => GpxTrackPoint(
      latitude: latitude,
      longitude: -9.1,
      time: start.add(Duration(minutes: minutes)),
    );
    final record = _record();
    final controller = _RouteController(
      record: record,
      route: GpxRoute(
        segments: const [
          [
            LatLng(38.700, -9.1),
            LatLng(38.709, -9.1),
            LatLng(38.718, -9.1),
            LatLng(38.727, -9.1),
          ],
        ],
        trackSegments: [
          [
            point(0, 38.700),
            point(4, 38.709),
            point(8, 38.718),
            point(13, 38.727),
          ],
        ],
      ),
      laps: [
        RecordingLap(
          number: 1,
          startedAt: start,
          durationSeconds: 480,
          distanceMeters: 2001.5115070349352,
        ),
        RecordingLap(
          number: 2,
          startedAt: start.add(const Duration(minutes: 8)),
          durationSeconds: 300,
          distanceMeters: 1000.7557535174676,
        ),
      ],
    );
    addTearDown(controller.dispose);
    final service = ActivityStreamsService(
      fetchJson: (
        endpoint, {
        required failureCode,
        expectedOrigin,
        expectedProfileId,
      }) async => throw const AppException(AppErrorCode.networkUnavailable),
    );
    await pumpScreen(
      tester,
      record: record,
      controller: controller,
      streamsService: service,
    );

    final panel = tester.widget<ActivityReplayPanel>(
      find.byType(ActivityReplayPanel),
    );
    expect(panel.route.splits.map((split) => split.elapsedSeconds), [480, 780]);
    expect(
      tester
          .widget<ActivityDetailsLaps>(find.byType(ActivityDetailsLaps))
          .activeLapNumber,
      isNull,
    );

    await tester.tap(find.text(_l10n.activityLapNumber(2)));
    await tester.pump();

    final replayState = tester.state<ActivityReplayPanelState>(
      find.byType(ActivityReplayPanel),
    );
    expect(replayState.displayElapsedMs, 780000);
    expect(
      tester
          .widget<ActivityDetailsLaps>(find.byType(ActivityDetailsLaps))
          .activeLapNumber,
      2,
    );
    expect(
      tester
          .widget<ActivityRouteMap>(find.byType(ActivityRouteMap))
          .selectedSplitIndex,
      2,
    );
  });

  testWidgets('remote streams use stored manual laps for splits and seeks', (
    tester,
  ) async {
    final start = DateTime.utc(2024, 1, 1, 8);
    final record = _record();
    final controller = _RouteController(
      record: record,
      laps: [
        RecordingLap(
          number: 1,
          startedAt: start,
          durationSeconds: 60,
          distanceMeters: 1000,
        ),
        RecordingLap(
          number: 2,
          startedAt: start.add(const Duration(minutes: 1)),
          durationSeconds: 60,
          distanceMeters: 1000,
        ),
      ],
    );
    addTearDown(controller.dispose);
    final service = ActivityStreamsService(
      fetchJson:
          (
            endpoint, {
            required failureCode,
            expectedOrigin,
            expectedProfileId,
          }) async {
            if (endpoint.contains('/streams')) {
              return _streamsJson();
            }
            return {
              'items': [
                for (var index = 1; index <= 4; index++)
                  {
                    'id': 'server-lap-$index',
                    'total_distance': 500.0,
                    'total_elapsed_time': 30.0,
                  },
              ],
              'next': null,
            };
          },
    );
    await pumpScreen(
      tester,
      record: record,
      controller: controller,
      streamsService: service,
    );

    final panel = tester.widget<ActivityReplayPanel>(
      find.byType(ActivityReplayPanel),
    );
    expect(panel.route.splits.map((split) => split.index), [1, 2]);
    expect(panel.route.splits.map((split) => split.elapsedSeconds), [60, 120]);

    await tester.tap(find.text(_l10n.activityLapNumber(2)));
    await tester.pump();

    final replayState = tester.state<ActivityReplayPanelState>(
      find.byType(ActivityReplayPanel),
    );
    expect(replayState.displayElapsedMs, 120000);
    expect(
      tester
          .widget<ActivityDetailsLaps>(find.byType(ActivityDetailsLaps))
          .activeLapNumber,
      2,
    );
    expect(
      tester
          .widget<ActivityRouteMap>(find.byType(ActivityRouteMap))
          .selectedSplitIndex,
      2,
    );
  });

  testWidgets('map, chart and split selection seek the same playhead', (
    tester,
  ) async {
    final record = _record();
    final controller = _RouteController(record: record);
    addTearDown(controller.dispose);
    final service = ActivityStreamsService(
      fetchJson:
          (
            endpoint, {
            required failureCode,
            expectedOrigin,
            expectedProfileId,
          }) async {
            if (endpoint.contains('/streams')) {
              return _streamsJson();
            }
            return {
              'items': [
                {
                  'id': 'lap-1',
                  'total_distance': 1000.0,
                  'total_elapsed_time': 60.0,
                },
                {
                  'id': 'lap-2',
                  'total_distance': 1000.0,
                  'total_elapsed_time': 60.0,
                },
              ],
              'next': null,
            };
          },
    );
    await pumpScreen(
      tester,
      record: record,
      controller: controller,
      streamsService: service,
    );
    final replayState = tester.state<ActivityReplayPanelState>(
      find.byType(ActivityReplayPanel),
    );
    final map = tester.widget<ActivityRouteMap>(find.byType(ActivityRouteMap));
    map.onActivateSample!(1);
    await tester.pump();
    expect(replayState.displayElapsedMs, 60000);
    var elevation = tester.widget<ActivityElevationChart>(
      find.byType(ActivityElevationChart),
    );
    expect(elevation.selectedX, closeTo(1.0, 1e-6));
    expect(
      tester
          .widget<ActivityRouteMap>(find.byType(ActivityRouteMap))
          .selectedSampleIndex,
      1,
    );

    final chartRect = tester.getRect(
      find.byKey(const ValueKey('activityElevationChart')),
    );
    await tester.tapAt(Offset(chartRect.right - 12, chartRect.center.dy));
    await tester.pump();
    expect(replayState.displayElapsedMs, 120000);
    expect(
      tester
          .widget<ActivityRouteMap>(find.byType(ActivityRouteMap))
          .selectedSampleIndex,
      2,
    );

    final splits = tester.widget<ActivitySplitsChart>(
      find.byType(ActivitySplitsChart),
    );
    splits.onSelectSplit(0);
    await tester.pump();
    expect(replayState.displayElapsedMs, 60000);
    expect(
      tester
          .widget<ActivityRouteMap>(find.byType(ActivityRouteMap))
          .selectedSplitIndex,
      1,
    );

    replayState.seekToElapsed(120000);
    await tester.pump();
    elevation = tester.widget<ActivityElevationChart>(
      find.byType(ActivityElevationChart),
    );
    expect(elevation.selectedX, closeTo(2.0, 1e-6));
    await tester.pumpWidget(const SizedBox.shrink());
  });
}

class _RouteController extends LocalActivityHistoryController {
  _RouteController({required this.record, this.route, this.laps = const []})
    : super(
        activeConnectionProfile: () async => null,
        accountChanges: ChangeNotifier(),
        repository: LocalActivityRepository(
          supportDirectoryProvider: () async => throw StateError('unused'),
        ),
        uploadService: ActivityUploadService(),
        shareService: FakeShareService(),
      );

  final LocalActivityRecord record;
  final GpxRoute? route;
  final List<RecordingLap> laps;
  int routeCalls = 0;

  @override
  bool get isLoading => false;

  @override
  LocalActivityRecord? recordById(String id) => id == record.id ? record : null;

  @override
  Future<bool> hasActivityFile(LocalActivityRecord record) async => false;

  @override
  Future<GpxRoute?> loadRoute(LocalActivityRecord record) async {
    routeCalls += 1;
    return route;
  }

  @override
  Future<List<RecordingLap>> loadLaps(LocalActivityRecord record) async => laps;

  @override
  Future<void> load() async {}
}
