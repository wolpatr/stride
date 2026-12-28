import 'dart:math' as math;

import 'package:material_ui/material_ui.dart';
import 'package:stride/core/constants/ui_constants.dart';
import 'package:stride/core/models/measurement_system.dart';
import 'package:stride/core/theme/brand_colors.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/widgets/activity_stats_formatter_scope.dart';
import 'package:stride/l10n/app_localizations.dart';

/// One plotted elevation run in chart data coordinates.
typedef ElevationChartPoint = ({double x, double y});

/// Precomputed elevation chart series for one route and basis.
class ElevationChartSeries {
  const ElevationChartSeries({
    required this.runs,
    required this.minX,
    required this.maxX,
    required this.minY,
    required this.maxY,
  });

  static const ElevationChartSeries empty = ElevationChartSeries(
    runs: [],
    minX: 0,
    maxX: 0,
    minY: 0,
    maxY: 0,
  );

  final List<List<ElevationChartPoint>> runs;
  final double minX;
  final double maxX;
  final double minY;
  final double maxY;

  bool get isEmpty => runs.isEmpty;
}

/// Builds the elevation chart series from route samples on [basis].
ElevationChartSeries buildElevationChartSeries(
  ActivityRouteModel route, {
  required RouteChartBasis basis,
  required ActivityType activityType,
  required MeasurementSystem units,
}) {
  final runs = <List<ElevationChartPoint>>[];
  var current = <ElevationChartPoint>[];
  double? minX;
  double? maxX;
  double? minY;
  double? maxY;
  var lastSampleIndex = -1;
  for (var index = 0; index < route.samples.length; index++) {
    final sample = route.samples[index];
    final elevation = sample.elevation;
    final x = chartXForSample(route, index, basis, activityType, units);
    if (elevation == null || x == null) {
      if (current.length >= 2) {
        runs.add(current);
      }
      current = <ElevationChartPoint>[];
      lastSampleIndex = -1;
      continue;
    }
    if (lastSampleIndex >= 0 && index - lastSampleIndex > 1) {
      if (current.length >= 2) {
        runs.add(current);
      }
      current = <ElevationChartPoint>[];
    }
    final y = elevationToDisplay(elevation, units);
    final point = (x: x, y: y);
    current.add(point);
    minX = minX == null ? x : math.min(minX, x);
    maxX = maxX == null ? x : math.max(maxX, x);
    minY = minY == null ? y : math.min(minY, y);
    maxY = maxY == null ? y : math.max(maxY, y);
    lastSampleIndex = index;
  }
  if (current.length >= 2) {
    runs.add(current);
  }
  if (runs.isEmpty ||
      minX == null ||
      maxX == null ||
      minY == null ||
      maxY == null) {
    return ElevationChartSeries.empty;
  }
  return ElevationChartSeries(
    runs: runs,
    minX: minX,
    maxX: maxX,
    minY: minY,
    maxY: maxY,
  );
}

/// Synced elevation chart: shows the route elevation against distance or time,
/// a crosshair at the selected/replay x, and seeks when tapped or dragged.
class ActivityElevationChart extends StatefulWidget {
  const ActivityElevationChart({
    super.key,
    required this.route,
    required this.activityType,
    required this.basis,
    required this.selectedX,
    required this.onSeekX,
  });

  final ActivityRouteModel route;
  final ActivityType activityType;
  final RouteChartBasis basis;
  final double? selectedX;
  final ValueChanged<double> onSeekX;

  @override
  State<ActivityElevationChart> createState() => _ActivityElevationChartState();
}

class _ActivityElevationChartState extends State<ActivityElevationChart> {
  static const double _plotLeft = 44;
  static const double _plotRight = 8;
  static const double _plotTop = 8;
  static const double _plotBottom = 8;

  ElevationChartSeries? _series;
  Object? _seriesRoute;
  RouteChartBasis? _seriesBasis;
  MeasurementSystem? _seriesUnits;
  ActivityType? _seriesType;

  ElevationChartSeries _ensureSeries(BuildContext context) {
    final formatter = context.statsFormatter;
    final units = formatter.system;
    if (_series != null &&
        identical(_seriesRoute, widget.route) &&
        _seriesBasis == widget.basis &&
        _seriesUnits == units &&
        _seriesType == widget.activityType) {
      return _series!;
    }
    _seriesRoute = widget.route;
    _seriesBasis = widget.basis;
    _seriesUnits = units;
    _seriesType = widget.activityType;
    _series = buildElevationChartSeries(
      widget.route,
      basis: widget.basis,
      activityType: widget.activityType,
      units: units,
    );
    return _series!;
  }

