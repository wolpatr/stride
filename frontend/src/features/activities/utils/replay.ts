import type {
  GeoPoint,
  MapActivityRoute,
  MapReplayPositionOptions,
  MapReplayRoute,
  MapSample,
  MapSplit,
} from '@/composables/useMapProvider'
import type { UnitKey } from '@/i18n'

import type { Activity, ActivityType } from '../types'

import { formatNumber } from '@/utils/formatNumber'

import { activityTypeUsesPace } from './activityType'
import {
  distanceToDisplay,
  formatDistance,
  formatElevation,
  formatHmsDuration,
  formatPace,
  formatSpeed,
  type FormattedMetric,
  type Units,
} from './format'

/** Playback speed multipliers offered by the replay controls. */
export const REPLAY_SPEEDS = [1, 2, 4, 8] as const

/** A supported replay playback speed multiplier. */
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number]

/** The plain, non-reactive replay playback state machine. */
export interface ReplayState {
  /** Current playhead position along the activity timeline, in milliseconds. */
  elapsedMs: number
  /** Total replayable duration, in milliseconds. */
  durationMs: number
  /** Whether playback is advancing. */
  playing: boolean
  /** Playback speed multiplier. */
  speed: ReplaySpeed
}

/** The interpolated route and metric values at a replay time. */
export interface LocatedReplaySample {
  /** Index of the sample at or before the replay time. */
  index: number
  /** Index of the sample at or after the replay time. */
  nextIndex: number
  /** Interpolation ratio from {@link index} to {@link nextIndex}, in `0..1`. */
  ratio: number
  /** The replay time itself, in milliseconds. */
  elapsedMs: number
  /** Interpolated geographic position, or the held sample position across a pause. */
  point: GeoPoint
  /** Interpolated cumulative distance in metres, or `null` when hidden/unknown. */
  distance: number | null
  /** Interpolated chart-distance in metres, or `null` when unknown. */
  chartDistance: number | null
  /** Interpolated elevation in metres, or `null` when hidden/unknown. */
  elevation: number | null
  /** Interpolated speed in metres per second, or `null` when hidden/unknown. */
  speed: number | null
  /** Interpolated pace in seconds per metre, or `null` when hidden/unknown. */
  pace: number | null
  /** Interpolated heart rate in bpm, or `null` when hidden/unknown. */
  heartRate: number | null
}

/** One formatted HUD row shown during replay. */
export interface ReplayHudRow {
  /** i18n key of the row label. */
  labelKey: string
  /** Formatted value, including its unit when applicable. */
  value: string
}

/** Imperative map driver that replay calls each frame without reactive re-renders. */
export interface ReplayMapDriver {
  /** Moves (or clears) the playhead marker on the map. */
  setPosition(point: GeoPoint | null, options?: MapReplayPositionOptions): void
  /** Replaces (or clears) the travelled/remaining replay route on the map. */
  setRoute(route: MapReplayRoute | null): void
  /** Re-fits the camera to the whole route when replay is disengaged. */
  recenter(): void
}

/** Callback source of a playhead update: replay controls/playback or an external chart/map seek. */
export type ReplaySeekSource = 'user' | 'external'

/** A playhead update emitted for reactive HUD/chart selection synchronization. */
export interface ReplayPlayhead {
  /** Current replay time, in milliseconds. */
  elapsedMs: number
  /** Lower route sample index at the replay time. */
  sampleIndex: number
  /** Index of the current split, or `null` when there are no splits. */
  splitIndex: number | null
  /** Whether this update should also drive the synced selected split/sample. */
  source: ReplaySeekSource
}

/**
 * The timeline duration of a route, in milliseconds.
 *
 * @param samples - The route samples.
 * @returns The last sample's offset in milliseconds, never negative.
 */
export function replayDurationMs(samples: readonly MapSample[]): number {
  const last = samples[samples.length - 1]
  return last ? Math.max(0, last.offsetMs) : 0
}

/**
 * Builds a fresh paused replay state for a duration.
 *
 * @param durationMs - Total replay duration in milliseconds.
 * @returns A paused state at the start of the activity.
 */
export function createReplayState(durationMs: number): ReplayState {
  return { elapsedMs: 0, durationMs: Math.max(0, durationMs), playing: false, speed: 1 }
}

