import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/features/activity/widgets/activity_replay_panel.dart';
import 'package:stride/l10n/app_localizations_en.dart';

import '../../../helpers/device_locale.dart';
import '../../../helpers/widget_test_app.dart';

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

class _PositionCall {
  const _PositionCall(this.point, this.follow, this.animate);

  final LatLng? point;
  final bool follow;
  final bool animate;
}

class _RecordingDriver implements ReplayMapDriver {
  final positions = <_PositionCall>[];
  final routes = <ReplayRouteGeometry?>[];
  int recenterCalls = 0;

  @override
  void setPosition(LatLng? point, {bool follow = true, bool animate = false}) {
    positions.add(_PositionCall(point, follow, animate));
  }

  @override
  void setRoute(ReplayRouteGeometry? route) => routes.add(route);

  @override
  void recenter() => recenterCalls += 1;
}

void main() {
  final l10n = AppLocalizationsEn();
  setUp(() => useDeviceLocale(metricDeviceLocale));

  Future<void> pumpPanel(
    WidgetTester tester, {
    required ActivityReplayPanel panel,
  }) async {
    await tester.pumpWidget(
      TestScaffoldApp(child: SingleChildScrollView(child: panel)),
    );
    await tester.pump();
  }

  testWidgets('stays idle on mount and exposes accessible controls', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    final handle = tester.ensureSemantics();
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: false,
      ),
    );
    expect(driver.positions, isEmpty);
    expect(driver.routes, isEmpty);
    expect(driver.recenterCalls, 0);
    expect(
      find.byKey(const ValueKey('activityReplayScrubber')),
      findsOneWidget,
    );
    expect(
      find.bySemanticsLabel(l10n.activityReplayHudSemanticsLabel),
      findsOneWidget,
    );
    expect(
      find.bySemanticsLabel(l10n.activityReplayControlsSemanticsLabel),
      findsOneWidget,
    );
    await expectLater(tester, meetsGuideline(androidTapTargetGuideline));
    await expectLater(tester, meetsGuideline(iOSTapTargetGuideline));
    await expectLater(tester, meetsGuideline(labeledTapTargetGuideline));
    handle.dispose();
  });

  testWidgets('drives the map on play, speed, pause, scrub and split jump', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    final playheads = <ReplayPlayhead>[];
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        onPlayhead: playheads.add,
        initialReducedMotion: false,
      ),
    );

    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    expect(driver.positions, isNotEmpty);
    expect(driver.positions.first.follow, isTrue);
    expect(driver.positions.first.point!.latitude, closeTo(0, 1e-6));
    expect(driver.routes, isNotEmpty);
    expect(driver.routes.first!.remaining, hasLength(1));
    expect(driver.routes.first!.travelled, isEmpty);
    expect(playheads.last.source, ReplaySeekSource.user);
    expect(find.text(l10n.activityReplayPause), findsOneWidget);

    await tester.pump(const Duration(seconds: 1));
    expect(driver.positions.last.point!.latitude, greaterThan(0));
    expect(playheads.last.elapsedMs, greaterThan(0));

    await tester.tap(find.text('2x'));
    await tester.pump();
    final before = driver.positions.last.point!.latitude;
    await tester.pump(const Duration(seconds: 1));
    expect(driver.positions.last.point!.latitude, greaterThan(before));

    await tester.tap(find.text(l10n.activityReplayPause));
    await tester.pump();
    final pausedCalls = driver.positions.length;
    await tester.pump(const Duration(seconds: 1));
    expect(driver.positions.length, pausedCalls);
    expect(find.text(l10n.activityReplayPlay), findsOneWidget);

    final slider = tester.widget<Slider>(
      find.byKey(const ValueKey('activityReplayScrubber')),
    );
    slider.onChanged!(12000);
    await tester.pump();
    expect(playheads.last.elapsedMs, 12000);
    expect(driver.positions.last.point!.latitude, closeTo(1.2, 1e-6));

    await tester.tap(find.text('Split 2'));
    await tester.pump();
    expect(playheads.last.elapsedMs, 20000);
    expect(driver.positions.last.point!.latitude, closeTo(2, 1e-6));
    expect(driver.routes.last!.travelled.single, hasLength(3));
    expect(driver.routes.last!.remaining, isEmpty);

    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('supports keyboard scrub and play toggling on the controls', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    final playheads = <ReplayPlayhead>[];
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        onPlayhead: playheads.add,
        initialReducedMotion: false,
      ),
    );
    final focus = tester.widget<Focus>(
      find.byKey(const ValueKey('activityReplayControlsFocus')),
    );
    focus.focusNode!.requestFocus();
    await tester.pump();

    await tester.sendKeyEvent(LogicalKeyboardKey.arrowRight);
    await tester.pump();
    expect(playheads.last.elapsedMs, 5000);
    await tester.sendKeyEvent(LogicalKeyboardKey.arrowLeft);
    await tester.pump();
    expect(playheads.last.elapsedMs, 0);
    await tester.sendKeyEvent(LogicalKeyboardKey.space);
    await tester.pump();
    expect(find.text(l10n.activityReplayPause), findsOneWidget);
    await tester.tap(find.text(l10n.activityReplayPause));
    await tester.pump();
  });

  testWidgets('throttles route geometry while updating position per frame', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    final samples = [
      for (var index = 0; index < 7200; index++)
        RouteSample(
          lat: index / 7200,
          lng: index / 3600,
          offsetMs: index * 1000,
          distance: index * 3.0,
          chartDistance: index * 3.0,
          elevation: 10,
          speed: 3,
          pace: 1 / 3,
          heartRate: 120,
        ),
    ];
    final route = ActivityRouteModel(
      samples: samples,
      breaks: const [0],
      splits: const [],
      gradients: const {},
    );
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'long',
        route: route,
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: false,
      ),
    );
    await tester.tap(find.text('8x'));
    await tester.pump();
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    for (var frame = 0; frame < 120; frame++) {
      await tester.pump(const Duration(milliseconds: 16));
    }
    expect(driver.positions.length, greaterThan(110));
    expect(driver.routes.length, lessThanOrEqualTo(25));
    expect(driver.routes.length * 4, lessThan(driver.positions.length));
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('flushes final geometry at the end and when pausing early', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: false,
      ),
    );
    await tester.tap(find.text('8x'));
    await tester.pump();
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.pump(const Duration(seconds: 3));
    expect(driver.routes.last!.travelled.single, hasLength(3));
    expect(driver.routes.last!.remaining, isEmpty);
    expect(find.text(l10n.activityReplayPlay), findsOneWidget);

    await tester.pumpWidget(
      TestScaffoldApp(
        child: SingleChildScrollView(
          child: ActivityReplayPanel(
            activityId: 'a2',
            route: _replayRoute(),
            activityType: ActivityType.run,
            driver: driver,
            initialReducedMotion: false,
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    await tester.tap(find.text(l10n.activityReplayPause));
    await tester.pump();
    final last = driver.routes.last!;
    expect(last.travelled, isNotEmpty);
    expect(last.travelled.single.last.latitude, greaterThan(0));
    expect(last.remaining, isNotEmpty);
    expect(
      last.remaining.single.first.latitude,
      closeTo(last.travelled.single.last.latitude, 1e-9),
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('steps the marker per sample under reduced motion', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: true,
      ),
    );
    expect(find.text(l10n.activityReplayReducedMotion), findsOneWidget);
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    expect(driver.positions.last.point!.latitude, 0);
    await tester.pump(const Duration(milliseconds: 500));
    expect(driver.positions.last.point!.latitude, 0);
    await tester.pump(const Duration(seconds: 10));
    expect(driver.positions.last.point!.latitude, closeTo(1, 1e-6));
    expect(driver.routes.length, lessThan(10));
    await tester.tap(find.text(l10n.activityReplayPause));
    await tester.pump();
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('pauses when the route ticker mode is disabled', (tester) async {
    final driver = _RecordingDriver();
    final panel = ActivityReplayPanel(
      activityId: 'a1',
      route: _replayRoute(),
      activityType: ActivityType.run,
      driver: driver,
      initialReducedMotion: false,
    );
    await tester.pumpWidget(
      TestScaffoldApp(
        child: SingleChildScrollView(
          child: TickerMode(enabled: true, child: panel),
        ),
      ),
    );
    await tester.pump();
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    expect(
      tester
          .state<ActivityReplayPanelState>(find.byType(ActivityReplayPanel))
          .isPlaying,
      isTrue,
    );
    await tester.pumpWidget(
      TestScaffoldApp(
        child: SingleChildScrollView(
          child: TickerMode(enabled: false, child: panel),
        ),
      ),
    );
    await tester.pump();
    expect(
      tester
          .state<ActivityReplayPanelState>(find.byType(ActivityReplayPanel))
          .isPlaying,
      isFalse,
    );
    expect(find.text(l10n.activityReplayPlay), findsOneWidget);
  });

  testWidgets('pauses when the app lifecycle leaves the foreground', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: false,
      ),
    );
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 16));
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await tester.pump();
    expect(find.text(l10n.activityReplayPlay), findsOneWidget);
    final calls = driver.positions.length;
    await tester.pump(const Duration(seconds: 1));
    expect(driver.positions.length, calls);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pump();
  });

  testWidgets('resets on route changes and disengages on dispose', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    final base = _replayRoute();
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: base,
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: false,
      ),
    );
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    final state = tester.state<ActivityReplayPanelState>(
      find.byType(ActivityReplayPanel),
    );
    expect(state.isPlaying, isTrue);
    final elapsedBefore = state.displayElapsedMs;
    expect(elapsedBefore, greaterThan(0));

    // Same content in a new model keeps playing.
    await tester.pumpWidget(
      TestScaffoldApp(
        child: SingleChildScrollView(
          child: ActivityReplayPanel(
            activityId: 'a1',
            route: _replayRoute(),
            activityType: ActivityType.run,
            driver: driver,
            initialReducedMotion: false,
          ),
        ),
      ),
    );
    await tester.pump();
    expect(state.isPlaying, isTrue);

    await tester.pumpWidget(
      TestScaffoldApp(
        child: SingleChildScrollView(
          child: ActivityReplayPanel(
            activityId: 'a1',
            route: const ActivityRouteModel(
              samples: [
                RouteSample(lat: 0, lng: 0, offsetMs: 0),
                RouteSample(lat: 2, lng: 4, offsetMs: 20000),
              ],
              breaks: [0],
              splits: [],
              gradients: {},
            ),
            activityType: ActivityType.run,
            driver: driver,
            initialReducedMotion: false,
          ),
        ),
      ),
    );
    await tester.pump();
    expect(state.isPlaying, isFalse);
    expect(state.displayElapsedMs, 0);
    expect(driver.routes.last != null, isTrue);

    await tester.pumpWidget(const SizedBox.shrink());
    expect(driver.routes.last, isNull);
    expect(driver.positions.last.point, isNull);
    expect(driver.recenterCalls, greaterThan(0));
  });

  testWidgets('synchronizes playhead when route content is replaced', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    final playheads = <ReplayPlayhead>[];
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        onPlayhead: playheads.add,
        initialReducedMotion: false,
      ),
    );
    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    expect(playheads.last.elapsedMs, greaterThan(0));

    await tester.pumpWidget(
      TestScaffoldApp(
        child: SingleChildScrollView(
          child: ActivityReplayPanel(
            activityId: 'a1',
            route: const ActivityRouteModel(
              samples: [
                RouteSample(
                  lat: 5,
                  lng: 6,
                  offsetMs: 0,
                  distance: 0,
                  chartDistance: 0,
                ),
                RouteSample(
                  lat: 7,
                  lng: 8,
                  offsetMs: 30000,
                  distance: 1000,
                  chartDistance: 1000,
                ),
                RouteSample(
                  lat: 9,
                  lng: 10,
                  offsetMs: 60000,
                  distance: 2000,
                  chartDistance: 2000,
                ),
              ],
              breaks: [0],
              splits: [
                RouteSplit(
                  index: 1,
                  sampleIndex: 1,
                  point: LatLng(7, 8),
                  distance: 1000,
                  elapsedSeconds: 30,
                ),
              ],
              gradients: {},
            ),
            activityType: ActivityType.run,
            driver: driver,
            onPlayhead: playheads.add,
            initialReducedMotion: false,
          ),
        ),
      ),
    );
    await tester.pump();

    expect(playheads.last.elapsedMs, 0);
    expect(playheads.last.sampleIndex, 0);
    expect(playheads.last.splitIndex, 0);
    final state = tester.state<ActivityReplayPanelState>(
      find.byType(ActivityReplayPanel),
    );
    expect(state.displayElapsedMs, 0);
    expect(state.isPlaying, isFalse);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('omits hidden channels from the HUD', (tester) async {
    final hiddenRoute = ActivityRouteModel(
      samples: [
        for (final sample in _replayRoute().samples)
          RouteSample(
            lat: sample.lat,
            lng: sample.lng,
            offsetMs: sample.offsetMs,
            distance: sample.distance,
            chartDistance: sample.chartDistance,
            speed: sample.speed,
            pace: sample.pace,
          ),
      ],
      breaks: const [0],
      splits: const [],
      gradients: const {},
    );
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: hiddenRoute,
        activityType: ActivityType.run,
        initialReducedMotion: false,
      ),
    );
    expect(find.text(l10n.activityReplayElevation), findsNothing);
    expect(find.text(l10n.activityReplayHeartRate), findsNothing);
    expect(find.text(l10n.activityReplayDistance), findsOneWidget);
  });

  testWidgets('recenters follow camera on the current point when engaged', (
    tester,
  ) async {
    final driver = _RecordingDriver();
    await pumpPanel(
      tester,
      panel: ActivityReplayPanel(
        activityId: 'a1',
        route: _replayRoute(),
        activityType: ActivityType.run,
        driver: driver,
        initialReducedMotion: false,
      ),
    );
    await tester.tap(find.text(l10n.activityReplayRecenter));
    await tester.pump();
    expect(driver.positions, isEmpty);

    await tester.tap(find.text(l10n.activityReplayPlay));
    await tester.pump();
    await tester.tap(find.text(l10n.activityReplayPause));
    await tester.pump();
    await tester.tap(find.text(l10n.activityReplayRecenter));
    await tester.pump();
    expect(driver.positions.last.follow, isTrue);
    expect(driver.positions.last.point, isNotNull);
  });
}
