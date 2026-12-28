import 'package:material_ui/material_ui.dart';
import 'package:stride/core/utils/dialog_utils.dart';
import 'package:stride/features/activity/controllers/local_activity_history_controller.dart';
import 'package:stride/l10n/app_localizations.dart';

/// Asks whether to delete the local activity [id] and, when confirmed,
/// deletes it through [controller], showing a failure in an error dialog.
///
/// Returns whether the activity was deleted, so the caller can leave a screen
/// that showed it.
Future<bool> confirmAndDeleteLocalActivity(
  BuildContext context,
  LocalActivityHistoryController controller,
  String id,
) async {
  final l10n = AppLocalizations.of(context)!;
  final confirmed = await DialogUtils.showConfirmDialog(
    context,
    title: l10n.activityDeleteLocalConfirmTitle,
    message: l10n.activityDeleteLocalConfirmMessage,
    confirmText: l10n.activityDeleteLocal,
    isDestructive: true,
  );
  if (!context.mounted || !confirmed) {
    return false;
  }
  try {
    await controller.delete(id);
  } catch (error) {
    if (context.mounted) {
      await DialogUtils.showErrorDialog(context, error);
    }
    return false;
  }
  return true;
}