  double? _xForDx(double dx, double width, ElevationChartSeries series) {
    final plotWidth = width - _plotLeft - _plotRight;
    if (plotWidth <= 0) {
      return null;
    }
    final fraction = ((dx - _plotLeft) / plotWidth).clamp(0.0, 1.0);
    final span = series.maxX - series.minX;
    if (span <= 0) {
      return series.minX;
    }
    return series.minX + span * fraction;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final brandColors = BrandColors.of(context);
    final series = _ensureSeries(context);
    if (series.isEmpty) {
      return const SizedBox.shrink();
    }
    final formatter = context.statsFormatter;
    final selected = widget.selectedX;
    final selectedElevation = _elevationAt(series, selected);
    final locale = context.numberFormatLocale;
    final valueText = selectedElevation == null
        ? l10n.activityElevationChartSemanticsLabel
        : l10n.activityElevationChartValue(
            formatter.formatElevation(
              _displayToMeters(selectedElevation, formatter.system),
              locale: locale,
            ),
          );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: UIConstants.paddingCompact,
          runSpacing: UIConstants.paddingSmall,
          children: [
            Text(
              l10n.activityElevationChartTitle,
              style: theme.textTheme.titleMedium,
            ),
            if (selectedElevation != null)
              Text(
                formatter.formatElevation(
                  _displayToMeters(selectedElevation, formatter.system),
                  locale: locale,
                ),
                style: theme.textTheme.labelSmall?.copyWith(
                  color: colors.onSurface,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
          ],
        ),
        const SizedBox(height: UIConstants.paddingSmall),
        Semantics(
          container: true,
          slider: true,
          label: l10n.activityElevationChartSemanticsLabel,
          value: valueText,
          child: LayoutBuilder(
            builder: (context, constraints) {
              final width = constraints.maxWidth;
              return GestureDetector(
                key: const ValueKey('activityElevationChart'),
                behavior: HitTestBehavior.opaque,
                onTapDown: (details) {
                  final x = _xForDx(details.localPosition.dx, width, series);
                  if (x != null) {
                    widget.onSeekX(x);
                  }
                },
                onHorizontalDragUpdate: (details) {
                  final x = _xForDx(details.localPosition.dx, width, series);
                  if (x != null) {
                    widget.onSeekX(x);
                  }
                },
                child: SizedBox(
                  height: 160,
                  child: CustomPaint(
                    painter: _ElevationChartPainter(
                      series: series,
                      selectedX: selected,
                      lineColor: brandColors.goal,
                      crosshairColor: colors.onSurface,
                      gridColor: colors.outlineVariant,
                      labelColor: colors.onSurfaceVariant,
                      minLabel: formatter.formatElevation(
                        _displayToMeters(series.minY, formatter.system),
                        locale: locale,
                      ),
                      maxLabel: formatter.formatElevation(
                        _displayToMeters(series.maxY, formatter.system),
                        locale: locale,
                      ),
                      plotLeft: _plotLeft,
                      plotRight: _plotRight,
                      plotTop: _plotTop,
                      plotBottom: _plotBottom,
                    ),
                  ),
                ),
              );
            },
          ),
        ),
      ],
    );
  }

  double? _elevationAt(ElevationChartSeries series, double? selectedX) {
    if (selectedX == null || !selectedX.isFinite) {
      return null;
    }
    double? bestY;
    var bestDelta = double.infinity;
    for (final run in series.runs) {
      for (final point in run) {
        final delta = (point.x - selectedX).abs();
        if (delta < bestDelta) {
          bestDelta = delta;
          bestY = point.y;
        }
      }
    }
    return bestY;
  }

  double _displayToMeters(double value, MeasurementSystem units) =>
      units == MeasurementSystem.imperial
      ? value * UnitConversions.metersPerFoot
      : value;
}

class _ElevationChartPainter extends CustomPainter {
  const _ElevationChartPainter({
    required this.series,
    required this.selectedX,
    required this.lineColor,
    required this.crosshairColor,
    required this.gridColor,
    required this.labelColor,
    required this.minLabel,
    required this.maxLabel,
    required this.plotLeft,
    required this.plotRight,
    required this.plotTop,
    required this.plotBottom,
  });

