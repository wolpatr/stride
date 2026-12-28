/**
 * Pure route-to-MapLibre helpers: feature collections, layer specifications and
 * nearest-sample lookup. Kept free of the MapLibre runtime so layer and
 * selection behaviour can be unit-tested without WebGL.
 */
import type { LayerSpecification, Map as MapLibreMap } from 'maplibre-gl'
import type { FeatureCollection, LineString } from 'geojson'

import type {
  GeoPoint,
  MapActivityMarker,
  MapActivityRoute,
  MapGradient,
  MapSample,
  MapTrack,
} from '@/composables/useMapProvider'

/** Layer ids of the activity route, in bottom-to-top draw order. */
export const ROUTE_LAYER_IDS = {
  casing: 'stride-route-casing',
  base: 'stride-route-base',
  gradient: 'stride-route-gradient',
  chevrons: 'stride-route-chevrons',
} as const

/** GeoJSON source ids of the activity route. */
export const ROUTE_SOURCE_IDS = {
  route: 'stride-route',
  gradient: 'stride-route-gradient',
} as const

/** GeoJSON source ids of the replay route layers. */
export const REPLAY_SOURCE_IDS = {
  travelled: 'stride-replay-travelled',
  remaining: 'stride-replay-remaining',
} as const

/** Layer ids of the replay route layers, in draw order. */
export const REPLAY_LAYER_IDS = {
  remaining: 'stride-replay-remaining',
  travelled: 'stride-replay-travelled',
} as const

/** Symbol image id of the direction chevron. */
export const CHEVRON_IMAGE_ID = 'stride-route-chevron'

/** Colours used by {@link buildRouteLayers}. */
export interface RouteLayerColors {
  /** Contrast casing colour. */
  casing: string
  /** Base route brand colour. */
  base: string
  /** Ordered gradient bin colours, low to high. */
  gradient: readonly string[]
}

/** Returns whether the browser can create the WebGL2 context MapLibre requires. */
export function supportsWebGl2(): boolean {
  if (typeof document === 'undefined') {
    return false
  }
  try {
    const canvas = document.createElement('canvas')
    return canvas.getContext('webgl2') !== null
  } catch {
    return false
  }
}

/** Converts a track's points to a GeoJSON coordinate ring. */
function toCoordinates(points: readonly GeoPoint[]): [number, number][] {
  return points.map((point) => [point.lng, point.lat])
}

/**
 * Splits route samples at pause breaks into contiguous point runs.
 *
 * @param route - The route model.
 * @returns The contiguous runs, each with at least one point.
 */
export function routeSegments(route: MapActivityRoute): GeoPoint[][] {
  if (route.samples.length === 0) {
    return []
  }
  const starts = route.breaks.length > 0 ? route.breaks : [0]
  const segments: GeoPoint[][] = []
  starts.forEach((start, index) => {
    const end = starts[index + 1] ?? route.samples.length
    const points = route.samples
      .slice(start, end)
      .map((sample) => ({ lat: sample.lat, lng: sample.lng }))
    if (points.length > 0) {
      segments.push(points)
    }
  })
  return segments
}

/** Builds the base route LineString features, split at pauses. */
export function buildRouteLineFeatures(
  route: MapActivityRoute | null | undefined,
  track: MapTrack,
): FeatureCollection<LineString> {
  const segments =
    route && route.samples.length > 0
      ? routeSegments(route)
      : track.points.length > 0
        ? [track.points]
        : []
  return {
    type: 'FeatureCollection',
    features: segments
      .filter((segment) => segment.length >= 2)
      .map((segment) => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: toCoordinates(segment) },
      })),
  }
}

/**
 * Builds LineString features for contiguous replay route runs.
 *
 * @param runs - Contiguous point runs (travelled or remaining).
 * @returns The feature collection with one feature per run of at least two points.
 */
export function buildReplayLineFeatures(
  runs: readonly GeoPoint[][],
): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: runs
      .filter((run) => run.length >= 2)
      .map((run) => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'LineString', coordinates: toCoordinates(run) },
      })),
  }
}

/**
 * Builds the replay route layers: the remaining route muted below the highlighted travelled route.
 *
 * @param colors - Colours for the travelled and remaining lines.
 * @returns The replay layer specifications.
 */
export function buildReplayLayers(colors: {
  travelled: string
  remaining: string
}): LayerSpecification[] {
  return [
    {
      id: REPLAY_LAYER_IDS.remaining,
      type: 'line',
      source: REPLAY_SOURCE_IDS.remaining,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': colors.remaining,
        'line-opacity': 0.35,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 14, 4.5, 16, 6],
      },
    },
    {
      id: REPLAY_LAYER_IDS.travelled,
      type: 'line',
      source: REPLAY_SOURCE_IDS.travelled,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': colors.travelled,
        'line-opacity': 1,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 3.5, 14, 6, 16, 8],
      },
    },
  ]
}

/** Builds the gradient LineString features, one per contiguous bin run. */
export function buildGradientLineFeatures(
  gradient: MapGradient | null | undefined,
): FeatureCollection<LineString> {
  return {
    type: 'FeatureCollection',
    features: (gradient?.segments ?? [])
      .filter((segment) => segment.points.length >= 2)
      .map((segment) => ({
        type: 'Feature',
        properties: { bin: segment.bin },
        geometry: { type: 'LineString', coordinates: toCoordinates(segment.points) },
      })),
  }
}

