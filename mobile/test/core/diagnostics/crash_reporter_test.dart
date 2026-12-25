import 'package:flutter_test/flutter_test.dart';
import 'package:stride/core/diagnostics/crash_reporter.dart';

void main() {
  group('isUsableCrashReportingDsn', () {
    test('accepts a full Sentry DSN', () {
      expect(
        isUsableCrashReportingDsn(
          'https://public-key@diagnostics.example.com/1',
        ),
        isTrue,
      );
    });

    test('accepts an http DSN (self-hosted GlitchTip on a LAN)', () {
      expect(
        isUsableCrashReportingDsn('http://public-key@glitchtip.local/42'),
        isTrue,
      );
    });

    test('rejects null, blank, and whitespace', () {
      expect(isUsableCrashReportingDsn(null), isFalse);
      expect(isUsableCrashReportingDsn(''), isFalse);
      expect(isUsableCrashReportingDsn('   '), isFalse);
    });

    test('rejects a host-only URL with no public key', () {
      expect(
        isUsableCrashReportingDsn('https://diagnostics.example.com'),
        isFalse,
      );
    });

    test('rejects a DSN without a project path', () {
      expect(
        isUsableCrashReportingDsn('https://public-key@diagnostics.example.com'),
        isFalse,
      );
    });

    test('rejects a non-http scheme', () {
      expect(
        isUsableCrashReportingDsn('ftp://public-key@diagnostics.example.com/1'),
        isFalse,
      );
    });
  });
}
