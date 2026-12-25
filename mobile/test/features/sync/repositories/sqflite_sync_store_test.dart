import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';
import 'package:stride/features/sync/models/sync_change.dart';
import 'package:stride/features/sync/repositories/sqflite_sync_store.dart';

void main() {
  setUpAll(sqfliteFfiInit);

  const profileA = 'https://a.example#user';
  const profileB = 'https://b.example#user';
  final changedAt = DateTime.utc(2026, 12, 24, 10);
  final syncedAt = DateTime.utc(2026, 12, 24, 11);

  SqfliteSyncStore makeStore() => SqfliteSyncStore(
    databaseFactory: databaseFactoryFfi,
    databasePath: inMemoryDatabasePath,
  );

  test('applies changes and deletions per profile', () async {
    final store = makeStore();
    await store.applyPage(
      profileId: profileA,
      changes: [
        SyncChange(
          type: 'activity',
          id: 'a1',
          changedAt: changedAt,
          record: {'id': 'a1', 'name': 'Morning run'},
        ),
        SyncChange(
          type: 'gear',
          id: 'g1',
          changedAt: changedAt,
          record: {'id': 'g1', 'name': 'Shoes'},
        ),
      ],
      nextCursor: 'cursor-1',
      updatedAt: syncedAt,
    );

    expect(await store.readCursor(profileId: profileA), 'cursor-1');
    expect(await store.readCursor(profileId: profileB), isNull);
    expect(await store.listRecords(profileId: profileA), hasLength(2));
    expect(
      await store.listRecords(profileId: profileA, type: 'activity'),
      hasLength(1),
    );

    await store.applyPage(
      profileId: profileA,
      changes: [
        SyncChange(type: 'activity', id: 'a1', changedAt: _later, record: null),
      ],
      nextCursor: 'cursor-2',
      updatedAt: syncedAt,
    );
    expect(await store.readCursor(profileId: profileA), 'cursor-2');
    expect(
      await store.listRecords(profileId: profileA, type: 'activity'),
      isEmpty,
    );
    expect(
      await store.listRecords(profileId: profileA, type: 'gear'),
      hasLength(1),
    );
  });

  test('clears one profile without touching another', () async {
    final store = makeStore();
    for (final profile in [profileA, profileB]) {
      await store.applyPage(
        profileId: profile,
        changes: [
          SyncChange(
            type: 'activity',
            id: 'shared-id',
            changedAt: changedAt,
            record: const {'id': 'shared-id'},
          ),
        ],
        nextCursor: 'cursor-$profile',
        updatedAt: syncedAt,
      );
    }

    await store.clearProfile(profileA);

    expect(await store.readCursor(profileId: profileA), isNull);
    expect(await store.listRecords(profileId: profileA), isEmpty);
    expect(await store.listRecords(profileId: profileB), hasLength(1));
    expect(await store.readCursor(profileId: profileB), 'cursor-$profileB');

    await store.clearAll();
    expect(await store.listRecords(profileId: profileB), isEmpty);
    expect(await store.readCursor(profileId: profileB), isNull);
  });
}

final DateTime _later = DateTime.utc(2026, 12, 24, 12);