/** Builds the data-driven line colour expression for gradient bins, or the fallback colour when there are none. */
export function buildGradientColorExpression(
  colors: readonly string[],
  fallback: string,
): string | unknown[] {
  if (colors.length === 0) {
    return fallback
  }
  const expression: unknown[] = ['match', ['get', 'bin']]
  colors.forEach((color, index) => {
    expression.push(index, color)
  })
  expression.push(fallback)
  return expression
}

/**
 * Builds the MapLibre layer list in bottom-to-top order.
 *
 * @param colors - The route casing, base and gradient colours.
 * @returns The layer specifications: casing, base route, metric gradient and direction chevrons.
 */
export function buildRouteLayers(colors: RouteLayerColors): LayerSpecification[] {
  const gradientMatch = buildGradientColorExpression(colors.gradient, colors.base)

  return [
    {
      id: ROUTE_LAYER_IDS.casing,
      type: 'line',
      source: ROUTE_SOURCE_IDS.route,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': colors.casing,
        'line-opacity': 0.55,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 5, 14, 8, 16, 11],
      },
    },
    {
      id: ROUTE_LAYER_IDS.base,
      type: 'line',
      source: ROUTE_SOURCE_IDS.route,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': colors.base,
        'line-opacity': 1,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 14, 4.5, 16, 6],
      },
    },
    {
      id: ROUTE_LAYER_IDS.gradient,
      type: 'line',
      source: ROUTE_SOURCE_IDS.gradient,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: {
        'line-color': gradientMatch as never,
        'line-opacity': 1,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.5, 14, 4.5, 16, 6],
      },
    },
    {
      id: ROUTE_LAYER_IDS.chevrons,
      type: 'symbol',
      source: ROUTE_SOURCE_IDS.route,
      minzoom: 14,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 150,
        'icon-image': CHEVRON_IMAGE_ID,
        'icon-size': 0.8,
        'icon-rotate': 0,
        'icon-allow-overlap': false,
        'icon-ignore-placement': true,
      },
    },
  ]
}

/** Finds the route sample nearest a geographic position, weighting longitude by latitude. */
export function nearestSampleIndex(
  samples: readonly MapSample[],
  lng: number,
  lat: number,
): number | null {
  if (samples.length === 0) {
    return null
  }
  const cosLat = Math.cos((lat * Math.PI) / 180)
  let bestIndex = 0
  let bestDistance = Number.POSITIVE_INFINITY
  samples.forEach((sample, index) => {
    const dLat = sample.lat - lat
    const dLng = (sample.lng - lng) * cosLat
    const distance = dLat * dLat + dLng * dLng
    if (distance < bestDistance) {
      bestDistance = distance
      bestIndex = index
    }
  })
  return bestIndex
}

/**
 * Computes the bounding box of a route or track.
 *
 * @param route - The rich route, when present.
 * @param track - The basic track.
 * @returns `[[south, west], [north, east]]`, or `null` when there are no points.
 */
export function boundsOfRoute(
  route: MapActivityRoute | null | undefined,
  track: MapTrack,
): [[number, number], [number, number]] | null {
  const points: GeoPoint[] = []
  if (route && route.samples.length > 0) {
    points.push(...route.samples, ...route.splits.map((split) => split.point))
  } else {
    points.push(...track.points)
  }
  if (track.start) {
    points.push(track.start)
  }
  if (track.finish) {
    points.push(track.finish)
  }
  const first = points[0]
  if (!first) {
    return null
  }
  let south = first.lat
  let north = first.lat
  let west = first.lng
  let east = first.lng
  for (const point of points) {
    south = Math.min(south, point.lat)
    north = Math.max(north, point.lat)
    west = Math.min(west, point.lng)
    east = Math.max(east, point.lng)
  }
  return [
    [south, west],
    [north, east],
  ]
}

/**
 * Computes the bounding box covering activity overview markers.
 *
 * @param markers - The activity markers.
 * @returns `[[south, west], [north, east]]`, or `null` when there are no markers.
 */
export function boundsOfMarkers(
  markers: readonly MapActivityMarker[],
): [[number, number], [number, number]] | null {
  const first = markers[0]
  if (!first) {
    return null
  }
  let south = first.point.lat
  let north = first.point.lat
  let west = first.point.lng
  let east = first.point.lng
  for (const marker of markers) {
    south = Math.min(south, marker.point.lat)
    north = Math.max(north, marker.point.lat)
    west = Math.min(west, marker.point.lng)
    east = Math.max(east, marker.point.lng)
  }
  return [
    [south, west],
    [north, east],
  ]
}

/**
 * Converts a `[[south, west], [north, east]]` box to MapLibre's `[[west, south], [east, north]]` order.
 *
 * @param bounds - The box in Leaflet order.
 * @returns The box in MapLibre lng/lat order.
 */
export function toMapLibreBounds(
  bounds: [[number, number], [number, number]],
): [[number, number], [number, number]] {
  const [[south, west], [north, east]] = bounds
  return [
    [west, south],
    [east, north],
  ]
}

/**
 * Queries whether a pointer is over one of the route line layers.
 *
 * @param map - The mounted MapLibre map.
 * @param point - Screen point of the pointer.
 * @returns `true` when a route line is hit.
 */
export function isPointOnRoute(map: MapLibreMap, point: { x: number; y: number }): boolean {
  try {
    const features = map.queryRenderedFeatures([point.x, point.y], {
      layers: [
        ROUTE_LAYER_IDS.casing,
        ROUTE_LAYER_IDS.base,
        ROUTE_LAYER_IDS.gradient,
        REPLAY_LAYER_IDS.travelled,
        REPLAY_LAYER_IDS.remaining,
      ],
    })
    return features.length > 0
  } catch {
    return false
  }
}
