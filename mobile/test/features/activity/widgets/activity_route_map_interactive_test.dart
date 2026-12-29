import 'package:flutter/gestures.dart' show PointerDeviceKind;
import 'package:flutter_map/flutter_map.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/core/services/platform/url_launcher_service.dart';
import 'package:stride/features/activity/map/activity_map_style.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/features/activity/widgets/activity_route_map.dart';
import 'package:stride/l10n/app_localizations_en.dart';

import '../../../helpers/device_locale.dart';
import '../../../helpers/widget_test_app.dart';

ActivityRouteModel _routeModel({
  ActivityMapPrivacy privacy = ActivityMapPrivacy.allVisible,
  bool isOwner = true,
}) {
  final formatter = ActivityStatsFormatter(
    labels: UnitLabels.of(AppLocalizationsEn()),
    system: MeasurementSystem.metric,
  );
  return buildActivityRouteModel(
    streams: const ActivityStreams(
      offsetsMs: [0, 60000, 120000],
      latitude: [38.70, 38.71, 38.72],
      longitude: [-9.1, -9.1, -9.1],
      elevation: [10, 20, 30],
      heartRate: [120, 130, 140],
      speed: [3, 3, 3],
      pace: [0.333, 0.333, 0.333],
      distance: [0, 1000, 2000],
    ),
    activityType: ActivityType.run,
    laps: null,
    units: MeasurementSystem.metric,
    privacy: privacy,
    isOwner: isOwner,
    formatter: formatter,
    locale: 'en',
  );
}

class _FakeBackend implements ActivityMapBackend {
  ActivityMapRenderModel? lastModel;

  @override
  Widget build(BuildContext context, ActivityMapRenderModel model) {
    lastModel = model;
    return const ColoredBox(key: ValueKey('fakeMap'), color: Color(0x00000000));
  }
}