/**
 * Starts replay playback, restarting from the beginning when the playhead is at the end.
 *
 * @param state - Current replay state.
 * @returns The playing state.
 */
export function playReplay(state: ReplayState): ReplayState {
  if (state.durationMs <= 0) {
    return state
  }
  const atEnd = state.elapsedMs >= state.durationMs
  return { ...state, elapsedMs: atEnd ? 0 : state.elapsedMs, playing: true }
}

/**
 * Pauses replay playback.
 *
 * @param state - Current replay state.
 * @returns The paused state.
 */
export function pauseReplay(state: ReplayState): ReplayState {
  return state.playing ? { ...state, playing: false } : state
}

/**
 * Changes the playback speed.
 *
 * @param state - Current replay state.
 * @param speed - The new speed multiplier.
 * @returns The state with the new speed.
 */
export function setReplaySpeed(state: ReplayState, speed: ReplaySpeed): ReplayState {
  return { ...state, speed }
}

/**
 * Seeks the replay playhead to a time, clamped to the activity timeline.
 *
 * @param state - Current replay state.
 * @param elapsedMs - Target time in milliseconds.
 * @returns The sought state, keeping the current play/pause flag.
 */
export function seekReplay(state: ReplayState, elapsedMs: number): ReplayState {
  const target = Number.isFinite(elapsedMs) ? elapsedMs : 0
  return { ...state, elapsedMs: Math.min(Math.max(target, 0), state.durationMs) }
}

/**
 * Advances the playhead by a real-time delta multiplied by the playback speed.
 *
 * @param state - Current replay state.
 * @param deltaMs - Elapsed wall-clock time since the previous tick, in milliseconds.
 * @returns The advanced state; playback stops when it reaches the end.
 */
export function advanceReplay(state: ReplayState, deltaMs: number): ReplayState {
  if (!state.playing) {
    return state
  }
  const next = Math.min(state.durationMs, state.elapsedMs + Math.max(0, deltaMs) * state.speed)
  return { ...state, elapsedMs: next, playing: next < state.durationMs }
}

/**
 * Seeks the playhead to a split's elapsed time.
 *
 * @param state - Current replay state.
 * @param split - The split to jump to.
 * @returns The sought state.
 */
export function jumpReplayToSplit(
  state: ReplayState,
  split: Pick<MapSplit, 'elapsedSeconds'>,
): ReplayState {
  return seekReplay(state, split.elapsedSeconds * 1000)
}

/** Interpolates two optional channel values, keeping privacy-hidden `null`s absent. */
function interpolateChannel(a: number | null, b: number | null, ratio: number): number | null {
  const aValid = a !== null && Number.isFinite(a)
  const bValid = b !== null && Number.isFinite(b)
  if (aValid && bValid) {
    return a + (b - a) * ratio
  }
  if (aValid) {
    return a
  }
  return bValid ? b : null
}

/** Whether a sample carries finite coordinates. */
function hasPosition(sample: MapSample): boolean {
  return Number.isFinite(sample.lat) && Number.isFinite(sample.lng)
}

/**
 * Builds the located result at one sample without interpolation.
 *
 * @param samples - The route samples.
 * @param index - The sample index.
 * @param elapsedMs - The replay time in milliseconds.
 * @returns The located sample, or `null` when the sample has no position.
 */
function locatedAtSample(
  samples: readonly MapSample[],
  index: number,
  elapsedMs: number,
): LocatedReplaySample | null {
  const sample = samples[index]
  if (!sample || !hasPosition(sample)) {
    return null
  }
  return {
    index,
    nextIndex: index,
    ratio: 0,
    elapsedMs,
    point: { lat: sample.lat, lng: sample.lng },
    distance: sample.distance,
    chartDistance: sample.chartDistance,
    elevation: sample.elevation,
    speed: sample.speed,
    pace: sample.pace,
    heartRate: sample.heartRate,
  }
}

/**
 * Locates the interpolated route position and metric values at a replay time.
 *
 * Positions and visible channels interpolate linearly between the surrounding samples; a pause
 * break holds the previous sample's position until the next sample's time so the marker never
 * cuts across a gap. Hidden (`null`) channels stay `null`.
 *
 * @param samples - Privacy-filtered route samples.
 * @param elapsedMs - Replay time in milliseconds.
 * @param breaks - Indices where a pause gap begins a new route segment.
 * @returns The interpolated sample values, or `null` when there are no positioned samples.
 */
