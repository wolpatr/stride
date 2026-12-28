import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:stride/core/auth/secure_storage_service.dart';
import 'package:stride/core/auth/server_settings_service.dart';
import 'package:stride/core/config/app_config.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/utils/server_url_resolver.dart';

/// HTTP client that fails the test if any request is made.
class _AssertNoCallHttpClient extends http.BaseClient {
  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    fail(
      'HTTP client should not be called; URL was not rejected before network',
    );
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    FlutterSecureStorage.setMockInitialValues(<String, String>{});
  });

  group('Cloud-origin transport policy integration', () {
    test(
      'stored http:// cloud URL is rejected before any network call',
      () async {
        final storage = SecureStorageService();
        await storage.setServerUrl('http://app.stride.test');

        const config = AppConfig(cloudBaseUrl: 'https://app.stride.test');
        final service = ServerSettingsService(
          urlResolver: ServerUrlResolver(storage: storage, config: config),
          httpClient: _AssertNoCallHttpClient(),
        );

        await expectLater(
          service.getServerSettings(),
          throwsA(
            isA<AppException>().having(
              (e) => e.code,
              'code',
              AppErrorCode.insecureTransportNotAllowed,
            ),
          ),
        );
      },
    );

    test('stored http:// self-hosted URL is accepted', () async {
      final storage = SecureStorageService();
      await storage.setServerUrl('http://local.test');

      const config = AppConfig(cloudBaseUrl: 'https://app.stride.test');
      final resolver = ServerUrlResolver(storage: storage, config: config);

      // A self-hosted origin (not the cloud host) may use http://.
      final url = await resolver.resolve();
      expect(url, 'http://local.test');
    });
  });
}
