import 'dart:async';
import 'dart:math' as math;

import 'package:cupertino_ui/cupertino_ui.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter/services.dart';
import 'package:latlong2/latlong.dart';
import 'package:material_ui/material_ui.dart';
import 'package:stride/core/constants/ui_constants.dart';
import 'package:stride/core/theme/app_theme_tokens.dart';
import 'package:stride/core/theme/brand_colors.dart';
import 'package:stride/core/utils/platform_utils.dart';
import 'package:stride/features/activity/models/activity_route_model.dart';
import 'package:stride/features/activity/models/activity_type.dart';
import 'package:stride/features/activity/services/activity_replay.dart';
import 'package:stride/features/activity/widgets/activity_stats_formatter_scope.dart';
import 'package:stride/l10n/app_localizations.dart';
import 'package:stride/shared/adaptive/adaptive.dart';

/// Interactive replay controls, HUD and map driver for one activity route.
///
/// The replay stays idle on mount: no driver position, route or recenter call
/// is made until the user plays, scrubs, seeks or jumps to a split. Playback
/// advances the map marker imperatively per frame while travelled/remaining
/// route geometry is rebuilt only on a time/index bucket.
class ActivityReplayPanel extends StatefulWidget {
  const ActivityReplayPanel({
    super.key,
    required this.activityId,
    required this.route,
    required this.activityType,
    this.driver,
    this.onPlayhead,
    this.initialReducedMotion,
  });

  /// Identifies the activity; changing it disengages and resets playback.
  final String activityId;

  final ActivityRouteModel route;
  final ActivityType activityType;

  /// Imperative map driver; when null the replay still drives its own HUD and
  /// playhead callbacks.
  final ReplayMapDriver? driver;

  /// Called for reactive HUD/chart/selection sync (throttled while playing).
  final ValueChanged<ReplayPlayhead>? onPlayhead;

  /// Overrides the platform reduced-motion preference (tests).
  final bool? initialReducedMotion;

  @override
  State<ActivityReplayPanel> createState() => ActivityReplayPanelState();
}