export function locateReplaySample(
  samples: readonly MapSample[],
  elapsedMs: number,
  breaks: readonly number[] = [],
): LocatedReplaySample | null {
  if (samples.length === 0) {
    return null
  }
  const first = samples[0]!
  if (elapsedMs <= first.offsetMs) {
    return locatedAtSample(samples, 0, elapsedMs)
  }
  const lastIndex = samples.length - 1
  const last = samples[lastIndex]!
  if (elapsedMs >= last.offsetMs) {
    return locatedAtSample(samples, lastIndex, elapsedMs)
  }
  let low = 0
  let high = lastIndex
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const sample = samples[middle]!
    if (sample.offsetMs < elapsedMs) {
      low = middle + 1
    } else if (sample.offsetMs > elapsedMs) {
      high = middle - 1
    } else {
      return locatedAtSample(samples, middle, elapsedMs)
    }
  }
  const nextIndex = low
  const index = Math.max(0, nextIndex - 1)
  const previous = samples[index]
  const next = samples[nextIndex]
  if (!previous || !next) {
    return locatedAtSample(samples, Math.min(Math.max(index, 0), lastIndex), elapsedMs)
  }
  if (!hasPosition(previous) || !hasPosition(next)) {
    return (
      locatedAtSample(samples, index, elapsedMs) ?? locatedAtSample(samples, nextIndex, elapsedMs)
    )
  }
  const span = next.offsetMs - previous.offsetMs
  const rawRatio = span > 0 ? (elapsedMs - previous.offsetMs) / span : 0
  const ratio = Math.min(Math.max(rawRatio, 0), 1)
  const effectiveRatio = breaks.includes(nextIndex) ? 0 : ratio
  return {
    index,
    nextIndex,
    ratio: effectiveRatio,
    elapsedMs,
    point: {
      lat: previous.lat + (next.lat - previous.lat) * effectiveRatio,
      lng: previous.lng + (next.lng - previous.lng) * effectiveRatio,
    },
    distance: interpolateChannel(previous.distance, next.distance, effectiveRatio),
    chartDistance: interpolateChannel(previous.chartDistance, next.chartDistance, effectiveRatio),
    elevation: interpolateChannel(previous.elevation, next.elevation, effectiveRatio),
    speed: interpolateChannel(previous.speed, next.speed, effectiveRatio),
    pace: interpolateChannel(previous.pace, next.pace, effectiveRatio),
    heartRate: interpolateChannel(previous.heartRate, next.heartRate, effectiveRatio),
  }
}

/** Returns a point copy of a sample. */
function pointOf(sample: MapSample): GeoPoint {
  return { lat: sample.lat, lng: sample.lng }
}

/** Whether two points are equal at display precision. */
function samePoint(a: GeoPoint, b: GeoPoint): boolean {
  return a.lat === b.lat && a.lng === b.lng
}

/** Appends a point to a run unless it duplicates the previous point. */
function pushPoint(run: GeoPoint[], point: GeoPoint): void {
  const previous = run[run.length - 1]
  if (!previous || !samePoint(previous, point)) {
    run.push({ lat: point.lat, lng: point.lng })
  }
}

/** A route's positioned sample points grouped by pause-separated segment. */
interface ReplayRouteSegment {
  /** First sample index of the segment. */
  start: number
  /** One-past-last sample index of the segment. */
  end: number
  /** Positioned points of the segment, in route order. */
  points: GeoPoint[]
}

/** Parses a route's samples into positioned pause-separated segments. */
function parseReplaySegments(
  route: Pick<MapActivityRoute, 'samples' | 'breaks'>,
): ReplayRouteSegment[] {
  const { samples, breaks } = route
  const starts = breaks.length > 0 && breaks[0] === 0 ? breaks : [0, ...breaks]
  const segments: ReplayRouteSegment[] = []
  starts.forEach((start, segmentIndex) => {
    const end = starts[segmentIndex + 1] ?? samples.length
    if (end <= start) {
      return
    }
    const points: GeoPoint[] = []
    for (let index = start; index < end; index += 1) {
      const sample = samples[index]
      if (sample && hasPosition(sample)) {
        points.push(pointOf(sample))
      }
    }
    if (points.length > 0) {
      segments.push({ start, end, points })
    }
  })
  return segments
}

