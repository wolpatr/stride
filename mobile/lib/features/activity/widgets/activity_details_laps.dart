import 'package:cupertino_ui/cupertino_ui.dart';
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
    this.activeLapNumber,
    this.onLapTap,
  });

  final List<RecordingLap> laps;
  final ActivityType activityType;

  /// One-based number of the split/lap at the replay playhead or selection.
  final int? activeLapNumber;

  /// Tapping a lap seeks the replay playhead to that split.
  final ValueChanged<int>? onLapTap;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final locale = Localizations.localeOf(context).toLanguageTag();
    final formatter = context.statsFormatter;

    return AdaptiveListSection(
      header: l10n.activityLapsHeading,
      children: [
        for (final lap in laps)
          Builder(
            builder: (context) {
              final (:label, :value) = lapSummary(
                lap,
                activityType: activityType,
                l10n: l10n,
                formatter: formatter,
                locale: locale,
              );
              final selected = activeLapNumber == lap.number;
              return Semantics(
                selected: selected,
                child: AdaptiveListTile(
                  title: label,
                  subtitle: value,
                  selected: selected,
                  trailing: selected
                      ? const AdaptiveIcon(
                          materialIcon: Icons.directions_run,
                          cupertinoIcon: CupertinoIcons.location_fill,
                          size: 18,
                        )
                      : null,
                  onTap: onLapTap == null ? null : () => onLapTap!(lap.number),
                ),
              );
            },
          ),
      ],
    );
  }
}
