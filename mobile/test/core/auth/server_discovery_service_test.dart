import 'dart:async';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:stride/core/auth/server_discovery_service.dart';
import 'package:stride/core/config/app_config.dart';
import 'package:stride/core/constants/api_constants.dart';
import 'package:stride/core/diagnostics/diagnostics_service.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/network/base_http_client.dart';

import '../../helpers/recording_diagnostics.dart';

void main() {
  late List<Uri> requests;
  late RecordingDiagnostics diagnostics;

  setUp(() {
    requests = [];
    diagnostics = RecordingDiagnostics();
  });

  ServerDiscoveryService service(
    String body, {
    int status = 200,
    AppConfig config = AppConfig.defaults,
  }) {
    return ServerDiscoveryService(
      client: BaseHttpClient(
        httpClient: MockClient((request) async {
          requests.add(request.url);
          return http.Response(body, status);
        }),
      ),
      config: config,
      diagnostics: diagnostics,
    );
  }

  group('ServerDiscoveryService', () {
    test('returns the address the discovery document names', () async {
      final url = await service('{"url":"https://Stride.Example.test/"}')
          .discover('https://example.test');

      expect(url, 'https://stride.example.test');
      expect(requests, [Uri.parse('https://example.test/.well-known/stride')]);
    });

    test('keeps the port of the entered address for the lookup', () async {
      await service('', status: 404).discover('https://example.test:8443/');

      expect(requests, [
        Uri.parse('https://example.test:8443/.well-known/stride'),
      ]);
    });

    test('keeps a subpath the document names', () async {
      final url = await service('{"url":"https://example.test/stride"}')
          .discover('https://example.test');

      expect(url, 'https://example.test/stride');
    });

    test('does not look up an address entered with a path', () async {
      final url = await service('{"url":"https://other.test"}')
          .discover('https://example.test/stride/');

      expect(url, 'https://example.test/stride');
      expect(requests, isEmpty);
    });

    for (final (what, body, status) in const [
      ('there is no document', 'Not found', 404),
      ('the server answers with a web page', '<!DOCTYPE html>', 200),
      ('the document is not an object', '[]', 200),
      ('the document names no address', '{"other":1}', 200),
    ]) {
      test('uses the entered address when $what', () async {
        final url = await service(
          body,
          status: status,
        ).discover('https://example.test');

        expect(url, 'https://example.test');
        expect(diagnostics.events, isEmpty);
      });
    }

    for (final (what, target) in const [
      ('is not a string', '5'),
      ('has no scheme', '"stride.example.test"'),
      ('downgrades to HTTP', '"http://stride.example.test"'),
      ('carries credentials', '"https://a:b@stride.example.test"'),
      ('has a query', '"https://stride.example.test?a=1"'),
    ]) {
      test('ignores and records an address that $what', () async {
        final url = await service('{"url":$target}')
            .discover('https://example.test');

        expect(url, 'https://example.test');
        expect(diagnostics.events, [DiagnosticsEvents.serverDiscoveryRejected]);
      });
    }

    test('follows an HTTP address when HTTP was entered', () async {
      final url = await service('{"url":"http://stride.example.test"}')
          .discover('http://example.test');

      expect(url, 'http://stride.example.test');
    });

    test('refuses an entered address the transport policy refuses', () {
      expect(
        service(
          '{}',
          config: const AppConfig(cloudBaseUrl: 'https://cloud.test'),
        ).discover('http://cloud.test'),
        throwsA(
          isA<AppException>().having(
            (e) => e.code,
            'code',
            AppErrorCode.insecureTransportNotAllowed,
          ),
        ),
      );
    });

    for (final (what, handler)
        in <(String, Future<http.Response> Function(http.Request))>[
          (
            'fails',
            (_) async => throw http.ClientException('connection reset'),
          ),
          (
            'redirects forever',
            (request) async =>
                http.Response('', 302, headers: {'location': request.url.path}),
          ),
          (
            'redirects to HTTP',
            (_) async => http.Response(
              '',
              302,
              headers: {'location': 'http://example.test/'},
            ),
          ),
          (
            'answers with too much',
            (_) async => http.Response.bytes(
              Uint8List(ApiConstants.maxResponseBytes + 1),
              200,
            ),
          ),
        ]) {
      test('uses the entered address when the lookup $what', () async {
        final discovery = ServerDiscoveryService(
          client: BaseHttpClient(httpClient: MockClient(handler)),
        );

        expect(
          await discovery.discover('https://example.test'),
          'https://example.test',
        );
      });
    }

    test('uses the entered address when the lookup times out', () async {
      final discovery = ServerDiscoveryService(
        client: BaseHttpClient(
          httpClient: MockClient((_) => Completer<http.Response>().future),
          timeout: Duration.zero,
        ),
      );

      expect(
        await discovery.discover('https://example.test'),
        'https://example.test',
      );
    });
  });
}
