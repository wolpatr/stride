import 'package:stride/core/models/app_exception.dart';
import 'package:stride/core/utils/json_parsing.dart';

/// One record that changed or was deleted since the sync cursor.
///
/// [record] carries the whole record as the server returns it, or `null` when
/// the record was deleted.
class SyncChange {
  const SyncChange({
    required this.type,
    required this.id,
    required this.changedAt,
    required this.record,
  });

  final String type;
  final String id;
  final DateTime changedAt;
  final Map<String, Object?>? record;

  bool get isDeletion => record == null;

  /// Parses one entry of `GET /sync`'s `changes` list.
  static SyncChange fromJson(Object? value) {
    if (value is! Map) {
      throw const AppException(AppErrorCode.unexpectedResponseFormat);
    }
    final type = jsonRequiredString(value['type'], 'type');
    final id = jsonRequiredString(value['id'], 'id');
    final changedAt = jsonRequiredDateTime(value['changed_at'], 'changed_at');
    final rawRecord = value['record'];
    final Map<String, Object?>? record;
    if (rawRecord == null) {
      record = null;
    } else if (rawRecord is Map) {
      record = rawRecord.map((key, item) => MapEntry(key.toString(), item));
    } else {
      throw const AppException(AppErrorCode.unexpectedResponseFormat);
    }
    return SyncChange(type: type, id: id, changedAt: changedAt, record: record);
  }
}
