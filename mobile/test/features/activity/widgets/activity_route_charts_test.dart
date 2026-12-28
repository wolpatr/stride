import 'package:flutter_test/flutter_test.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_stats_formatter.dart';
import 'package:stride/features/activity/widgets/activity_route_charts.dart';
import 'package:stride/l10n/app_localizations_en.dart';

import '../../../helpers/device_locale.dart';
import '../../../helpers/widget_test_app.dart';

ActivityRouteModel _route({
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

void main() {
  final l10n = AppLocalizationsEn();
  setUp(() => useDeviceLocale(metricDeviceLocale));

  testWidgets('elevation chart shows crosshair value and seeks on tap', (
    tester,
  ) async {
    final seeks = <double>[];
    final route = _route();
    await tester.pumpWidget(
      TestScaffoldApp(
        child: SizedBox(
          width: 360,
          child: ActivityElevationChart(
            route: route,
            activityType: ActivityType.run,
            basis: RouteChartBasis.distance,
            selectedX: 1,
            onSeekX: seeks.add,
          ),
        ),
      ),
    );
    await tester.pump();
    expect(find.text(l10n.activityElevationChartTitle), findsOneWidget);
    expect(
      find.bySemanticsLabel(l10n.activityElevationChartSemanticsLabel),
      findsOneWidget,
    );
    expect(
      find.text(
        ActivityStatsFormatter(labels: UnitLabels.of(l10n))
            .formatElevation(20, locale: 'en'),
      ),
      findsOneWidget,
    );
    final rect = tester.getRect(
      find.byKey(const ValueKey('activityElevationChart')),
    );
    await tester.tapAt(Offset(rect.right - 12, rect.center.dy));
    await tester.pump();
    expect(seeks, isNotEmpty);
    expect(seeks.last, closeTo(2, 0.05));

    await tester.tapAt(Offset(rect.left + 48, rect.center.dy));
    await tester.pump();
    expect(seeks.last, closeTo(0, 0.05));
  });

  testWidgets('splits chart highlights selection and seeks on bar tap', (
    tester,
  ) async {
    final selected = <int>[];
    final route = _route();
    await tester.pumpWidget(
      TestScaffoldApp(
        child: SizedBox(
          width: 360,
          child: ActivitySplitsChart(
            route: route,
            activityType: ActivityType.run,
            selectedSplitIndex: 1,
            onSelectSplit: selected.add,
          ),
        ),
      ),
    );
    await tester.pump();
    expect(find.text(l10n.activitySplitsChartTitle), findsOneWidget);
    expect(find.byType(ActivitySplitsChart), findsOneWidget);
    final formattedFirst = buildSplitsChartData(
      route,
      activityType: ActivityType.run,
      formatter: ActivityStatsFormatter(
        labels: UnitLabels.of(l10n),
        system: MeasurementSystem.metric,
      ),
    )!.bars.first.formattedValue;
    expect(
      find.bySemanticsLabel(
        l10n.activitySplitBarSemanticsLabel(1, formattedFirst),
      ),
      findsOneWidget,
    );
    await tester.tap(find.byKey(const ValueKey('activitySplitBar-2')));
    await tester.pump();
    expect(selected, [1]);
  });

  testWidgets('splits chart is hidden when pace and speed are hidden', (
    tester,
  ) async {
    final route = _route(
      privacy: const ActivityMapPrivacy(hidePace: true, hideSpeed: true),
      isOwner: false,
    );
    await tester.pumpWidget(
      TestScaffoldApp(
        child: ActivitySplitsChart(
          route: route,
          activityType: ActivityType.run,
          selectedSplitIndex: null,
          onSelectSplit: (_) {},
        ),
      ),
    );
    await tester.pump();
    expect(find.text(l10n.activitySplitsChartTitle), findsNothing);
  });
}
