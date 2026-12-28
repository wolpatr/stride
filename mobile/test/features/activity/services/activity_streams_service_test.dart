import 'package:flutter_test/flutter_test.dart';
import 'package:stride/core/config/api_endpoints.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/utils/gpx_document_builder.dart';
import 'package:stride/features/activity/models/activity_streams.dart';
import 'package:stride/features/activity/services/activity_streams_service.dart';

void main() {
  group('ActivityStreamsService', () {
    test('requests bounded streams with origin/profile scoping', () async {
      String? requestedEndpoint;
      String? requestedOrigin;
      String? requestedProfile;
      final service = ActivityStreamsService(
        fetchJson:
            (
              endpoint, {
              required failureCode,
              expectedOrigin,
              expectedProfileId,
            }) async {
              requestedEndpoint = endpoint;
              requestedOrigin = expectedOrigin;
              requestedProfile = expectedProfileId;
              return {
                'offsets_ms': [0, 1000],
                'latitude': [38.7, 38.71],
                'longitude': [-9.1, -9.1],
                'heart_rate': [120, 130],
                'elevation': [10.0, null],
                'speed': [3.0, 3.2],
                'pace': [1 / 3, 0.3125],
                'distance': [0.0, 100.0],
              };
            },
      );

      final streams = await service.fetchStreams(
        'act-1',
        expectedOrigin: 'https://stride.example',
        expectedProfileId: 'profile-1',
      );

      expect(
        requestedEndpoint,
        '${ApiEndpoints.defaults.activityStreamsEndpoint('act-1')}?max_points=2000',
      );
      expect(requestedOrigin, 'https://stride.example');
      expect(requestedProfile, 'profile-1');
      expect(streams.offsetsMs, [0, 1000]);
      expect(streams.heartRate, [120, 130]);
      expect(streams.elevation, [10.0, null]);
      expect(streams.distance, [0.0, 100.0]);
    });

    test('clamps an oversized or tiny point budget', () async {
      final endpoints = <String>[];
      final service = ActivityStreamsService(
        fetchJson:
            (
              endpoint, {
              required failureCode,
              expectedOrigin,
              expectedProfileId,
            }) async {
              endpoints.add(endpoint);
              return {'offsets_ms': <int>[]};
            },
      );

      await service.fetchStreams('a', maxPoints: 999999);
      await service.fetchStreams('a', maxPoints: 1);
      expect(endpoints[0], endsWith('?max_points=10000'));
      expect(endpoints[1], endsWith('?max_points=2'));
    });

    test('walks every page of laps', () async {
      final requested = <String>[];
      final service = ActivityStreamsService(
        fetchJson:
            (
              endpoint, {
              required failureCode,
              expectedOrigin,
              expectedProfileId,
            }) async {
              requested.add(endpoint);
              if (endpoint.contains('page_number=1')) {
                return {
                  'items': [
                    {
                      'id': 'lap-1',
                      'total_distance': 1000.0,
                      'total_elapsed_time': 300.0,
                      'enhanced_avg_pace': 0.3,
                      'avg_heart_rate': 150,
                    },
                  ],
                  'next': 2,
                };
              }
              return {
                'items': [
                  {
                    'id': 'lap-2',
                    'total_distance': 1000.0,
                    'total_elapsed_time': 280.0,
                    'intensity': 'rest',
                  },
                ],
                'next': null,
              };
            },
      );

      final laps = await service.fetchLaps('act-1');
      expect(laps, hasLength(2));
      expect(laps[0].totalDistance, 1000);
      expect(laps[0].enhancedAvgPace, 0.3);
      expect(laps[0].avgHeartRate, 150);
      expect(laps[1].intensity, 'rest');
      expect(requested, hasLength(2));
      expect(requested[0], contains('num_records=200&page_number=1'));
      expect(requested[1], contains('num_records=200&page_number=2'));
    });

    test('wraps malformed payloads in an AppException', () async {
      final service = ActivityStreamsService(
        fetchJson: (
          endpoint, {
          required failureCode,
          expectedOrigin,
          expectedProfileId,
        }) async => {'not_offsets': true},
      );
      await expectLater(
        service.fetchStreams('a'),
        throwsA(
          isA<AppException>().having(
            (error) => error.code,
            'code',
            AppErrorCode.unexpectedResponseFormat,
          ),
        ),
      );
    });
  });

  group('ActivityStreams local conversion', () {
    test('downsamples a long GPX track to the bounded budget', () {
      final segments = [
        [
          for (var i = 0; i < 300; i++)
            GpxTrackPoint(
              latitude: 38.7 + i * 0.0001,
              longitude: -9.1 + i * 0.0001,
              time: DateTime.utc(2026).add(Duration(seconds: i)),
              elevationMeters: 100 + i.toDouble(),
              heartRate: 120 + i % 20,
            ),
        ],
      ];
      final streams = ActivityStreams.fromGpxTrack(segments, maxPoints: 50);
      expect(streams.length, lessThanOrEqualTo(50));
      expect(streams.length, greaterThanOrEqualTo(2));
      expect(streams.offsetsMs.first, 0);
      expect(streams.offsetsMs.last, 299000);
      expect(streams.distance!.last, greaterThan(0));
      expect(streams.sourceBreaks, [0]);
    });

    test('builds from GPX track segments with pause breaks', () {
      final start = DateTime.utc(2026);
      final streams = ActivityStreams.fromGpxTrack([
        [
          GpxTrackPoint(
            latitude: 38.7,
            longitude: -9.1,
            time: start,
            elevationMeters: 10,
            heartRate: 120,
          ),
          GpxTrackPoint(
            latitude: 38.701,
            longitude: -9.1,
            time: start.add(const Duration(seconds: 10)),
            elevationMeters: 12,
            heartRate: 130,
          ),
        ],
        [
          GpxTrackPoint(
            latitude: 38.702,
            longitude: -9.1,
            time: start.add(const Duration(seconds: 60)),
            elevationMeters: 14,
            heartRate: 140,
          ),
        ],
      ]);
      expect(streams.length, 3);
      expect(streams.sourceBreaks, [0, 2]);
      expect(streams.elevation, [10, 12, 14]);
      expect(streams.heartRate, [120, 130, 140]);
      expect(streams.speed!.first, isNotNull);
      expect(streams.speed![2], isNull);
    });
  });
}