  final ElevationChartSeries series;
  final double? selectedX;
  final Color lineColor;
  final Color crosshairColor;
  final Color gridColor;
  final Color labelColor;
  final String minLabel;
  final String maxLabel;
  final double plotLeft;
  final double plotRight;
  final double plotTop;
  final double plotBottom;

  @override
  void paint(Canvas canvas, Size size) {
    final plot = Rect.fromLTRB(
      plotLeft,
      plotTop,
      size.width - plotRight,
      size.height - plotBottom,
    );
    if (plot.width <= 0 || plot.height <= 0) {
      return;
    }
    final gridPaint = Paint()
      ..color = gridColor
      ..strokeWidth = 1;
    for (var i = 0; i <= 2; i++) {
      final y = plot.top + plot.height * i / 2;
      canvas.drawLine(Offset(plot.left, y), Offset(plot.right, y), gridPaint);
    }
    final labelStyle = TextStyle(color: labelColor, fontSize: 10);
    _paintLabel(canvas, maxLabel, Offset(0, plot.top), labelStyle);
    _paintLabel(canvas, minLabel, Offset(0, plot.bottom - 12), labelStyle);

    final ySpan = math.max(series.maxY - series.minY, 1e-9);
    final xSpan = math.max(series.maxX - series.minX, 1e-9);
    Offset toOffset(ElevationChartPoint point) => Offset(
      plot.left + (point.x - series.minX) / xSpan * plot.width,
      plot.bottom - (point.y - series.minY) / ySpan * plot.height,
    );
    final linePaint = Paint()
      ..color = lineColor
      ..style = PaintingStyle.stroke
      ..strokeWidth = 2
      ..strokeJoin = StrokeJoin.round
      ..strokeCap = StrokeCap.round;
    for (final run in series.runs) {
      if (run.length < 2) {
        continue;
      }
      final path = Path()
        ..moveTo(toOffset(run.first).dx, toOffset(run.first).dy);
      for (var i = 1; i < run.length; i++) {
        final offset = toOffset(run[i]);
        path.lineTo(offset.dx, offset.dy);
      }
      canvas.drawPath(path, linePaint);
    }

    final x = selectedX;
    if (x != null && x.isFinite) {
      final clamped = x.clamp(series.minX, series.maxX).toDouble();
      final dx = plot.left + (clamped - series.minX) / xSpan * plot.width;
      final crosshairPaint = Paint()
        ..color = crosshairColor
        ..strokeWidth = 1.5;
      canvas.drawLine(
        Offset(dx, plot.top),
        Offset(dx, plot.bottom),
        crosshairPaint,
      );
      ElevationChartPoint? nearest;
      var bestDelta = double.infinity;
      for (final run in series.runs) {
        for (final point in run) {
          final delta = (point.x - x).abs();
          if (delta < bestDelta) {
            bestDelta = delta;
            nearest = point;
          }
        }
      }
      if (nearest != null) {
        final offset = toOffset(nearest);
        canvas.drawCircle(offset, 5, Paint()..color = lineColor);
        canvas.drawCircle(
          offset,
          5,
          Paint()
            ..color = crosshairColor
            ..style = PaintingStyle.stroke
            ..strokeWidth = 1.5,
        );
      }
    }
  }

  void _paintLabel(Canvas canvas, String text, Offset offset, TextStyle style) {
    final painter = TextPainter(
      text: TextSpan(text: text, style: style),
      textDirection: TextDirection.ltr,
      maxLines: 1,
    )..layout(maxWidth: plotLeft - 4);
    painter.paint(canvas, offset);
  }

  @override
  bool shouldRepaint(_ElevationChartPainter oldDelegate) =>
      !identical(oldDelegate.series, series) ||
      oldDelegate.selectedX != selectedX ||
      oldDelegate.lineColor != lineColor ||
      oldDelegate.crosshairColor != crosshairColor ||
      oldDelegate.minLabel != minLabel ||
      oldDelegate.maxLabel != maxLabel;
}

/// Synced splits bar chart: highlights the active split and seeks when a bar
/// is tapped.
class ActivitySplitsChart extends StatelessWidget {
  const ActivitySplitsChart({
    super.key,
    required this.route,
    required this.activityType,
    required this.selectedSplitIndex,
    required this.onSelectSplit,
  });

  final ActivityRouteModel route;
  final ActivityType activityType;
  final int? selectedSplitIndex;

