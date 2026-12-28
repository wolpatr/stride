/**
 * Map provider seam. Activity and Home surfaces render GPS tracks, and the
 * heatmap renders the density of the user's routes, through this abstraction so
 * the concrete mapping library (Leaflet, MapLibre, MapTiler, …)
 * can be swapped — or omitted entirely on minimal builds — without touching any
 * view. Self-hosted instances run the default no-op until a provider is
 * registered during bootstrap.
 *
 * This module intentionally ships no mapping dependency; it defines only the
 * contract and registration seam.
 */
import { createProviderSeam } from '@/composables/createProviderSeam'

/** A single geographic coordinate in decimal degrees. */
export interface GeoPoint {
  /** Latitude in decimal degrees. */
  lat: number
  /** Longitude in decimal degrees. */
  lng: number
}

/** A polyline track plus optional start/finish emphasis markers. */
export interface MapTrack {
  /** Ordered coordinates forming the route polyline. */
  points: GeoPoint[]
  /** Optional start point, emphasised with a distinct (green) marker. */
  start?: GeoPoint
  /** Optional finish point, emphasised with a distinct (red) marker. */
  finish?: GeoPoint
}

/** A metric that can colour the route gradient. */
export type MapGradientMetric = 'pace' | 'speed' | 'hr'

/** One route sample with its timeline and privacy-filtered metric values. */
export interface MapSample {
  /** Latitude in decimal degrees. */
  lat: number
  /** Longitude in decimal degrees. */
  lng: number
  /** Elapsed time from the activity start, in milliseconds. */
  offsetMs: number
  /** Cumulative distance from the start, in metres, or `null` when unknown. */
  distance: number | null
  /** Cumulative distance for chart alignment, or `null` when the distance stream has none. */
  chartDistance: number | null
  /** Elevation in metres, or `null` when hidden or unknown. */
  elevation: number | null
  /** Speed in metres per second, or `null` when hidden or unknown. */
  speed: number | null
  /** Pace in seconds per metre, or `null` when hidden or unknown. */
  pace: number | null
  /** Heart rate in bpm, or `null` when hidden or unknown. */
  heartRate: number | null
}

/** One numbered split marker on the route. */
export interface MapSplit {
  /** One-based split number. */
  index: number
  /** Sample index at the split boundary. */
  sampleIndex: number
  /** Position on the route. */
  point: GeoPoint
  /** Cumulative distance at the split, in metres. */
  distance: number
  /** Cumulative elapsed time at the split, in seconds. */
  elapsedSeconds: number
  /** Average pace of the split, in seconds per metre, or `null`. */
  pace: number | null
  /** Average speed of the split, in metres per second, or `null`. */
  speed: number | null
  /** Average heart rate of the split, in bpm, or `null`. */
  hr: number | null
}

/** A bin of a metric gradient with its display label and colour. */
export interface MapGradientBin {
  /** Lower bound in the metric's raw stream units. */
  min: number
  /** Upper bound in the metric's raw stream units. */
  max: number
  /** Formatted legend label. */
  label: string
  /** Colour of the bin. */
  color: string
}

/** A contiguous run of route points sharing one gradient bin. */
export interface MapGradientSegment {
  /** Points of the run. */
  points: GeoPoint[]
  /** Zero-based bin index. */
  bin: number
}

/** A computed route gradient for one metric. */
export interface MapGradient {
  /** The metric shown. */
  metric: MapGradientMetric
  /** Contiguous runs coloured by bin. */
  segments: MapGradientSegment[]
  /** Legend bins, ordered low to high. */
  bins: MapGradientBin[]
  /** Display unit of the metric (e.g. `min/km`, `km/h`, `bpm`). */
  unit: string
}

/** Route data for the rich activity detail map. */
export interface MapActivityRoute {
  /** Privacy-filtered route samples. */
  samples: MapSample[]
  /** Sample indices at which a pause gap starts a new line segment. */
  breaks: number[]
  /** Split markers derived from laps or automatic distance splits. */
  splits: MapSplit[]
  /** Metric gradients computed on demand. */
  gradients: Partial<Record<MapGradientMetric, MapGradient>>
}

/** The travelled and remaining route runs drawn during replay. */
export interface MapReplayRoute {
  /** Contiguous point runs from the start to the playhead. */
  travelled: GeoPoint[][]
  /** Contiguous point runs from the playhead to the finish. */
  remaining: GeoPoint[][]
}

/** Options for moving the replay playhead marker. */
export interface MapReplayPositionOptions {
  /** Whether the camera should keep the marker centred. */
  follow?: boolean
  /** Whether a camera move may animate; `false` jumps immediately (e.g. reduced motion). */
  animate?: boolean
}

/** One activity marker on an overview map. */
export interface MapActivityMarker {
  /** Stable activity id. */
  id: string
  /** Geographic position of the marker. */
  point: GeoPoint
  /** Localized accessible label and title. */
  label: string
  /** Whether this marker is the selected activity. */
  selected?: boolean
}