void main() {
  final l10n = AppLocalizationsEn();
  setUp(() => useDeviceLocale(metricDeviceLocale));

  Future<void> pumpMap(WidgetTester tester, Widget map) async {
    await tester.pumpWidget(
      TestScaffoldApp(
        child: Align(
          alignment: Alignment.topLeft,
          child: SizedBox(width: 390, child: map),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));
  }

  testWidgets('draws casing, base route, chevrons, markers and gradients', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final route = _routeModel();
    await pumpMap(
      tester,
      ActivityRouteMap(
        routeModel: route,
        activityType: ActivityType.run,
        tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
        urlLauncher: const UrlLauncherService(),
        interactive: true,
      ),
    );
    expect(find.byType(FlutterMap), findsOneWidget);
    expect(
      find.bySemanticsLabel(l10n.activityRouteMapSemanticsLabel),
      findsOneWidget,
    );
    final layer = tester.widget<PolylineLayer<Object>>(
      find.byType(PolylineLayer<Object>),
    );
    expect(layer.polylines, hasLength(2));
    expect(layer.polylines[0].strokeWidth, 8);
    expect(layer.polylines[1].strokeWidth, 5);
    expect(find.byIcon(Icons.chevron_right), findsWidgets);
    expect(find.bySemanticsLabel(l10n.activityMapStart), findsOneWidget);
    expect(find.bySemanticsLabel(l10n.activityMapFinish), findsOneWidget);
    expect(find.bySemanticsLabel(l10n.activityMapSplit(1)), findsOneWidget);
    expect(find.bySemanticsLabel(l10n.activityMapSplit(2)), findsOneWidget);
    expect(find.text(l10n.activityMapMetricPlain), findsOneWidget);
    expect(find.text(l10n.activityStreamsPace), findsOneWidget);
    expect(find.text(l10n.activityStreamsSpeed), findsNothing);
    expect(find.text(l10n.activityStreamsHeartRate), findsOneWidget);

    await tester.tap(find.text(l10n.activityStreamsPace));
    await tester.pump();
    expect(
      find.text(
        l10n.activityMapLegendTitle(l10n.activityStreamsPace, 'min/km'),
      ),
      findsOneWidget,
    );
    expect(
      find.bySemanticsLabel(l10n.activityMapLegendSemanticsLabel),
      findsOneWidget,
    );
    final gradientLayer = tester.widget<PolylineLayer<Object>>(
      find.byType(PolylineLayer<Object>),
    );
    expect(gradientLayer.polylines.length, greaterThan(2));

    await tester.tap(find.text(l10n.activityMapMetricPlain));
    await tester.pump();
    expect(
      find.bySemanticsLabel(l10n.activityMapLegendSemanticsLabel),
      findsNothing,
    );
    semantics.dispose();
  });

  testWidgets('hides privacy-restricted channels and splits on the map', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final route = _routeModel(
      privacy: const ActivityMapPrivacy(
        hideHr: true,
        hidePace: true,
        hideSpeed: true,
        hideLaps: true,
      ),
      isOwner: false,
    );
    await pumpMap(
      tester,
      ActivityRouteMap(
        routeModel: route,
        activityType: ActivityType.run,
        tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
        urlLauncher: const UrlLauncherService(),
        interactive: true,
      ),
    );
    expect(find.text(l10n.activityStreamsHeartRate), findsNothing);
    expect(find.text(l10n.activityStreamsPace), findsNothing);
    expect(find.bySemanticsLabel(l10n.activityMapSplit(1)), findsNothing);
    semantics.dispose();
  });

  testWidgets('tap selects nearest sample and shows a formatted tooltip', (
    tester,
  ) async {
    final callbacks = <int>[];
    final selected = <int?>[];
    await pumpMap(
      tester,
      ActivityRouteMap(
        routeModel: _routeModel(),
        activityType: ActivityType.run,
        tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
        urlLauncher: const UrlLauncherService(),
        interactive: true,
        onSelectSample: selected.add,
        onActivateSample: callbacks.add,
      ),
    );
    final center = tester.getCenter(find.byType(FlutterMap));
    await tester.tapAt(Offset(center.dx, center.dy - 40));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump();
    expect(selected, isNotEmpty);
    expect(callbacks, isNotEmpty);
    expect(selected.last, isNotNull);
    expect(callbacks.last, selected.last);
    final tooltip = find.byKey(const ValueKey('activityMapTooltip'));
    expect(tooltip, findsOneWidget);
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipDistance),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipElapsed),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipPace),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipElevation),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipHr),
      ),
      findsOneWidget,
    );
  });

  testWidgets('hover selects the nearest route sample and shows its tooltip', (
    tester,
  ) async {
    final selected = <int?>[];
    await pumpMap(
      tester,
      ActivityRouteMap(
        routeModel: _routeModel(),
        activityType: ActivityType.run,
        tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
        urlLauncher: const UrlLauncherService(),
        interactive: true,
        onSelectSample: selected.add,
      ),
    );
    final mapRect = tester.getRect(find.byType(FlutterMap));
    final center = mapRect.center;
    final gesture = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await gesture.addPointer(location: Offset.zero);
    addTearDown(gesture.removePointer);
    await gesture.moveTo(Offset(center.dx, center.dy - 40));
    await tester.pump();
    expect(selected, isNotEmpty);
    expect(selected.last, isNotNull);
    expect(find.byKey(const ValueKey('activityMapTooltip')), findsOneWidget);

    await gesture.moveTo(mapRect.topLeft + const Offset(4, 4));
    await tester.pump();
    expect(selected.last, isNull);
    expect(find.byKey(const ValueKey('activityMapTooltip')), findsNothing);
  });

  testWidgets('split selection replaces a stale hover tooltip', (tester) async {
    final selected = <int?>[];
    int? selectedSplit;
    late StateSetter setHostState;
    await pumpMap(
      tester,
      StatefulBuilder(
        builder: (context, setState) {
          setHostState = setState;
          return ActivityRouteMap(
            routeModel: _routeModel(),
            activityType: ActivityType.run,
            tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
            urlLauncher: const UrlLauncherService(),
            interactive: true,
            selectedSplitIndex: selectedSplit,
            onSelectSample: selected.add,
          );
        },
      ),
    );
    final center = tester.getCenter(find.byType(FlutterMap));
    final gesture = await tester.createGesture(kind: PointerDeviceKind.mouse);
    await gesture.addPointer(location: Offset.zero);
    addTearDown(gesture.removePointer);
    await gesture.moveTo(Offset(center.dx, center.dy - 40));
    await tester.pump();
    expect(find.text(l10n.activityMapTooltipElevation), findsOneWidget);

    setHostState(() => selectedSplit = 1);
    await tester.pump();
    final tooltip = find.byKey(const ValueKey('activityMapTooltip'));
    expect(tooltip, findsOneWidget);
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipElapsed),
      ),
      findsOneWidget,
    );
    expect(
      find.descendant(
        of: tooltip,
        matching: find.text(l10n.activityMapTooltipElevation),
      ),
      findsNothing,
    );
  });

  testWidgets('replay geometry and marker update through the map driver', (
    tester,
  ) async {
    final semantics = tester.ensureSemantics();
    final controller = ActivityMapReplayController();
    addTearDown(controller.dispose);
    final route = _routeModel();
    await pumpMap(
      tester,
      ActivityRouteMap(
        routeModel: route,
        activityType: ActivityType.run,
        tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
        urlLauncher: const UrlLauncherService(),
        interactive: true,
        replayController: controller,
      ),
    );
    expect(find.bySemanticsLabel(l10n.activityReplayMarker), findsNothing);
    final initialLayer = tester.widget<PolylineLayer<Object>>(
      find.byType(PolylineLayer<Object>),
    );
    expect(initialLayer.polylines, hasLength(2));

    controller.setRoute(prepareReplayGeometry(route)(60000));
    controller.setPosition(const LatLng(38.71, -9.1), follow: false);
    await tester.pump();
    final replayLayer = tester.widget<PolylineLayer<Object>>(
      find.byType(PolylineLayer<Object>),
    );
    expect(replayLayer.polylines, hasLength(2));
    expect(replayLayer.polylines[0].strokeWidth, 4);
    expect(replayLayer.polylines[1].strokeWidth, 6);
    expect(find.bySemanticsLabel(l10n.activityReplayMarker), findsOneWidget);
    expect(find.bySemanticsLabel(l10n.activityMapFinish), findsOneWidget);

    controller.setRoute(null);
    controller.setPosition(null);
    await tester.pump();
    final idleLayer = tester.widget<PolylineLayer<Object>>(
      find.byType(PolylineLayer<Object>),
    );
    expect(idleLayer.polylines, hasLength(2));
    expect(idleLayer.polylines[0].strokeWidth, 8);
    expect(find.bySemanticsLabel(l10n.activityReplayMarker), findsNothing);
    semantics.dispose();
  });

  testWidgets('forwards tile style and metric selection through the map seam', (
    tester,
  ) async {
    final backend = _FakeBackend();
    await pumpMap(
      tester,
      ActivityRouteMap(
        routeModel: _routeModel(),
        activityType: ActivityType.run,
        tileServerUrl: 'https://tile.example/{z}/{x}/{y}.png',
        tileAttribution: 'Tile credit',
        urlLauncher: const UrlLauncherService(),
        interactive: true,
        backend: backend,
      ),
    );
    expect(find.byKey(const ValueKey('fakeMap')), findsOneWidget);
    final model = backend.lastModel!;
    expect(model.style.tileServerUrl, 'https://tile.example/{z}/{x}/{y}.png');
    expect(model.style.tileAttribution, 'Tile credit');
    expect(model.selectedMetric, isNull);

    await tester.tap(find.text(l10n.activityStreamsHeartRate));
    await tester.pump();
    expect(backend.lastModel!.selectedMetric, RouteGradientMetric.hr);
  });
}