  /// Called with the zero-based split list index.
  final ValueChanged<int> onSelectSplit;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final brandColors = BrandColors.of(context);
    final formatter = context.statsFormatter;
    final data = buildSplitsChartData(
      route,
      activityType: activityType,
      formatter: formatter,
      locale: context.numberFormatLocale,
    );
    if (data == null) {
      return const SizedBox.shrink();
    }
    final values = [
      for (final bar in data.bars)
        if (bar.value != null && bar.value!.isFinite && bar.value! > 0)
          bar.value!,
    ];
    final maxValue = values.isEmpty ? 1.0 : values.reduce(math.max);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Wrap(
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          spacing: UIConstants.paddingCompact,
          runSpacing: UIConstants.paddingSmall,
          children: [
            Text(
              l10n.activitySplitsChartTitle,
              style: theme.textTheme.titleMedium,
            ),
            Text(
              l10n.activityMapLegendTitle(
                data.usesPace
                    ? l10n.activityStreamsPace
                    : l10n.activityStreamsSpeed,
                data.unit,
              ),
              style: theme.textTheme.labelSmall,
            ),
          ],
        ),
        const SizedBox(height: UIConstants.paddingSmall),
        LayoutBuilder(
          builder: (context, constraints) {
            const spacing = 4.0;
            final count = data.bars.length;
            final available = constraints.maxWidth;
            final widthPerBar = available <= 0 || count == 0
                ? 48.0
                : math.max(
                    kMinInteractiveDimension,
                    (available - spacing * (count - 1)) / count,
                  );
            final totalWidth = widthPerBar * count + spacing * (count - 1);
            final row = SizedBox(
              width: math.max(totalWidth, available),
              child: Row(
                children: [
                  for (var index = 0; index < count; index++)
                    Padding(
                      padding: EdgeInsets.only(
                        right: index == count - 1 ? 0 : spacing,
                      ),
                      child: SizedBox(
                        width: widthPerBar,
                        child: _SplitBar(
                          bar: data.bars[index],
                          selected: selectedSplitIndex == index,
                          maxValue: maxValue,
                          color: selectedSplitIndex == index
                              ? brandColors.effort
                              : colors.primary,
                          mutedColor: colors.outlineVariant,
                          onTap: () => onSelectSplit(index),
                          semanticsLabel: l10n.activitySplitBarSemanticsLabel(
                            data.bars[index].index,
                            data.bars[index].formattedValue,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
            );
            if (totalWidth > available && available > 0) {
              return SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: row,
              );
            }
            return row;
          },
        ),
      ],
    );
  }
}

class _SplitBar extends StatelessWidget {
  const _SplitBar({
    required this.bar,
    required this.selected,
    required this.maxValue,
    required this.color,
    required this.mutedColor,
    required this.onTap,
    required this.semanticsLabel,
  });

  final SplitChartBar bar;
  final bool selected;
  final double maxValue;
  final Color color;
  final Color mutedColor;
  final VoidCallback onTap;
  final String semanticsLabel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final value = bar.value;
    final fraction = value == null || !value.isFinite || value <= 0
        ? 0.0
        : (value / maxValue).clamp(0.05, 1.0).toDouble();
    return Semantics(
      button: true,
      selected: selected,
      label: semanticsLabel,
      excludeSemantics: true,
      onTap: onTap,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: onTap,
        child: SizedBox(
          height: 168,
          child: Column(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              Expanded(
                child: Align(
                  alignment: Alignment.bottomCenter,
                  child: FractionallySizedBox(
                    heightFactor: fraction,
                    widthFactor: 0.72,
                    child: DecoratedBox(
                      key: ValueKey('activitySplitBar-${bar.index}'),
                      decoration: BoxDecoration(
                        color: value == null ? mutedColor : color,
                        borderRadius: const BorderRadius.vertical(
                          top: Radius.circular(4),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
              const SizedBox(height: UIConstants.paddingSmall),
              Text(
                '${bar.index}',
                style: theme.textTheme.labelSmall?.copyWith(
                  color: selected ? colors.onSurface : colors.onSurfaceVariant,
                  fontFeatures: const [FontFeature.tabularFigures()],
                ),
              ),
              if (selected)
                Text(
                  bar.formattedValue,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: colors.onSurface,
                    fontFeatures: const [FontFeature.tabularFigures()],
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
}
