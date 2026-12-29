import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/l10n/app_localizations_en.dart';

ActivityRouteModel _replayRoute() {
  return const ActivityRouteModel(
    samples: [
      RouteSample(
        lat: 0,
        lng: 0,
        offsetMs: 0,
        distance: 0,
        chartDistance: 0,
        elevation: 10,
        speed: 5,
        pace: 0.2,
        heartRate: 100,
      ),
      RouteSample(
        lat: 1,
        lng: 2,
        offsetMs: 10000,
        distance: 1000,
        chartDistance: 1000,
        elevation: 20,
        speed: 6,
        pace: 0.15,
        heartRate: 120,
      ),
      RouteSample(
        lat: 2,
        lng: 4,
        offsetMs: 20000,
        distance: 2000,
        chartDistance: 2000,
        elevation: 30,
        speed: 7,
        pace: 0.1,
        heartRate: 140,
      ),
    ],
    breaks: [0],
    splits: [
      RouteSplit(
        index: 1,
        sampleIndex: 1,
        point: LatLng(1, 2),
        distance: 1000,
        elapsedSeconds: 10,
        pace: 0.2,
        speed: 5,
        hr: 110,
      ),
      RouteSplit(
        index: 2,
        sampleIndex: 2,
        point: LatLng(2, 4),
        distance: 2000,
        elapsedSeconds: 20,
        pace: 0.2,
        speed: 5,
        hr: 130,
      ),
    ],
    gradients: {},
  );
}

