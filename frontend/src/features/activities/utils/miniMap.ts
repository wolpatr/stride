import type { GeoPoint } from '@/composables/useMapProvider'

/** Maximum number of points drawn in a compact route mini-map. */
export const MINI_MAP_MAX_POINTS = 120

/** Default viewBox dimensions of the route sketch. */
export const ROUTE_SKETCH_WIDTH = 120
export const ROUTE_SKETCH_HEIGHT = 64

/** A point projected into the route sketch's viewBox. */
export interface ProjectedPoint {
  /** Horizontal viewBox coordinate. */
  x: number
  /** Vertical viewBox coordinate (north at the top). */
  y: number
}

/**
 * Bounds a route to at most `maxPoints` points while keeping its first and last
 * points, using even index sampling so long streams stay cheap to draw.
 *
 * @param points - The ordered route points.
 * @param maxPoints - The maximum number of points to keep (at least 2).
 * @returns A bounded copy of the points.
 */
export function simplifyRoutePoints(
  points: readonly GeoPoint[],
  maxPoints: number = MINI_MAP_MAX_POINTS,
): GeoPoint[] {
  const valid = points.filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng))
  if (valid.length <= maxPoints) {
    return valid.map((point) => ({ lat: point.lat, lng: point.lng }))
  }
  const limit = Math.max(2, Math.floor(maxPoints))
  const lastIndex = valid.length - 1
  const result: GeoPoint[] = []
  for (let slot = 0; slot < limit; slot += 1) {
    const index = Math.round((slot * lastIndex) / (limit - 1))
    const point = valid[index]
    if (point) {
      result.push({ lat: point.lat, lng: point.lng })
    }
  }
  return result
}

/**
 * Projects lat/lng points into an SVG viewBox, preserving the route's aspect
 * ratio with north at the top and a small padding around the edges.
 *
 * @param points - The ordered route points.
 * @param width - ViewBox width.
 * @param height - ViewBox height.
 * @param padding - Inner padding in viewBox units.
 * @returns Projected points in input order (empty for an empty route).
 */
export function projectRouteToSketch(
  points: readonly GeoPoint[],
  width: number = ROUTE_SKETCH_WIDTH,
  height: number = ROUTE_SKETCH_HEIGHT,
  padding = 6,
): ProjectedPoint[] {
  const valid = points.filter((point) => Number.isFinite(point.lat) && Number.isFinite(point.lng))
  if (valid.length === 0) {
    return []
  }
  let minLat = valid[0]!.lat
  let maxLat = valid[0]!.lat
  let minLng = valid[0]!.lng
  let maxLng = valid[0]!.lng
  for (const point of valid) {
    minLat = Math.min(minLat, point.lat)
    maxLat = Math.max(maxLat, point.lat)
    minLng = Math.min(minLng, point.lng)
    maxLng = Math.max(maxLng, point.lng)
  }
  if (valid.length === 1 || (minLat === maxLat && minLng === maxLng)) {
    const center = { x: width / 2, y: height / 2 }
    return valid.map(() => center)
  }
  const meanLat = ((minLat + maxLat) / 2) * (Math.PI / 180)
  const lngSpan = Math.max((maxLng - minLng) * Math.cos(meanLat), 0)
  const latSpan = Math.max(maxLat - minLat, 0)
  const usableWidth = Math.max(width - padding * 2, 1)
  const usableHeight = Math.max(height - padding * 2, 1)
  const scaleX = lngSpan > 0 ? usableWidth / lngSpan : Number.POSITIVE_INFINITY
  const scaleY = latSpan > 0 ? usableHeight / latSpan : Number.POSITIVE_INFINITY
  const scale = Math.min(scaleX, scaleY)
  const drawWidth = lngSpan * scale
  const drawHeight = latSpan * scale
  const offsetX = (width - drawWidth) / 2
  const offsetY = (height - drawHeight) / 2
  const cosLat = Math.cos(meanLat)
  return valid.map((point) => ({
    x: offsetX + (point.lng - minLng) * cosLat * scale,
    y: offsetY + (maxLat - point.lat) * scale,
  }))
}

/**
 * Formats projected points as an SVG polyline `points` attribute.
 *
 * @param points - Projected points.
 * @returns The formatted coordinate list.
 */
export function sketchPolylinePoints(points: readonly ProjectedPoint[]): string {
  return points.map((point) => `${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ')
}