/** Builds travelled and remaining runs from pre-parsed route segments. */
function buildGeometryFromSegments(
  segments: readonly ReplayRouteSegment[],
  located: LocatedReplaySample,
  position: GeoPoint,
): MapReplayRoute {
  const travelled: GeoPoint[][] = []
  const remaining: GeoPoint[][] = []

  segments.forEach(({ start, end, points: segmentPoints }) => {
    if (located.index >= end) {
      if (segmentPoints.length >= 2) {
        travelled.push(segmentPoints)
      }
      return
    }
    if (located.nextIndex <= start) {
      if (segmentPoints.length >= 2) {
        remaining.push(segmentPoints)
      }
      return
    }
    const localIndex = Math.min(Math.max(located.index - start, -1), end - start - 1)
    const localNext = Math.min(Math.max(located.nextIndex - start, 0), end - start)
    const travelledRun: GeoPoint[] = []
    for (let offset = 0; offset <= localIndex; offset += 1) {
      const point = segmentPoints[offset]
      if (point) {
        pushPoint(travelledRun, point)
      }
    }
    if (located.ratio > 0) {
      pushPoint(travelledRun, position)
    }
    if (travelledRun.length >= 2) {
      travelled.push(travelledRun)
    }
    const remainingRun: GeoPoint[] = []
    if (located.ratio > 0) {
      pushPoint(remainingRun, position)
    } else if (localIndex >= 0) {
      const anchor = segmentPoints[localIndex]
      if (anchor) {
        pushPoint(remainingRun, anchor)
      }
    }
    for (let offset = localNext; offset < segmentPoints.length; offset += 1) {
      const point = segmentPoints[offset]
      if (point) {
        pushPoint(remainingRun, point)
      }
    }
    if (remainingRun.length >= 2) {
      remaining.push(remainingRun)
    }
  })

  return { travelled, remaining }
}

/** Whether two samples carry the same timeline, position and metric values. */
function sameSample(a: MapSample, b: MapSample): boolean {
  return (
    a.lat === b.lat &&
    a.lng === b.lng &&
    a.offsetMs === b.offsetMs &&
    a.distance === b.distance &&
    a.chartDistance === b.chartDistance &&
    a.elevation === b.elevation &&
    a.speed === b.speed &&
    a.pace === b.pace &&
    a.heartRate === b.heartRate
  )
}

/** Whether two splits carry the same numbers, time and location. */
function sameSplit(a: MapSplit, b: MapSplit): boolean {
  return (
    a.index === b.index &&
    a.sampleIndex === b.sampleIndex &&
    a.point.lat === b.point.lat &&
    a.point.lng === b.point.lng &&
    a.distance === b.distance &&
    a.elapsedSeconds === b.elapsedSeconds &&
    a.pace === b.pace &&
    a.speed === b.speed &&
    a.hr === b.hr
  )
}

/**
 * Whether two route models carry identical replay content in their samples, breaks and splits.
 *
 * @param a - One route model, or `null`.
 * @param b - Another route model, or `null`.
 * @returns `true` when both are absent or their samples, breaks and splits match exactly.
 */
export function sameReplayRouteContent(
  a: Pick<MapActivityRoute, 'samples' | 'breaks' | 'splits'> | null | undefined,
  b: Pick<MapActivityRoute, 'samples' | 'breaks' | 'splits'> | null | undefined,
): boolean {
  if (!a || !b) {
    return !a && !b
  }
  if (a === b) {
    return true
  }
  if (
    a.samples.length !== b.samples.length ||
    a.breaks.length !== b.breaks.length ||
    a.splits.length !== b.splits.length
  ) {
    return false
  }
  for (let index = 0; index < a.samples.length; index += 1) {
    if (!sameSample(a.samples[index]!, b.samples[index]!)) {
      return false
    }
  }
  for (let index = 0; index < a.breaks.length; index += 1) {
    if (a.breaks[index] !== b.breaks[index]) {
      return false
    }
  }
  for (let index = 0; index < a.splits.length; index += 1) {
    if (!sameSplit(a.splits[index]!, b.splits[index]!)) {
      return false
    }
  }
  return true
}

/**
 * Prepares a reusable geometry builder for one route, parsing its segments once.
 *
 * @param route - The route model (samples and pause breaks).
 * @returns A function splitting the route into travelled and remaining runs at a replay time.
 */
