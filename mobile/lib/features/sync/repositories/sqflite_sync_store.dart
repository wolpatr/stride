import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:sqflite/sqflite.dart';
import 'package:stride/core/utils/json_parsing.dart';
import 'package:stride/core/utils/sqlite_database_handle.dart';
import 'package:stride/core/utils/sqlite_migration_runner.dart';
import 'package:stride/features/sync/models/sync_change.dart';
import 'package:stride/features/sync/models/synced_record.dart';
import 'package:stride/features/sync/repositories/sync_store.dart';

/// SQLite-backed [SyncStore] implemented with sqflite.
///
/// Inject a custom databaseFactory and databasePath in tests:
/// ```dart
/// SqfliteSyncStore(
///   databaseFactory: databaseFactoryFfi,
///   databasePath: inMemoryDatabasePath,
/// )
/// ```
class SqfliteSyncStore implements SyncStore {
  SqfliteSyncStore({DatabaseFactory? databaseFactory, String? databasePath})
    : _databaseFactory = databaseFactory,
      _databasePath = databasePath;

  static const int _schemaVersion = 1;
  static const String _dbFileName = 'sync.db';
  static const String _tableRecords = 'sync_records';
  static const String _tableCursors = 'sync_cursors';

  static const SqliteMigrationRunner _migrations = SqliteMigrationRunner(
    migrations: {1: _migrateToV1},
  );

  final DatabaseFactory? _databaseFactory;
  final String? _databasePath;

  late final SqliteDatabaseHandle _database = SqliteDatabaseHandle(
    fileName: _dbFileName,
    schemaVersion: _schemaVersion,
    migrationRunner: _migrations,
    databaseFactory: _databaseFactory,
    databasePath: _databasePath,
  );

  Future<Database> _open() => _database.open();

  static Future<void> _migrateToV1(Database db) async {
    await db.execute('''
      CREATE TABLE $_tableRecords (
        profile_id  TEXT NOT NULL,
        type        TEXT NOT NULL,
        id          TEXT NOT NULL,
        changed_at  TEXT NOT NULL,
        record_json TEXT NOT NULL,
        PRIMARY KEY (profile_id, type, id)
      )
    ''');
    await db.execute(
      'CREATE INDEX sync_records_profile_type_idx '
      'ON $_tableRecords (profile_id, type)',
    );
    await db.execute('''
      CREATE TABLE $_tableCursors (
        profile_id TEXT PRIMARY KEY,
        cursor     TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    ''');
  }

  @override
  Future<String?> readCursor({required String profileId}) async {
    final db = await _open();
    final rows = await db.query(
      _tableCursors,
      columns: ['cursor'],
      where: 'profile_id = ?',
      whereArgs: [profileId],
      limit: 1,
    );
    return rows.isEmpty ? null : rows.first['cursor'] as String?;
  }

  @override
  Future<void> applyPage({
    required String profileId,
    required List<SyncChange> changes,
    required String nextCursor,
    required DateTime updatedAt,
  }) async {
    final db = await _open();
    await db.transaction((txn) async {
      for (final change in changes) {
        if (change.record == null) {
          await txn.delete(
            _tableRecords,
            where: 'profile_id = ? AND type = ? AND id = ?',
            whereArgs: [profileId, change.type, change.id],
          );
        } else {
          await txn.insert(_tableRecords, {
            'profile_id': profileId,
            'type': change.type,
            'id': change.id,
            'changed_at': change.changedAt.toUtcIso8601(),
            'record_json': jsonEncode(change.record),
          }, conflictAlgorithm: ConflictAlgorithm.replace);
        }
      }
      await txn.insert(_tableCursors, {
        'profile_id': profileId,
        'cursor': nextCursor,
        'updated_at': updatedAt.toUtcIso8601(),
      }, conflictAlgorithm: ConflictAlgorithm.replace);
    });
  }

  @override
  Future<List<SyncedRecord>> listRecords({
    required String profileId,
    String? type,
  }) async {
    final db = await _open();
    final rows = await db.query(
      _tableRecords,
      where: type == null ? 'profile_id = ?' : 'profile_id = ? AND type = ?',
      whereArgs: type == null ? [profileId] : [profileId, type],
      orderBy: 'changed_at DESC, id ASC',
    );
    return [
      for (final row in rows)
        SyncedRecord(
          type: row['type']! as String,
          id: row['id']! as String,
          changedAt: jsonDateTime(row['changed_at'])!,
          record: (jsonDecode(row['record_json']! as String) as Map).map(
            (key, value) => MapEntry(key.toString(), value),
          ),
        ),
    ];
  }

  @override
  Future<void> clearProfile(String profileId) async {
    final db = await _open();
    await db.transaction((txn) async {
      await txn.delete(
        _tableRecords,
        where: 'profile_id = ?',
        whereArgs: [profileId],
      );
      await txn.delete(
        _tableCursors,
        where: 'profile_id = ?',
        whereArgs: [profileId],
      );
    });
  }

  @override
  Future<void> clearAll() async {
    final db = await _open();
    await db.transaction((txn) async {
      await txn.delete(_tableRecords);
      await txn.delete(_tableCursors);
    });
  }

  /// Closes the underlying database; a later call reopens it.
  @visibleForTesting
  Future<void> close() => _database.close();
}
