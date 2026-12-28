import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/core/theme/app_theme_tokens.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/features/activity/widgets/activity_route_charts.dart';
import 'package:stride/l10n/app_localizations_en.dart';

ActivityStreams _routeStreams({
  List<int> offsetsMs = const [0, 900000, 1800000],
  List<double?>? latitude = const [38.7, 38.71, 38.72],
  List<double?>? longitude = const [-9.1, -9.1, -9.1],
  List<double?>? elevation = const [100, 120, 140],
  List<double?>? heartRate = const [120, 140, 160],
  List<double?>? speed = const [3, 3.2, 3.4],
  List<double?>? pace = const [0.333, 0.3125, 0.294],
  List<double?>? distance = const [0, 1500, 3000],
}) {
  return ActivityStreams(
    offsetsMs: offsetsMs,
    latitude: latitude,
    longitude: longitude,
    elevation: elevation,
    heartRate: heartRate,
    speed: speed,
    pace: pace,
    distance: distance,
  );
}

void main() {
  final formatter = ActivityStatsFormatter(
    labels: UnitLabels.of(AppLocalizationsEn()),
    system: MeasurementSystem.metric,
  );
  final l10n = AppLocalizationsEn();

  ActivityRouteModel build(
    ActivityStreams streams, {
    ActivityType type = ActivityType.run,
    List<ActivityLap>? laps,
    ActivityMapPrivacy privacy = ActivityMapPrivacy.allVisible,
    bool isOwner = true,
  }) {
    return buildActivityRouteModel(
      streams: streams,
      activityType: type,
      laps: laps,
      units: MeasurementSystem.metric,
      privacy: privacy,
      isOwner: isOwner,
      formatter: formatter,
      locale: 'en',
    );
  }

  group('buildActivityRouteModel', () {
    test('builds samples, automatic splits and gradients', () {
      final route = build(_routeStreams());
      expect(route.samples, hasLength(3));
      expect(route.samples[1].distance, 1500);
      expect(route.samples[1].elevation, 120);
      expect(route.samples[1].heartRate, 140);
      expect(route.splits.map((split) => split.index), [1, 2, 3]);
      expect(route.splits[0].distance, 1000);
      expect(route.splits[2].distance, 3000);
      expect(route.splits[0].pace, closeTo(0.6, 1e-6));
      expect(route.gradients[RouteGradientMetric.pace]!.unit, 'min/km');
      expect(route.gradients[RouteGradientMetric.hr]!.unit, 'bpm');
      expect(
        route.gradients[RouteGradientMetric.pace]!.bins.length,
        lessThanOrEqualTo(routeGradientBinCount),
      );
    });

    test('prefers server laps and accumulates rest laps', () {
      final laps = [
        const ActivityLap(
          id: 'lap-1',
          totalDistance: 1000,
          totalElapsedTime: 300,
          enhancedAvgPace: 0.3,
          enhancedAvgSpeed: 3.33,
          avgHeartRate: 150,
        ),
        const ActivityLap(
          id: 'rest',
          totalElapsedTime: 60,
          intensity: 'rest',
          avgHeartRate: 100,
        ),
        const ActivityLap(
          id: 'lap-2',
          totalDistance: 1000,
          totalElapsedTime: 300,
          enhancedAvgPace: 0.28,
          enhancedAvgSpeed: 3.57,
          avgHeartRate: 155,
        ),
      ];
      final route = build(
        _routeStreams(
          offsetsMs: const [0, 300000, 660000],
          distance: const [0, 1000, 2000],
        ),
        laps: laps,
      );
      expect(route.splits.map((split) => split.elapsedSeconds), [300, 660]);
      expect(route.splits[0].pace, closeTo(0.3, 1e-6));
      expect(route.splits[0].hr, 150);
      expect(route.splits[1].distance, 2000);

      final restRoute = build(
        _routeStreams(
          offsetsMs: const [0, 300000, 600000],
          distance: const [0, 500, 1000],
        ),
        laps: const [
          ActivityLap(
            totalDistance: 500,
            totalElapsedTime: 300,
            enhancedAvgPace: 0.6,
            enhancedAvgSpeed: 3,
            avgHeartRate: 110,
            intensity: 'rest',
          ),
        ],
      );
      expect(restRoute.splits.single.pace, isNull);
      expect(restRoute.splits.single.speed, isNull);
      expect(restRoute.splits.single.distance, 500);
    });

    test('derives fallback split metrics and locates splits by time', () {
      final route = build(
        _routeStreams(
          offsetsMs: const [0, 300000, 600000],
          distance: const [0, 1000, 2000],
        ),
        laps: const [
          ActivityLap(
            totalDistance: 1000,
            totalElapsedTime: 300,
            avgHeartRate: 150,
          ),
        ],
      );
      expect(route.splits.single.speed, closeTo(1000 / 300, 1e-6));
      expect(route.splits.single.pace, closeTo(0.3, 1e-6));

      final hiddenDistance = build(
        _routeStreams(
          offsetsMs: const [0, 300000, 660000],
          distance: const [0, 1000, 2000],
        ),
        laps: const [
          ActivityLap(totalDistance: 1000, totalElapsedTime: 300),
          ActivityLap(
            totalDistance: 0,
            totalElapsedTime: 60,
            intensity: 'rest',
          ),
          ActivityLap(totalDistance: 1000, totalElapsedTime: 300),
        ],
        privacy: const ActivityMapPrivacy(hidePace: true),
        isOwner: false,
      );
      expect(hiddenDistance.samples.every((s) => s.distance == null), isTrue);
      expect(hiddenDistance.splits[1].elapsedSeconds, 660);
      expect(hiddenDistance.splits[1].point, const LatLng(38.72, -9.1));
    });

    test(
      'uses the stream timeline for lap split elapsed time across pauses',
      () {
        final route = build(
          _routeStreams(
            offsetsMs: const [0, 300000, 360000, 660000],
            latitude: const [38.7, 38.71, 38.71, 38.72],
            longitude: const [-9.1, -9.1, -9.1, -9.1],
            distance: const [0, 1000, 1000, 2000],
          ),
          laps: const [
            ActivityLap(
              id: 'lap-1',
              totalDistance: 1000,
              totalElapsedTime: 300,
            ),
            ActivityLap(
              id: 'lap-2',
              totalDistance: 1000,
              totalElapsedTime: 300,
            ),
          ],
        );
        expect(route.splits.map((split) => split.elapsedSeconds), [300, 660]);
        expect(route.splits[1].point, const LatLng(38.72, -9.1));
      },
    );

    test('preserves manual lap numbers when a lap is skipped', () {
      final route = build(
        _routeStreams(
          offsetsMs: const [0, 300000, 600000],
          distance: const [0, 1000, 2000],
        ),
        laps: const [
          ActivityLap(
            id: 'lap-1',
            totalDistance: 0,
            totalElapsedTime: 0,
          ),
          ActivityLap(
            id: 'lap-2',
            totalDistance: 1000,
            totalElapsedTime: 300,
          ),
          ActivityLap(
            id: 'lap-3',
            totalDistance: 1000,
            totalElapsedTime: 300,
          ),
        ],
      );
      expect(route.splits.map((split) => split.index), [2, 3]);
      expect(route.splits.map((split) => split.elapsedSeconds), [300, 600]);
    });

    test(
      'keeps server lap split numbers sequential when ids are not numbers',
      () {
        final route = build(
          _routeStreams(
            offsetsMs: const [0, 300000, 600000],
            distance: const [0, 1000, 2000],
          ),
          laps: const [
            ActivityLap(
              id: 'lap-a',
              totalDistance: 1000,
              totalElapsedTime: 300,
            ),
            ActivityLap(
              id: 'lap-b',
              totalDistance: 1000,
              totalElapsedTime: 300,
            ),
          ],
        );
        expect(route.splits.map((split) => split.index), [1, 2]);
      },
    );

    test('hides split distance from tooltips and distance chart geometry', () {
      for (final privacy in const [
        ActivityMapPrivacy(hidePace: true),
        ActivityMapPrivacy(hideSpeed: true),
      ]) {
        final route = build(
          _routeStreams(
            offsetsMs: const [0, 300000, 600000],
            distance: const [0, 1000, 2000],
          ),
          laps: const [
            ActivityLap(
              id: 'lap-1',
              totalDistance: 1000,
              totalElapsedTime: 300,
            ),
          ],
          privacy: privacy,
          isOwner: false,
        );
        expect(route.splits, hasLength(1));
        expect(route.splits.single.distance, isNull);
        expect(
          chartXForSplit(
            route,
            0,
            RouteChartBasis.distance,
            ActivityType.run,
            MeasurementSystem.metric,
          ),
          isNull,
        );
        expect(
          chartXForSplit(
            route,
            0,
            RouteChartBasis.time,
            ActivityType.run,
            MeasurementSystem.metric,
          ),
          closeTo(5, 1e-6),
        );
        final rows = buildSplitTooltipRows(
          route.splits.single,
          activityType: ActivityType.run,
          formatter: formatter,
          l10n: l10n,
          locale: 'en',
        );
        expect(
          rows.map((row) => row.label),
          isNot(contains(l10n.activityMapTooltipDistance)),
        );
        expect(
          rows.map((row) => row.label),
          contains(l10n.activityMapTooltipElapsed),
        );
      }
    });

    test('includes a full split at the finish but no partial split', () {
      final exact = build(
        _routeStreams(
          offsetsMs: const [0, 600000, 1200000],
          distance: const [0, 500, 1000],
        ),
      );
      expect(exact.splits.map((split) => split.distance), [1000]);
      final below = build(
        _routeStreams(
          offsetsMs: const [0, 600000, 1200000],
          distance: const [0, 500, 999],
        ),
      );
      expect(below.splits, isEmpty);
    });

    test('hides privacy-restricted channels, splits and map completely', () {
      final restricted = build(
        _routeStreams(),
        privacy: const ActivityMapPrivacy(
          hideHr: true,
          hideElevation: true,
          hidePace: true,
          hideSpeed: true,
          hideLaps: true,
        ),
        isOwner: false,
      );
      expect(restricted.samples.every((s) => s.heartRate == null), isTrue);
      expect(restricted.samples.every((s) => s.elevation == null), isTrue);
      expect(restricted.samples.every((s) => s.pace == null), isTrue);
      expect(restricted.samples.every((s) => s.speed == null), isTrue);
      expect(restricted.samples.every((s) => s.distance == null), isTrue);
      expect(restricted.samples.every((s) => s.chartDistance == null), isTrue);
      expect(restricted.hasChartDistance, isFalse);
      expect(restricted.gradients, isEmpty);
      expect(restricted.splits, isEmpty);

      final hiddenMap = build(
        _routeStreams(),
        privacy: const ActivityMapPrivacy(hideMap: true),
        isOwner: false,
      );
      expect(hiddenMap.isEmpty, isTrue);

      // Owners bypass every privacy switch.
      final owner = build(
        _routeStreams(),
        privacy: const ActivityMapPrivacy(hideMap: true, hideHr: true),
      );
      expect(owner.isEmpty, isFalse);
      expect(owner.samples.first.heartRate, 120);
    });

    test(
      'breaks the route at time gaps and starts gradient runs per break',
      () {
        final route = build(
          _routeStreams(
            offsetsMs: const [0, 1000, 120000, 121000],
            latitude: const [38.7, 38.7001, 38.701, 38.7011],
            longitude: const [-9.1, -9.1, -9.1, -9.1],
            distance: const [0, 10, 100, 110],
            heartRate: const [110, 120, 150, 160],
            elevation: const [100, 101, 102, 103],
          ),
        );
        expect(route.breaks, [0, 2]);
        final gradient = route.gradients[RouteGradientMetric.hr]!;
        expect(gradient.segments.length, greaterThanOrEqualTo(2));
        expect(
          gradient.segments.every((segment) => segment.points.length >= 2),
          isTrue,
        );
        expect(gradient.segments[1].points.first, const LatLng(38.701, -9.1));
      },
    );

    test('maps fastest pace to the hot end of the palette', () {
      final route = build(_routeStreams());
      final gradient = route.gradients[RouteGradientMetric.pace]!;
      expect(gradient.bins.first.max, lessThan(gradient.bins.last.min));
      expect(gradient.bins.first.color, AppThemeTokens.hr);
      expect(gradient.bins.last.color, AppThemeTokens.info);
    });

    test('maps high speed and heart rate to the hot end', () {
      final speed = build(
        _routeStreams(),
        type: ActivityType.ride,
      ).gradients[RouteGradientMetric.speed]!;
      expect(speed.bins.first.color, AppThemeTokens.info);
      expect(speed.bins.last.color, AppThemeTokens.hr);
      final hr = build(_routeStreams()).gradients[RouteGradientMetric.hr]!;
      expect(hr.bins.first.color, AppThemeTokens.info);
      expect(hr.bins.last.color, AppThemeTokens.hr);
    });

    test('tooltip rows omit hidden fields and format visible ones', () {
      final route = build(
        _routeStreams(),
        privacy: const ActivityMapPrivacy(hideHr: true),
        isOwner: false,
      );
      final rows = buildSampleTooltipRows(
        route.samples[1],
        activityType: ActivityType.run,
        formatter: formatter,
        l10n: l10n,
        locale: 'en',
      );
      expect(rows.map((row) => row.label), [
        l10n.activityMapTooltipDistance,
        l10n.activityMapTooltipElapsed,
        l10n.activityMapTooltipPace,
        l10n.activityMapTooltipSpeed,
        l10n.activityMapTooltipElevation,
      ]);
      expect(
        rows.any((row) => row.label == l10n.activityMapTooltipHr),
        isFalse,
      );
      final splitRows = buildSplitTooltipRows(
        route.splits.first,
        activityType: ActivityType.run,
        formatter: formatter,
        l10n: l10n,
        locale: 'en',
      );
      expect(
        splitRows.map((row) => row.label),
        contains(l10n.activityMapTooltipDistance),
      );
    });
  });

  group('route gradients, chevrons, splits chart and chart sync', () {
    test('computes direction chevrons along the route and caps the count', () {
      final route = build(
        _routeStreams(
          offsetsMs: [for (var i = 0; i < 200; i++) i * 1000],
          latitude: [for (var i = 0; i < 200; i++) 38.7 + i * 0.0001],
          longitude: [for (var i = 0; i < 200; i++) -9.1 + i * 0.0001],
          distance: [for (var i = 0; i < 200; i++) i * 15.0],
          elevation: null,
          heartRate: const [],
          speed: [for (var i = 0; i < 200; i++) 4.0],
          pace: [for (var i = 0; i < 200; i++) 0.25],
        ),
      );
      final chevrons = computeRouteChevrons(route, maxCount: 20);
      expect(chevrons, isNotEmpty);
      expect(chevrons.length, lessThanOrEqualTo(20));
      expect(
        chevrons.every(
          (chevron) =>
              chevron.bearingRadians >= 0 && chevron.bearingRadians < 6.2832,
        ),
        isTrue,
      );
    });

    test('builds splits chart data and hides it without visible metrics', () {
      final route = build(_routeStreams());
      final chart = buildSplitsChartData(
        route,
        activityType: ActivityType.run,
        formatter: formatter,
      );
      expect(chart, isNotNull);
      expect(chart!.usesPace, isTrue);
      expect(chart.bars, hasLength(route.splits.length));
      expect(chart.bars.first.value, isNotNull);

      final hidden = build(
        _routeStreams(),
        privacy: const ActivityMapPrivacy(hidePace: true),
        isOwner: false,
      );
      expect(
        buildSplitsChartData(
          hidden,
          activityType: ActivityType.run,
          formatter: formatter,
        ),
        isNull,
      );
    });

    test('maps samples and splits to chart x and back', () {
      final route = build(_routeStreams());
      expect(
        chartXForSample(
          route,
          1,
          RouteChartBasis.distance,
          ActivityType.run,
          MeasurementSystem.metric,
        ),
        closeTo(1.5, 1e-6),
      );
      expect(
        chartXForSample(
          route,
          1,
          RouteChartBasis.time,
          ActivityType.run,
          MeasurementSystem.metric,
        ),
        closeTo(15, 1e-6),
      );
      expect(
        nearestSampleForChartX(
          route,
          1.4,
          RouteChartBasis.distance,
          ActivityType.run,
          MeasurementSystem.metric,
        ),
        1,
      );
      expect(
        replayChartX(
          route,
          450000,
          RouteChartBasis.distance,
          ActivityType.run,
          MeasurementSystem.metric,
        ),
        closeTo(0.75, 1e-6),
      );
    });

    test('hides distance chart geometry when pace or speed is private', () {
      for (final privacy in const [
        ActivityMapPrivacy(hidePace: true),
        ActivityMapPrivacy(hideSpeed: true),
      ]) {
        final route = build(_routeStreams(), privacy: privacy, isOwner: false);
        expect(route.hasChartDistance, isFalse);
        expect(
          chartXForSample(
            route,
            1,
            RouteChartBasis.distance,
            ActivityType.run,
            MeasurementSystem.metric,
          ),
          isNull,
        );
        expect(
          replayChartX(
            route,
            450000,
            RouteChartBasis.distance,
            ActivityType.run,
            MeasurementSystem.metric,
          ),
          isNull,
        );
        expect(
          nearestSampleForChartX(
            route,
            1.5,
            RouteChartBasis.distance,
            ActivityType.run,
            MeasurementSystem.metric,
          ),
          isNull,
        );
        expect(
          buildElevationChartSeries(
            route,
            basis: RouteChartBasis.distance,
            activityType: ActivityType.run,
            units: MeasurementSystem.metric,
          ).isEmpty,
          isTrue,
        );
        expect(
          chartXForSample(
            route,
            1,
            RouteChartBasis.time,
            ActivityType.run,
            MeasurementSystem.metric,
          ),
          closeTo(15, 1e-6),
        );
        expect(
          buildElevationChartSeries(
            route,
            basis: RouteChartBasis.time,
            activityType: ActivityType.run,
            units: MeasurementSystem.metric,
          ).isEmpty,
          isFalse,
        );
      }
    });

    test('computes elevation chart series with breaks at missing values', () {
      final route = build(_routeStreams(elevation: const [100, null, 140]));
      final series = buildElevationChartSeries(
        route,
        basis: RouteChartBasis.distance,
        activityType: ActivityType.run,
        units: MeasurementSystem.metric,
      );
      expect(series.isEmpty, isTrue);
      final withTwo = build(_routeStreams(elevation: const [100, 120, null]));
      final series2 = buildElevationChartSeries(
        withTwo,
        basis: RouteChartBasis.distance,
        activityType: ActivityType.run,
        units: MeasurementSystem.metric,
      );
      expect(series2.isEmpty, isFalse);
      expect(series2.runs.single.length, 2);
    });
  });
}
