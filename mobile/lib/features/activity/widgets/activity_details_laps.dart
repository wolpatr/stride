import 'package:material_ui/material_ui.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/models/recording_lap.dart';
import 'package:stride/features/activity/widgets/activity_lap_summary.dart';
import 'package:stride/features/activity/widgets/activity_stats_formatter_scope.dart';
import 'package:stride/l10n/app_localizations.dart';
import 'package:stride/shared/adaptive/adaptive.dart';

/// The laps of a recorded activity on its details screen, one row each with
/// its time, distance and pace or speed.
class ActivityDetailsLaps extends StatelessWidget {
  const ActivityDetailsLaps({
    super.key,
    required this.laps,
    required this.activityType,
  });

  final List<RecordingLap> laps;
  final ActivityType activityType;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final locale = Localizations.localeOf(context).toLanguageTag();
    final formatter = context.statsFormatter;

    return AdaptiveListSection(
      header: l10n.activityLapsHeading,
      children: [
        for (final (:label, :value) in laps.map(
          (lap) => lapSummary(
            lap,
            activityType: activityType,
            l10n: l10n,
            formatter: formatter,
            locale: locale,
          ),
        ))
          AdaptiveListTile(title: label, subtitle: value),
      ],
    );
  }
}
