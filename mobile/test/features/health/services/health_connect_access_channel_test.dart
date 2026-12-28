import 'dart:convert';
import 'dart:io';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:stride/core/models/app_exception.dart';
import 'package:stride/features/health/services/health_connect_access_channel.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  const channel = MethodChannel(HealthConnectAccessChannelContract.channelName);
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  tearDown(() => messenger.setMockMethodCallHandler(channel, null));

  test('the contract matches test/fixtures/health_access.json', () {
    final fixture = jsonDecode(
      File('test/fixtures/health_access.json').readAsStringSync(),
    ) as Map<String, dynamic>;
    final contract =
        (fixture['healthConnect'] as Map<String, dynamic>)['channel']
            as Map<String, dynamic>;

    expect(contract, {
      'name': HealthConnectAccessChannelContract.channelName,
      'methodRequest': HealthConnectAccessChannelContract.requestPermissions,
      'methodStatus': HealthConnectAccessChannelContract.permissionStatus,
      'keyRequested': HealthConnectAccessChannelContract.keyRequested,
      'keyGranted': HealthConnectAccessChannelContract.keyGranted,
      'errorUnavailable': HealthConnectAccessChannelContract.errorUnavailable,
      'errorRequestInProgress':
          HealthConnectAccessChannelContract.errorRequestInProgress,
    });
  });

  test('reads the requested and granted permissions of each method', () async {
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      return {
        'requested': ['a', 'b'],
        'granted': ['a'],
      };
    });
    const access = HealthConnectAccessChannel();

    final status = await access.status();
    final request = await access.request();

    expect(calls, ['permissionStatus', 'requestPermissions']);
    expect(status.requested, {'a', 'b'});
    expect(status.granted, {'a'});
    expect(request.granted, {'a'});
  });

  test('an unavailable Health Connect is reported as unavailable', () async {
    messenger.setMockMethodCallHandler(
      channel,
      (_) async => throw PlatformException(code: 'UNAVAILABLE'),
    );

    await expectLater(
      const HealthConnectAccessChannel().request(),
      throwsA(
        isA<AppException>().having(
          (e) => e.code,
          'code',
          AppErrorCode.healthUnavailable,
        ),
      ),
    );
  });

  test('a request while another shows is a transient failure', () async {
    final calls = <String>[];
    messenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      throw PlatformException(code: 'REQUEST_IN_PROGRESS');
    });

    await expectLater(
      const HealthConnectAccessChannel().request(),
      throwsA(
        isA<AppException>()
            .having((e) => e.code, 'code', AppErrorCode.healthUnavailable)
            .having((e) => e.isTransient, 'isTransient', isTrue),
      ),
    );
    expect(calls, ['requestPermissions']);
  });

  test('a refused request is reported as denied', () async {
    messenger.setMockMethodCallHandler(
      channel,
      (_) async => throw PlatformException(code: 'OTHER'),
    );

    await expectLater(
      const HealthConnectAccessChannel().request(),
      throwsA(
        isA<AppException>().having(
          (e) => e.code,
          'code',
          AppErrorCode.healthPermissionDenied,
        ),
      ),
    );
  });

  test('a missing channel is reported as unavailable', () async {
    await expectLater(
      const HealthConnectAccessChannel().status(),
      throwsA(
        isA<AppException>().having(
          (e) => e.code,
          'code',
          AppErrorCode.healthUnavailable,
        ),
      ),
    );
  });
}