/** Options controlling a single map render. */
export interface MapRenderOptions {
  /** The track to display. */
  track: MapTrack
  /** Activity markers for an overview map (e.g. the activity list map view). */
  markers?: readonly MapActivityMarker[]
  /** Called when the user activates an activity marker. */
  onSelectMarker?: (id: string) => void
  /** Whether the map responds to pan/zoom. Defaults to provider preference. */
  interactive?: boolean
  /** Rich activity route data; providers without rich support render {@link MapTrack}. */
  route?: MapActivityRoute | null
  /** Active metric gradient, or `null` for the plain brand route. */
  metric?: MapGradientMetric | null
  /** Selected route sample index, or `null` when nothing is selected. */
  selectedIndex?: number | null
  /** One-based number of the selected split, or `null` when no split is selected. */
  selectedSplitIndex?: number | null
  /** Called when the user selects a route sample, or `null` on deselect. */
  onSelectIndex?: (index: number | null) => void
  /** Called when the user clicks a route sample, even when it was already selected. */
  onActivateIndex?: (index: number) => void
  /** Called when the user selects a split marker, with its one-based number, or `null`. */
  onSelectSplit?: (splitIndex: number | null) => void
  /** Builds the tooltip content for a selected route sample. */
  renderTooltip?: (index: number) => HTMLElement | null
  /** Builds the tooltip content for a split marker. */
  renderSplitTooltip?: (splitIndex: number) => HTMLElement | null
  /** Called when the rendering context is lost (e.g. WebGL context loss). */
  onContextLost?: () => void
  /** Called when the vector style fails to load. */
  onStyleLoadError?: () => void
  /** Called when the vector style finishes loading. */
  onStyleLoad?: () => void
  /** Localized accessible labels for the route's start, finish and split markers. */
  labels?: {
    /** Label of the start marker. */
    start?: string
    /** Label of the finish marker. */
    finish?: string
    /** Builds the label and tooltip title of a split marker. */
    split?: (index: number) => string
    /** Accessible label of the replay playhead marker. */
    replay?: string
  }
}

/** Imperative handle to a mounted map, returned by {@link MapProvider.mount}. */
export interface MapInstance {
  /** Re-renders the map with new options (e.g. after data refresh). */
  update(options: MapRenderOptions): void
  /** Re-fits the viewport to the current track (e.g. after the user panned). */
  recenter(): void
  /** Updates the selected sample without treating it as a user selection. */
  setSelection?(index: number | null): void
  /** Updates the selected split without treating it as a user selection. */
  setSplitSelection?(splitIndex: number | null): void
  /** Replaces the travelled/remaining replay route, or clears it with `null`. */
  setReplayRoute?(route: MapReplayRoute | null): void
  /** Moves (or clears, with `null`) the replay marker and optionally follows it. */
  setReplayPosition?(point: GeoPoint | null, options?: MapReplayPositionOptions): void
  /** Tells the renderer its container changed size (e.g. entering fullscreen). */
  resize?(): void
  /** Tears down the map and releases resources. */
  destroy(): void
}

/** The visible part of a map: its zoom level and its edges in decimal degrees. */
export interface MapViewport {
  /** Zoom level, Web Mercator with 256-pixel tiles. */
  zoom: number
  /** Western edge; can pass -180 when the map shows a wrapped copy of the world. */
  west: number
  /** Southern edge. */
  south: number
  /** Eastern edge; can pass 180 when the map shows a wrapped copy of the world. */
  east: number
  /** Northern edge. */
  north: number
}

/** One weighted point of a heatmap. */
export interface HeatPoint {
  /** Latitude in decimal degrees. */
  lat: number
  /** Longitude in decimal degrees. */
  lng: number
  /** Intensity, from 0 to 1. */
  weight: number
}

/** Options of a heatmap render. */
export interface HeatmapRenderOptions {
  /** Called once after mounting and after every pan or zoom ends, with the visible viewport. */
  onViewportChange: (viewport: MapViewport) => void
}

/** Imperative handle to a mounted heatmap, returned by {@link MapProvider.mountHeatmap}. */
export interface HeatmapInstance {
  /**
   * Replaces the drawn points, each the centre of a square cell of a grid.
   *
   * @param points - The weighted points.
   * @param cellSizePx - Side of a cell in screen pixels at the zoom the grid was built for, which sizes the dots.
   */
  setPoints(points: HeatPoint[], cellSizePx: number): void
  /** Fits the view to a box given as `[[south, west], [north, east]]`. */
  fitBounds(bounds: [[number, number], [number, number]]): void
  /** Tears down the map and releases resources. */
  destroy(): void
}

/**
 * Pluggable map renderer.
 *
 * @property name - Stable identifier of the concrete implementation.
 * @property mount - Mounts a track map into `target` and returns its handle.
 * @property mountHeatmap - Mounts an interactive heatmap into `target` and returns its handle.
 */
export interface MapProvider {
  readonly name: string
  mount(target: HTMLElement, options: MapRenderOptions): MapInstance
  mountHeatmap(target: HTMLElement, options: HeatmapRenderOptions): HeatmapInstance
}

/**
 * Default provider used until a real one is registered. It renders nothing and
 * reports as unavailable so consumers can show a fallback surface instead.
 */
const noopMapProvider: MapProvider = {
  name: 'noop',
  mount() {
    return {
      update() {},
      recenter() {},
      setSelection() {},
      setSplitSelection() {},
      setReplayRoute() {},
      setReplayPosition() {},
      resize() {},
      destroy() {},
    }
  },
  mountHeatmap() {
    return {
      setPoints() {},
      fitBounds() {},
      destroy() {},
    }
  },
}

const seam = createProviderSeam<MapProvider>(noopMapProvider)

/**
 * Registers the active map provider. Call once during bootstrap on deployments
 * that bundle a mapping library.
 *
 * @param next - The provider to install.
 */
export function setMapProvider(next: MapProvider): void {
  seam.set(next)
}

/** Result of {@link useMapProvider}. */
export interface UseMapProvider {
  /** The active provider (the no-op when none is registered). */
  provider: MapProvider
  /** `true` when a real provider has been registered. */
  isAvailable: boolean
}

/**
 * Map provider hook.
 *
 * @returns The active provider plus an availability flag for fallback UI.
 */
export function useMapProvider(): UseMapProvider {
  return {
    provider: seam.get(),
    isAvailable: seam.isRegistered(),
  }
}
