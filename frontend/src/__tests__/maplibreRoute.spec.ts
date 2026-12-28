import { beforeEach, describe, expect, it, vi } from 'vitest'

import type { MapActivityRoute, MapProvider, MapSample } from '@/composables/useMapProvider'

import { loadActivityMapProvider } from '@/providers'
import {
  boundsOfRoute,
  buildGradientColorExpression,
  buildGradientLineFeatures,
  buildReplayLayers,
  buildReplayLineFeatures,
  buildRouteLayers,
  buildRouteLineFeatures,
  CHEVRON_IMAGE_ID,
  nearestSampleIndex,
  REPLAY_LAYER_IDS,
  ROUTE_LAYER_IDS,
  supportsWebGl2,
  toMapLibreBounds,
} from '@/providers/maplibreRoute'
import { setMapProvider } from '@/composables/useMapProvider'

function sample(lat: number, lng: number, distance: number | null = null): MapSample {
  return {
    lat,
    lng,
    offsetMs: 0,
    distance,
    chartDistance: distance,
    elevation: null,
    speed: null,
    pace: null,
    heartRate: null,
  }
}

const route: MapActivityRoute = {
  samples: [sample(1, 1), sample(1, 2), sample(2, 2), sample(2, 3)],
  breaks: [0, 2],
  splits: [],
  gradients: {
    hr: {
      metric: 'hr',
      unit: 'bpm',
      bins: [
        { min: 100, max: 120, label: '100–120', color: '#111111' },
        { min: 120, max: 140, label: '120–140', color: '#222222' },
      ],
      segments: [
        {
          bin: 0,
          points: [
            { lat: 1, lng: 1 },
            { lat: 1, lng: 2 },
          ],
        },
        {
          bin: 1,
          points: [
            { lat: 2, lng: 2 },
            { lat: 2, lng: 3 },
          ],
        },
      ],
    },
  },
}

describe('route feature computation', () => {
  it('splits the base route at pause breaks', () => {
    const features = buildRouteLineFeatures(route, { points: [] })

    expect(features.features).toHaveLength(2)
    expect(features.features[0]?.geometry.coordinates).toEqual([
      [1, 1],
      [2, 1],
    ])
    expect(features.features[1]?.geometry.coordinates).toEqual([
      [2, 2],
      [3, 2],
    ])
  })

  it('falls back to the basic track when there is no rich route', () => {
    const features = buildRouteLineFeatures(null, {
      points: [
        { lat: 10, lng: 20 },
        { lat: 11, lng: 21 },
      ],
    })

    expect(features.features).toHaveLength(1)
    expect(features.features[0]?.geometry.coordinates).toEqual([
      [20, 10],
      [21, 11],
    ])
  })

  it('builds one gradient feature per bin run with its bin property', () => {
    const features = buildGradientLineFeatures(route.gradients.hr)

    expect(features.features).toHaveLength(2)
    expect(features.features.map((feature) => feature.properties?.bin)).toEqual([0, 1])
  })

  it('orders route layers bottom to top and hides chevrons at low zoom', () => {
    const layers = buildRouteLayers({
      casing: '#000000',
      base: '#1d9e75',
      gradient: ['#111111', '#222222'],
    })

    expect(layers.map((layer) => layer.id)).toEqual([
      ROUTE_LAYER_IDS.casing,
      ROUTE_LAYER_IDS.base,
      ROUTE_LAYER_IDS.gradient,
      ROUTE_LAYER_IDS.chevrons,
    ])
    const chevrons = layers.find((layer) => layer.id === ROUTE_LAYER_IDS.chevrons)
    expect(chevrons?.type).toBe('symbol')
    expect(chevrons?.minzoom).toBeGreaterThanOrEqual(13)
    expect(chevrons?.layout).toMatchObject({
      'symbol-placement': 'line',
      'icon-image': CHEVRON_IMAGE_ID,
    })
  })

  it('uses a plain fallback colour when there are no gradient bins', () => {
    expect(buildGradientColorExpression([], '#1d9e75')).toBe('#1d9e75')
    expect(buildGradientColorExpression(['#111111'], '#1d9e75')).toEqual([
      'match',
      ['get', 'bin'],
      0,
      '#111111',
      '#1d9e75',
    ])
    const layers = buildRouteLayers({
      casing: '#000000',
      base: '#1d9e75',
      gradient: [],
    })
    const gradient = layers.find((layer) => layer.id === ROUTE_LAYER_IDS.gradient)
    expect(gradient?.paint).toMatchObject({ 'line-color': '#1d9e75' })
  })

  it('builds replay line features and keeps remaining below travelled', () => {
    const features = buildReplayLineFeatures([
      [{ lat: 1, lng: 2 }],
      [
        { lat: 1, lng: 2 },
        { lat: 3, lng: 4 },
      ],
    ])
    expect(features.features).toHaveLength(1)
    expect(features.features[0]?.geometry.coordinates).toEqual([
      [2, 1],
      [4, 3],
    ])
    const layers = buildReplayLayers({ travelled: '#1d9e75', remaining: '#1d9e75' })
    expect(layers.map((layer) => layer.id)).toEqual([
      REPLAY_LAYER_IDS.remaining,
      REPLAY_LAYER_IDS.travelled,
    ])
    expect(layers[0]?.paint).toMatchObject({ 'line-opacity': 0.35 })
    expect(layers[1]?.paint).toMatchObject({ 'line-opacity': 1 })
  })

  it('finds the nearest route sample and bounds including split points', () => {
    expect(nearestSampleIndex(route.samples, 2.01, 1.01)).toBe(1)
    expect(nearestSampleIndex([], 0, 0)).toBeNull()
    expect(boundsOfRoute(route, { points: [] })).toEqual([
      [1, 1],
      [2, 3],
    ])
    expect(toMapLibreBounds(boundsOfRoute(route, { points: [] })!)).toEqual([
      [1, 1],
      [3, 2],
    ])
    expect(boundsOfRoute(null, { points: [] })).toBeNull()
  })
})

describe('WebGL fallback and lazy provider loading', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('falls back to the registered provider when WebGL2 is unavailable', async () => {
    expect(supportsWebGl2()).toBe(false)
    const fake: MapProvider = {
      name: 'leaflet-fallback',
      mount: vi.fn<MapProvider['mount']>(),
      mountHeatmap: vi.fn<MapProvider['mountHeatmap']>(),
    }
    setMapProvider(fake)

    const { provider, fallback } = await loadActivityMapProvider()

    expect(fallback).toBe(true)
    expect(provider.name).toBe('leaflet-fallback')
  })
})