class ActivityReplayPanelState extends State<ActivityReplayPanel>
    with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  /// How often the reactive playhead/HUD sync runs while playing, in ms.
  static const int playheadSyncMs = 100;

  /// Minimum interval between route geometry rebuilds while playing, in ms.
  static const int geometryBucketMs = 80;

  /// How far one keyboard arrow scrubs, in milliseconds.
  static const double keyboardScrubMs = 5000;

  /// Reduced-motion ticking interval; each tick steps by this interval.
  static const Duration reducedMotionTick = Duration(milliseconds: 200);

  late Ticker _ticker;
  Timer? _reducedTimer;
  final FocusNode _controlsFocusNode = FocusNode(debugLabel: 'replayControls');

  bool _reducedMotion = false;
  bool _reducedMotionInitialized = false;
  bool _tickerModeEnabled = true;
  bool _follow = true;
  bool _playing = false;
  int _speed = 1;
  double _displayElapsedMs = 0;
  double _durationMs = 0;
  double _clockMs = 0;

  late ReplayState _state;
  late ReplayGeometryBuilder _geometryFor;
  Duration? _lastTickElapsed;
  double _lastSyncClock = double.negativeInfinity;
  double _lastGeometryClock = double.negativeInfinity;
  int _lastPositionSample = -1;
  int _lastGeometrySample = -1;
  LatLng? _lastPoint;
  bool _engaged = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _ticker = createTicker(_onTick);
    _durationMs = replayDurationMs(widget.route.samples);
    _state = createReplayState(_durationMs);
    _geometryFor = prepareReplayGeometry(widget.route);
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_reducedMotionInitialized) {
      _reducedMotion =
          widget.initialReducedMotion ??
          MediaQuery.disableAnimationsOf(context);
      _reducedMotionInitialized = true;
    }
    final enabled = TickerMode.valuesOf(context).enabled;
    if (!enabled && _tickerModeEnabled && _state.playing) {
      _pause();
    }
    _tickerModeEnabled = enabled;
  }

  @override
  void didUpdateWidget(ActivityReplayPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.activityId != widget.activityId) {
      _disengage();
      _resetPlayback();
      return;
    }
    if (!sameReplayRouteContent(oldWidget.route, widget.route)) {
      _resetPlayback();
      if (_engaged) {
        _renderMap(0, force: true);
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted) {
            return;
          }
          _syncPlayhead(0, ReplaySeekSource.user, force: true);
        });
      }
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state != AppLifecycleState.resumed) {
      _pause();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _stopLoop();
    _ticker.dispose();
    _controlsFocusNode.dispose();
    _disengage();
    super.dispose();
  }

  /// Seeks the playhead from outside the replay controls (chart, map or split
  /// list), engaging replay at the new time.
  void seekToElapsed(
    double elapsedMs, {
    ReplaySeekSource source = ReplaySeekSource.user,
  }) {
    _seekToElapsed(elapsedMs, source);
  }

  /// Current displayed playhead in milliseconds.
  double get displayElapsedMs => _displayElapsedMs;

  /// Whether playback is advancing.
  bool get isPlaying => _state.playing;

  /// Current playback speed multiplier.
  int get speed => _speed;

  /// Whether reduced-motion stepping is selected.
  bool get reducedMotion => _reducedMotion;

  void _startLoop() {
    _stopLoop();
    if (!_state.playing || !_tickerModeEnabled) {
      return;
    }
    if (_reducedMotion) {
      _reducedTimer = Timer.periodic(reducedMotionTick, (_) {
        _onReducedTick();
      });
    } else {
      _lastTickElapsed = null;
      _ticker.start();
    }
  }

  void _stopLoop() {
    if (_ticker.isActive) {
      _ticker.stop();
    }
    _lastTickElapsed = null;
    _reducedTimer?.cancel();
    _reducedTimer = null;
  }

  void _onTick(Duration elapsed) {
    if (!_state.playing) {
      return;
    }
    final last = _lastTickElapsed;
    final deltaMs = last == null
        ? 0.0
        : (elapsed - last).inMicroseconds / 1000.0;
    _lastTickElapsed = elapsed;
    _advance(deltaMs);
  }

  void _onReducedTick() {
    if (!_state.playing) {
      return;
    }
    _advance(reducedMotionTick.inMilliseconds.toDouble());
  }

  void _advance(double deltaMs) {
    _clockMs += deltaMs;
    _state = advanceReplay(_state, deltaMs);
    _renderMap(_state.elapsedMs, force: !_state.playing);
    if (_state.playing) {
      _syncPlayhead(_state.elapsedMs, ReplaySeekSource.user);
    } else {
      _stopLoop();
      if (mounted) {
        setState(() => _playing = false);
      }
      _syncPlayhead(_state.elapsedMs, ReplaySeekSource.user, force: true);
    }
  }

  void _renderMap(double elapsedMs, {required bool force}) {
    if (!_engaged) {
      return;
    }
    final sample = locateReplaySample(
      widget.route.samples,
      elapsedMs,
      breaks: widget.route.breaks,
    );
    if (sample == null) {
      return;
    }
    final reduced = _reducedMotion;
    final baseSample = widget.route.samples[sample.index];
    final position = reduced
        ? LatLng(baseSample.lat, baseSample.lng)
        : LatLng(sample.lat, sample.lng);
    _lastPoint = position;
    final sampleChanged = sample.index != _lastPositionSample;
    if (force || !reduced || sampleChanged) {
      widget.driver?.setPosition(position, follow: _follow, animate: false);
    }
    final geometryDue =
        force ||
        (reduced
            ? sample.index != _lastGeometrySample
            : _clockMs - _lastGeometryClock >= geometryBucketMs);
    if (geometryDue) {
      widget.driver?.setRoute(_geometryFor(elapsedMs, position));
      _lastGeometrySample = sample.index;
      _lastGeometryClock = _clockMs;
    }
    _lastPositionSample = sample.index;
  }

  void _syncPlayhead(
    double elapsedMs,
    ReplaySeekSource source, {
    bool force = false,
  }) {
    if (!force &&
        source == ReplaySeekSource.user &&
        _clockMs - _lastSyncClock < playheadSyncMs) {
      return;
    }
    _lastSyncClock = _clockMs;
    if (mounted) {
      setState(() => _displayElapsedMs = elapsedMs);
    } else {
      _displayElapsedMs = elapsedMs;
    }
    final sample = locateReplaySample(
      widget.route.samples,
      elapsedMs,
      breaks: widget.route.breaks,
    );
    if (sample == null) {
      return;
    }
    widget.onPlayhead?.call(
      ReplayPlayhead(
        elapsedMs: elapsedMs,
        sampleIndex: sample.index,
        splitIndex: currentSplitIndex(widget.route, elapsedMs),
        source: source,
      ),
    );
  }

  void _resetPlayback() {
    _stopLoop();
    _durationMs = replayDurationMs(widget.route.samples);
    _state = setReplaySpeed(createReplayState(_durationMs), _speed);
    _playing = false;
    _displayElapsedMs = 0;
    _lastPositionSample = -1;
    _lastGeometrySample = -1;
    _lastGeometryClock = double.negativeInfinity;
    _lastSyncClock = double.negativeInfinity;
    _clockMs = 0;
    _lastPoint = null;
    _geometryFor = prepareReplayGeometry(widget.route);
  }

  void _disengage() {
    if (!_engaged) {
      return;
    }
    _engaged = false;
    _lastPositionSample = -1;
    _lastGeometrySample = -1;
    _lastGeometryClock = double.negativeInfinity;
    _lastPoint = null;
    widget.driver?.setRoute(null);
    widget.driver?.setPosition(null);
    widget.driver?.recenter();
  }

  void _togglePlay() {
    _state = _state.playing ? pauseReplay(_state) : playReplay(_state);
    if (_state.playing) {
      final wasEngaged = _engaged;
      _engaged = true;
      if (!wasEngaged || (_state.elapsedMs == 0 && _displayElapsedMs > 0)) {
        _renderMap(_state.elapsedMs, force: true);
        _syncPlayhead(_state.elapsedMs, ReplaySeekSource.user, force: true);
      }
      setState(() => _playing = true);
      _startLoop();
    } else {
      _stopLoop();
      setState(() => _playing = false);
      if (_engaged) {
        _renderMap(_state.elapsedMs, force: true);
        _syncPlayhead(_state.elapsedMs, ReplaySeekSource.user, force: true);
      }
    }
  }

  void _pause() {
    if (!_state.playing) {
      return;
    }
    _state = pauseReplay(_state);
    _stopLoop();
    if (mounted) {
      setState(() => _playing = false);
    } else {
      _playing = false;
    }
    if (_engaged) {
      _renderMap(_state.elapsedMs, force: true);
      _syncPlayhead(_state.elapsedMs, ReplaySeekSource.user, force: true);
    }
  }

  void _seekToElapsed(double elapsedMs, ReplaySeekSource source) {
    _engaged = true;
    _state = seekReplay(_state, elapsedMs);
    if (_state.playing) {
      _startLoop();
    }
    _renderMap(_state.elapsedMs, force: true);
    _syncPlayhead(_state.elapsedMs, source, force: true);
  }

  void _changeSpeed(int speed) {
    _state = setReplaySpeed(_state, speed);
    setState(() => _speed = speed);
  }

  void _jumpToSplitIndex(int index) {
    if (index < 0 || index >= widget.route.splits.length) {
      return;
    }
    final next = jumpReplayToSplit(_state, widget.route.splits[index]);
    _seekToElapsed(next.elapsedMs, ReplaySeekSource.user);
  }

  void _recenter() {
    if (!_engaged || _lastPoint == null) {
      return;
    }
    setState(() => _follow = true);
    widget.driver?.setPosition(
      _lastPoint,
      follow: true,
      animate: !_reducedMotion,
    );
  }

  void _setFollow(bool value) {
    setState(() => _follow = value);
  }

  void _setReducedMotion(bool value) {
    if (_reducedMotion == value) {
      return;
    }
    setState(() => _reducedMotion = value);
    if (_state.playing) {
      _startLoop();
    }
    if (_engaged) {
      _renderMap(_state.elapsedMs, force: true);
    }
  }

  KeyEventResult _onKeyEvent(FocusNode node, KeyEvent event) {
    if (event is! KeyDownEvent) {
      return KeyEventResult.ignored;
    }
    if (event.logicalKey == LogicalKeyboardKey.space) {
      if (_controlsFocusNode.hasPrimaryFocus) {
        _togglePlay();
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    }
    if (event.logicalKey == LogicalKeyboardKey.arrowLeft ||
        event.logicalKey == LogicalKeyboardKey.arrowRight) {
      if (!_controlsFocusNode.hasFocus) {
        return KeyEventResult.ignored;
      }
      final delta = event.logicalKey == LogicalKeyboardKey.arrowRight
          ? keyboardScrubMs
          : -keyboardScrubMs;
      _seekToElapsed(_state.elapsedMs + delta, ReplaySeekSource.user);
      return KeyEventResult.handled;
    }
    return KeyEventResult.ignored;
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final brandColors = BrandColors.of(context);
    final formatter = context.statsFormatter;
    final locale = context.numberFormatLocale;
    final route = widget.route;
    final located = locateReplaySample(
      route.samples,
      _displayElapsedMs,
      breaks: route.breaks,
    );
    final hudRows = located == null
        ? const <ReplayHudRow>[]
        : buildReplayHudRows(
            located,
            activityType: widget.activityType,
            formatter: formatter,
            l10n: l10n,
            locale: locale,
          );
    final activeSplitIndex = currentSplitIndex(route, _displayElapsedMs);
    final maxDuration = math.max(_durationMs, 1.0);
    final scrubValue = _displayElapsedMs.clamp(0.0, maxDuration).toDouble();
    final valueText = formatter.formatDuration(
      math.max(0, _displayElapsedMs / 1000).floor(),
    );

    return Semantics(
      container: true,
      explicitChildNodes: true,
      label: l10n.activityReplaySemanticsLabel,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: colors.surfaceContainerLowest,
          borderRadius: BorderRadius.circular(AppThemeTokens.radiusCard),
          border: Border.all(color: brandColors.hairline),
        ),
        child: Padding(
          padding: const EdgeInsets.all(UIConstants.paddingStandard),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Wrap(
                alignment: WrapAlignment.spaceBetween,
                crossAxisAlignment: WrapCrossAlignment.center,
                runSpacing: UIConstants.paddingCompact,
                spacing: UIConstants.paddingCompact,
                children: [
                  Text(
                    l10n.activityReplayTitle,
                    style: theme.textTheme.titleMedium,
                  ),
                  Wrap(
                    spacing: UIConstants.paddingCompact,
                    runSpacing: UIConstants.paddingCompact,
                    children: [
                      Semantics(
                        button: true,
                        label: _playing
                            ? l10n.activityReplayPause
                            : l10n.activityReplayPlay,
                        child: AdaptiveButton(
                          label: _playing
                              ? l10n.activityReplayPause
                              : l10n.activityReplayPlay,
                          onPressed: _togglePlay,
                          icon: AdaptiveIcon(
                            materialIcon: _playing
                                ? Icons.pause
                                : Icons.play_arrow,
                            cupertinoIcon: _playing
                                ? CupertinoIcons.pause_fill
                                : CupertinoIcons.play_arrow,
                            size: 20,
                          ),
                        ),
                      ),
                      AdaptiveButton(
                        label: l10n.activityReplayRecenter,
                        variant: AdaptiveButtonVariant.secondary,
                        onPressed: _recenter,
                        icon: const AdaptiveIcon(
                          materialIcon: Icons.my_location,
                          cupertinoIcon: CupertinoIcons.location,
                          size: 20,
                        ),
                      ),
                    ],
                  ),
                ],
              ),
              const SizedBox(height: UIConstants.paddingCompact),
              Semantics(
                container: true,
                explicitChildNodes: true,
                label: l10n.activityReplayControlsSemanticsLabel,
                child: Focus(
                  key: const ValueKey('activityReplayControlsFocus'),
                  focusNode: _controlsFocusNode,
                  canRequestFocus: true,
                  onKeyEvent: _onKeyEvent,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Text(
                        l10n.activityReplayScrubberLabel,
                        style: theme.textTheme.labelSmall,
                      ),
                      Semantics(
                        slider: true,
                        label: l10n.activityReplayScrubberLabel,
                        value: valueText,
                        child: SizedBox(
                          height: kMinInteractiveDimension,
                          child: PlatformUtils.isApplePlatform
                              ? CupertinoSlider(
                                  value: scrubValue,
                                  min: 0,
                                  max: maxDuration,
                                  activeColor: colors.primary,
                                  onChanged: _durationMs > 0
                                      ? (value) => _seekToElapsed(
                                          value,
                                          ReplaySeekSource.user,
                                        )
                                      : null,
                                )
                              : Slider(
                                  key: const ValueKey('activityReplayScrubber'),
                                  value: scrubValue,
                                  min: 0,
                                  max: maxDuration,
                                  semanticFormatterCallback: (_) => valueText,
                                  onChanged: _durationMs > 0
                                      ? (value) => _seekToElapsed(
                                          value,
                                          ReplaySeekSource.user,
                                        )
                                      : null,
                                ),
                        ),
                      ),
                      const SizedBox(height: UIConstants.paddingCompact),
                      Text(
                        l10n.activityReplaySpeedLabel,
                        style: theme.textTheme.labelSmall,
                      ),
                      const SizedBox(height: UIConstants.paddingSmall),
                      Wrap(
                        spacing: UIConstants.paddingSmall,
                        runSpacing: UIConstants.paddingSmall,
                        children: [
                          for (final option in replaySpeeds)
                            Semantics(
                              button: true,
                              selected: _speed == option,
                              label: l10n.activityReplaySpeedOption(option),
                              child: AdaptiveButton(
                                label: '${option}x',
                                variant: _speed == option
                                    ? AdaptiveButtonVariant.primary
                                    : AdaptiveButtonVariant.secondary,
                                onPressed: () => _changeSpeed(option),
                              ),
                            ),
                        ],
                      ),
                      if (route.splits.isNotEmpty) ...[
                        const SizedBox(height: UIConstants.paddingCompact),
                        Text(
                          l10n.activityReplayJumpToSplit,
                          style: theme.textTheme.labelSmall,
                        ),
                        const SizedBox(height: UIConstants.paddingSmall),
                        Wrap(
                          spacing: UIConstants.paddingSmall,
                          runSpacing: UIConstants.paddingSmall,
                          children: [
                            for (
                              var index = 0;
                              index < route.splits.length;
                              index++
                            )
                              Semantics(
                                button: true,
                                selected: activeSplitIndex == index,
                                child: AdaptiveButton(
                                  label: l10n.activityReplaySplitOption(
                                    route.splits[index].index,
                                  ),
                                  variant: activeSplitIndex == index
                                      ? AdaptiveButtonVariant.primary
                                      : AdaptiveButtonVariant.secondary,
                                  onPressed: () => _jumpToSplitIndex(index),
                                ),
                              ),
                          ],
                        ),
                      ],
                      const SizedBox(height: UIConstants.paddingCompact),
                      Wrap(
                        spacing: UIConstants.paddingStandard,
                        runSpacing: UIConstants.paddingCompact,
                        children: [
                          _ReplaySwitch(
                            label: l10n.activityReplayFollow,
                            value: _follow,
                            onChanged: _setFollow,
                          ),
                          _ReplaySwitch(
                            label: l10n.activityReplayReducedMotion,
                            value: _reducedMotion,
                            onChanged: _setReducedMotion,
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
              ),
              const SizedBox(height: UIConstants.paddingStandard),
              Semantics(
                container: true,
                explicitChildNodes: true,
                label: l10n.activityReplayHudSemanticsLabel,
                child: Wrap(
                  spacing: UIConstants.paddingCompact,
                  runSpacing: UIConstants.paddingCompact,
                  children: [
                    for (final row in hudRows)
                      _HudTile(label: row.label, value: row.value),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ReplaySwitch extends StatelessWidget {
  const _ReplaySwitch({
    required this.label,
    required this.value,
    required this.onChanged,
  });

  final String label;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Semantics(
      container: true,
      label: label,
      toggled: value,
      onTap: () => onChanged(!value),
      excludeSemantics: true,
      child: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: () => onChanged(!value),
        child: ConstrainedBox(
          constraints: const BoxConstraints(
            minHeight: kMinInteractiveDimension,
            minWidth: kMinInteractiveDimension,
          ),
          child: Wrap(
            spacing: UIConstants.paddingCompact,
            runSpacing: UIConstants.paddingSmall,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              Text(label, style: theme.textTheme.bodySmall),
              if (PlatformUtils.isApplePlatform)
                CupertinoSwitch(value: value, onChanged: onChanged)
              else
                Switch(value: value, onChanged: onChanged),
            ],
          ),
        ),
      ),
    );
  }
}

class _HudTile extends StatelessWidget {
  const _HudTile({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    return Semantics(
      container: true,
      label: '$label: $value',
      excludeSemantics: true,
      child: DecoratedBox(
        decoration: BoxDecoration(
          color: colors.surface,
          borderRadius: BorderRadius.circular(AppThemeTokens.radiusInput),
          border: Border.all(color: colors.outlineVariant),
        ),
        child: Padding(
          padding: const EdgeInsets.symmetric(
            horizontal: UIConstants.paddingCompact,
            vertical: UIConstants.paddingSmall,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: theme.textTheme.labelSmall),
              Text(
                value,
                style: theme.textTheme.titleSmall?.copyWith(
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