export function prepareReplayGeometry(
  route: Pick<MapActivityRoute, 'samples' | 'breaks'>,
): (elapsedMs: number, overridePoint?: GeoPoint | null) => MapReplayRoute {
  const segments = parseReplaySegments(route)
  return (elapsedMs, overridePoint) => {
    const located = locateReplaySample(route.samples, elapsedMs, route.breaks)
    if (!located) {
      return { travelled: [], remaining: [] }
    }
    return buildGeometryFromSegments(segments, located, overridePoint ?? located.point)
  }
}

/**
 * Finds the split being traversed at a replay time.
 *
 * @param route - The route model with splits in timeline order.
 * @param elapsedMs - Replay time in milliseconds.
 * @returns The zero-based split index, or `null` when the route has no splits.
 */
export function currentSplitIndex(
  route: Pick<MapActivityRoute, 'splits'>,
  elapsedMs: number,
): number | null {
  const { splits } = route
  if (splits.length === 0) {
    return null
  }
  const timeSeconds = elapsedMs / 1000
  const index = splits.findIndex((split) => split.elapsedSeconds >= timeSeconds - 1e-6)
  return index >= 0 ? index : splits.length - 1
}

/**
 * Computes the chart x value of the replay playhead for the active chart basis.
 *
 * @param route - The route model.
 * @param elapsedMs - Replay time in milliseconds.
 * @param basis - Whether the chart x axis is distance or time.
 * @param activity - The activity (type and swimming conversion).
 * @param units - The viewer's unit system.
 * @returns The chart x value, or `null` when the playhead has no distance for a distance axis.
 */
export function replayChartX(
  route: Pick<MapActivityRoute, 'samples' | 'breaks'>,
  elapsedMs: number,
  basis: 'distance' | 'time',
  activity: Pick<Activity, 'activityType'>,
  units: Units,
): number | null {
  if (basis === 'time') {
    return elapsedMs / 60_000
  }
  const located = locateReplaySample(route.samples, elapsedMs, route.breaks)
  if (!located || located.chartDistance === null) {
    return null
  }
  return distanceToDisplay(located.chartDistance, activity.activityType, units)
}

/** Formats a metric with its localised unit. */
function withUnit(metric: FormattedMetric, unitLabel: (unit: UnitKey) => string): string {
  return metric.unit === null ? metric.value : `${metric.value} ${unitLabel(metric.unit)}`
}

/**
 * Builds the current-stat HUD rows for a replay sample, omitting privacy-hidden channels.
 *
 * @param located - The interpolated replay sample.
 * @param activity - The activity (type for pace/speed units).
 * @param units - The viewer's unit system.
 * @param unitLabel - Resolves a unit key to its localised symbol.
 * @returns Formatted HUD rows in elapsed, distance, pace/speed, elevation, HR order.
 */
export function buildReplayHudRows(
  located: LocatedReplaySample,
  activity: Pick<Activity, 'activityType'>,
  units: Units,
  unitLabel: (unit: UnitKey) => string,
): ReplayHudRow[] {
  const type: ActivityType = activity.activityType
  const usesPace = activityTypeUsesPace(type)
  const rows: ReplayHudRow[] = [
    {
      labelKey: 'activities.replay.elapsed',
      value: formatHmsDuration(located.elapsedMs / 1000),
    },
  ]
  if (located.distance !== null) {
    rows.push({
      labelKey: 'activities.replay.distance',
      value: withUnit(formatDistance(located.distance, type, units), unitLabel),
    })
  }
  if (usesPace && located.pace !== null) {
    rows.push({
      labelKey: 'activities.replay.pace',
      value: withUnit(formatPace(located.pace, type, units), unitLabel),
    })
  } else if (!usesPace && located.speed !== null) {
    rows.push({
      labelKey: 'activities.replay.speed',
      value: withUnit(formatSpeed(located.speed, type, units), unitLabel),
    })
  }
  if (located.elevation !== null) {
    rows.push({
      labelKey: 'activities.replay.elevation',
      value: withUnit(formatElevation(located.elevation, units), unitLabel),
    })
  }
  if (located.heartRate !== null) {
    rows.push({
      labelKey: 'activities.replay.heartRate',
      value: `${formatNumber(located.heartRate)} ${unitLabel('bpm')}`,
    })
  }
  return rows
}
