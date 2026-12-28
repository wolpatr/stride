import 'package:stride/app/app_infrastructure.dart';
import 'package:stride/app/modules/auth_module.dart';
import 'package:stride/features/sync/repositories/sqflite_sync_store.dart';
import 'package:stride/features/sync/repositories/sync_repository.dart';
import 'package:stride/features/sync/services/sync_service.dart';

/// Wires the `GET /sync` offline copy: the HTTP service and its local SQLite
/// store, scoped to the signed-in connection.
class SyncModule {
  SyncModule({required AppInfrastructure infra, required AuthModule auth})
    : _infra = infra,
      _auth = auth;

  final AppInfrastructure _infra;
  final AuthModule _auth;

  late final SyncService service = SyncService(
    apiClient: _auth.apiClient,
    endpoints: _infra.endpoints,
  );

  late final SyncRepository repository = SyncRepository(
    service: service,
    store: SqfliteSyncStore(),
    activeConnectionProfile: _auth.session.getConnectionProfile,
  );

  /// Walks `GET /sync` for the active connection and updates the local copy.
  Future<void> syncNow() => repository.syncNow();

  /// Deletes the offline copy of every profile.
  Future<void> deleteLocalData() => repository.clearAll();
}
