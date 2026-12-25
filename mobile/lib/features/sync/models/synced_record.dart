/// A record kept in the local offline copy of the signed-in account.
class SyncedRecord {
  const SyncedRecord({
    required this.type,
    required this.id,
    required this.changedAt,
    required this.record,
  });

  final String type;
  final String id;
  final DateTime changedAt;
  final Map<String, Object?> record;
}