void main() {
  final labels = UnitLabels.of(AppLocalizationsEn());
  final formatter = ActivityStatsFormatter(labels: labels);
  final l10n = AppLocalizationsEn();

  group('replay interpolation and state machine', () {
    test('interpolates position and visible channels', () {
      final located = locateReplaySample(
        _replayRoute().samples,
        5000,
        breaks: const [0],
      )!;
      expect(located.index, 0);
      expect(located.nextIndex, 1);
      expect(located.ratio, closeTo(0.5, 1e-6));
      expect(located.lat, closeTo(0.5, 1e-6));
      expect(located.lng, closeTo(1, 1e-6));
      expect(located.distance, closeTo(500, 1e-6));
      expect(located.elevation, closeTo(15, 1e-6));
      expect(located.heartRate, closeTo(110, 1e-6));
      expect(located.speed, closeTo(5.5, 1e-6));
    });

    test('keeps hidden channels null and clamps outside timeline', () {
      final route = _replayRoute();
      final hiddenSamples = [
        for (final sample in route.samples)
          RouteSample(
            lat: sample.lat,
            lng: sample.lng,
            offsetMs: sample.offsetMs,
            distance: null,
            chartDistance: null,
            elevation: null,
            speed: sample.speed,
            pace: sample.pace,
            heartRate: null,
          ),
      ];
      final located = locateReplaySample(hiddenSamples, 5000)!;
      expect(located.elevation, isNull);
      expect(located.heartRate, isNull);
      expect(located.distance, isNull);
      expect(locateReplaySample(route.samples, -500)!.lat, 0);
      expect(locateReplaySample(route.samples, 99000)!.lat, 2);
    });

    test('holds previous position across a pause break', () {
      final located = locateReplaySample(
        _replayRoute().samples,
        9000,
        breaks: const [0, 1],
      )!;
      expect(located.lat, 0);
      expect(located.lng, 0);
      expect(located.ratio, 0);
    });

    test('plays, pauses, advances by speed and stops at the end', () {
      final base = createReplayState(20000);
      final playing = playReplay(base);
      expect(playing.playing, isTrue);
      expect(pauseReplay(playing).playing, isFalse);
      expect(playReplay(base.copyWith(elapsedMs: 20000)).elapsedMs, 0);

      final fast = setReplaySpeed(playReplay(base), 4);
      final advanced = advanceReplay(fast, 1000);
      expect(advanced.elapsedMs, 4000);
      expect(advanced.playing, isTrue);
      final finished = advanceReplay(advanced.copyWith(elapsedMs: 18000), 1000);
      expect(finished.elapsedMs, 20000);
      expect(finished.playing, isFalse);
      expect(advanceReplay(base, 1000).elapsedMs, 0);
    });

    test('seeks within bounds and jumps to a split', () {
      final base = createReplayState(20000);
      expect(seekReplay(base, 5000).elapsedMs, 5000);
      expect(seekReplay(base, -1).elapsedMs, 0);
      expect(seekReplay(base, 99000).elapsedMs, 20000);
      expect(seekReplay(base, double.nan).elapsedMs, 0);
      final route = _replayRoute();
      expect(jumpReplayToSplit(base, route.splits[1]).elapsedMs, 20000);
    });
  });

  group('replay geometry and sync helpers', () {
    test('splits route into travelled and remaining runs', () {
      final geometryFor = prepareReplayGeometry(_replayRoute());
      final atStart = geometryFor(0);
      expect(atStart.travelled, isEmpty);
      expect(atStart.remaining, hasLength(1));
      expect(atStart.remaining.single, hasLength(3));

      final mid = geometryFor(5000);
      expect(mid.travelled, hasLength(1));
      expect(mid.travelled.single.last.latitude, closeTo(0.5, 1e-6));
      expect(mid.travelled.single.last.longitude, closeTo(1, 1e-6));
      expect(mid.remaining, hasLength(1));
      expect(mid.remaining.single.first.latitude, closeTo(0.5, 1e-6));
      expect(mid.remaining.single, hasLength(3));

      final atEnd = geometryFor(20000);
      expect(atEnd.travelled, hasLength(1));
      expect(atEnd.travelled.single, hasLength(3));
      expect(atEnd.remaining, isEmpty);
    });

    test('keeps later pause-separated segments wholly remaining', () {
      final route = _replayRoute();
      final extended = ActivityRouteModel(
        samples: [
          ...route.samples,
          const RouteSample(
            lat: 3,
            lng: 6,
            offsetMs: 30000,
            distance: 3000,
            chartDistance: 3000,
            elevation: 40,
            speed: 8,
            pace: 0.1,
            heartRate: 150,
          ),
        ],
        breaks: const [0, 2],
        splits: route.splits,
        gradients: const {},
      );
      final geometry = prepareReplayGeometry(extended)(5000);
      expect(geometry.travelled, hasLength(1));
      expect(geometry.remaining, hasLength(2));
      expect(geometry.remaining[1].first.latitude, 2);
    });

    test('finds current split, chart x and nearest chart sample', () {
      final route = _replayRoute();
      expect(currentSplitIndex(route, 0), 0);
      expect(currentSplitIndex(route, 10000), 0);
      expect(currentSplitIndex(route, 10001), 1);
      expect(currentSplitIndex(route, 20000), 1);
      expect(
        currentSplitIndex(
          const ActivityRouteModel(
            samples: [],
            breaks: [],
            splits: [],
            gradients: {},
          ),
          1000,
        ),
        isNull,
      );
      expect(
        replayChartX(
          route,
          5000,
          RouteChartBasis.time,
          ActivityType.run,
          formatter.system,
        ),
        closeTo(5 / 60, 1e-6),
      );
      expect(
        replayChartX(
          route,
          5000,
          RouteChartBasis.distance,
          ActivityType.run,
          formatter.system,
        ),
        closeTo(0.5, 1e-6),
      );
      expect(
        chartXForSplit(
          route,
          0,
          RouteChartBasis.distance,
          ActivityType.run,
          formatter.system,
        ),
        closeTo(1, 1e-6),
      );
      expect(
        chartXForSplit(
          route,
          0,
          RouteChartBasis.time,
          ActivityType.run,
          formatter.system,
        ),
        closeTo(10 / 60, 1e-6),
      );
      expect(
        chartXForSplit(
          route,
          null,
          RouteChartBasis.time,
          ActivityType.run,
          formatter.system,
        ),
        isNull,
      );
      expect(
        nearestSampleForChartX(
          route,
          1.4,
          RouteChartBasis.distance,
          ActivityType.run,
          formatter.system,
        ),
        1,
      );
    });

    test('builds HUD rows for visible fields and omits hidden ones', () {
      final located = locateReplaySample(
        _replayRoute().samples,
        5000,
        breaks: const [0],
      )!;
      final visible = buildReplayHudRows(
        located,
        activityType: ActivityType.run,
        formatter: formatter,
        l10n: l10n,
        locale: 'en',
      );
      expect(visible.map((row) => row.label), [
        l10n.activityReplayElapsed,
        l10n.activityReplayDistance,
        l10n.activityReplayPace,
        l10n.activityReplayElevation,
        l10n.activityReplayHeartRate,
      ]);
      expect(visible.first.value, '0:05');

      final hiddenSamples = [
        for (final sample in _replayRoute().samples)
          RouteSample(
            lat: sample.lat,
            lng: sample.lng,
            offsetMs: sample.offsetMs,
            distance: sample.distance,
            chartDistance: sample.chartDistance,
            elevation: null,
            speed: sample.speed,
            pace: null,
            heartRate: null,
          ),
      ];
      final hiddenLocated = locateReplaySample(hiddenSamples, 5000)!;
      final hidden = buildReplayHudRows(
        hiddenLocated,
        activityType: ActivityType.run,
        formatter: formatter,
        l10n: l10n,
        locale: 'en',
      );
      expect(hidden.map((row) => row.label), [
        l10n.activityReplayElapsed,
        l10n.activityReplayDistance,
      ]);

      final cycling = buildReplayHudRows(
        located,
        activityType: ActivityType.ride,
        formatter: formatter,
        l10n: l10n,
        locale: 'en',
      );
      expect(
        cycling.map((row) => row.label),
        contains(l10n.activityReplaySpeed),
      );
      expect(
        cycling.map((row) => row.label),
        isNot(contains(l10n.activityReplayPace)),
      );
    });

    test('compares route content structurally for replay resets', () {
      final base = _replayRoute();
      final copy = _replayRoute();
      expect(sameReplayRouteContent(base, copy), isTrue);
      final changed = ActivityRouteModel(
        samples: [
          ...base.samples.sublist(0, 2),
          RouteSample(
            lat: base.samples[2].lat + 0.5,
            lng: base.samples[2].lng,
            offsetMs: base.samples[2].offsetMs,
          ),
        ],
        breaks: base.breaks,
        splits: base.splits,
        gradients: const {},
      );
      expect(sameReplayRouteContent(base, changed), isFalse);
      expect(sameReplayRouteContent(base, null), isFalse);
      expect(sameReplayRouteContent(null, null), isTrue);
    });
  });
}
