import { describe, expect, it } from 'vitest'

import {
  projectRouteToSketch,
  ROUTE_SKETCH_HEIGHT,
  ROUTE_SKETCH_WIDTH,
  simplifyRoutePoints,
  sketchPolylinePoints,
} from '@/features/activities/utils/miniMap'

describe('simplifyRoutePoints', () => {
  it('returns a copy unchanged when the route is within the cap', () => {
    const points = [
      { lat: 38.7, lng: -9.1 },
      { lat: 38.71, lng: -9.1 },
    ]
    const result = simplifyRoutePoints(points, 10)

    expect(result).toEqual(points)
    expect(result).not.toBe(points)
  })

  it('samples a long route down to the cap while keeping the first and last points', () => {
    const points = Array.from({ length: 500 }, (_, index) => ({
      lat: 38.7 + index * 0.0001,
      lng: -9.1 - index * 0.0001,
    }))

    const result = simplifyRoutePoints(points, 120)

    expect(result).toHaveLength(120)
    expect(result[0]).toEqual(points[0])
    expect(result[result.length - 1]).toEqual(points[points.length - 1])
  })

  it('drops non-finite points and handles fewer than two points', () => {
    expect(simplifyRoutePoints([], 10)).toEqual([])
    expect(
      simplifyRoutePoints(
        [
          { lat: Number.NaN, lng: 1 },
          { lat: 2, lng: 3 },
        ],
        10,
      ),
    ).toEqual([{ lat: 2, lng: 3 }])
  })
})

describe('projectRouteToSketch', () => {
  it('projects a route inside the padded viewBox with north at the top', () => {
    const projected = projectRouteToSketch(
      [
        { lat: 40, lng: 10 },
        { lat: 41, lng: 11 },
      ],
      ROUTE_SKETCH_WIDTH,
      ROUTE_SKETCH_HEIGHT,
      6,
    )

    expect(projected).toHaveLength(2)
    for (const point of projected) {
      expect(point.x).toBeGreaterThanOrEqual(6)
      expect(point.x).toBeLessThanOrEqual(ROUTE_SKETCH_WIDTH - 6)
      expect(point.y).toBeGreaterThanOrEqual(6)
      expect(point.y).toBeLessThanOrEqual(ROUTE_SKETCH_HEIGHT - 6)
    }
    // The northern point is higher on screen (smaller y).
    expect(projected[1]!.y).toBeLessThan(projected[0]!.y)
  })

  it('centres a single-point route and returns nothing for an empty one', () => {
    expect(projectRouteToSketch([{ lat: 1, lng: 2 }])).toEqual([
      { x: ROUTE_SKETCH_WIDTH / 2, y: ROUTE_SKETCH_HEIGHT / 2 },
    ])
    expect(projectRouteToSketch([])).toEqual([])
  })

  it('formats the polyline points attribute', () => {
    expect(
      sketchPolylinePoints([
        { x: 1, y: 2 },
        { x: 3.456, y: 4 },
      ]),
    ).toBe('1.00,2.00 3.46,4.00')
  })
})
