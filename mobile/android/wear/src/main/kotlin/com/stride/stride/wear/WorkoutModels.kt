package com.stride.stride.wear

import androidx.annotation.StringRes
import com.stride.stride.watchlink.WatchActivityType
import com.stride.stride.watchlink.WatchRecording
import com.stride.stride.watchlink.WatchSplitAlert
import java.io.IOException

sealed interface WorkoutPhase {
    data object Idle : WorkoutPhase

    data object Starting : WorkoutPhase

    /**
     * Another app is recording a workout, which starting ours ends. Waits for
     * the user to confirm ([WorkoutRecorder.confirmTakeover]) or back out.
     */
    data object ConfirmingTakeover : WorkoutPhase

    /**
     * Counting down to the start. The exercise is prepared (sensors warming
     * up, [ExerciseService] keeping the app alive) but nothing records yet.
     */
    data class CountingDown(val endsAtMillis: Long) : WorkoutPhase

    data class Active(val paused: Boolean) : WorkoutPhase

    data object Ending : WorkoutPhase

    data class Finished(val summary: WorkoutSummary) : WorkoutPhase
}

data class WorkoutSummary(
    val activityType: WatchActivityType,
    val endedAtMillis: Long,
    val elapsedMillis: Long,
    val distanceMeters: Double?,
    val hasRoute: Boolean,
    /** Total kilocalories burned, when Health Services reported them; none for a workout finished after its exercise was lost. */
    val caloriesKilocalories: Double? = null,
    /** Every lap, the last one ending with the workout; none without a Lap press. */
    val laps: List<WatchLap> = emptyList(),
)

data class WorkoutUiState(
    val phase: WorkoutPhase = WorkoutPhase.Idle,
    val activityType: WatchActivityType? = null,
    val recording: WatchRecording? = null,
    /** The moving time of Health Services' latest active-duration checkpoint; null before the first. */
    val activeDurationMillis: Long? = null,
    /** When that checkpoint was made, in epoch milliseconds. */
    val activeDurationAtMillis: Long? = null,
    val distanceMeters: Double? = null,
    val heartRateBpm: Int? = null,
    /** The last speed reported; the screens show it through [shownSpeed]. */
    val speed: SpeedSample? = null,
    /** Total kilocalories burned since the start, resting and active. */
    val caloriesKilocalories: Double? = null,
    /** Metrics the workout leaves out because their permission is denied. */
    val missingMetrics: Set<WorkoutMetric> = emptySet(),
    val locationStatus: SensorStatus = SensorStatus.UNKNOWN,
    val heartRateStatus: SensorStatus = SensorStatus.UNKNOWN,
    @StringRes val errorMessage: Int? = null,
    /** The split just closed or lap just marked, shown on the active screen for [WorkoutRecorder.CARD_MILLIS]. */
    val card: WorkoutCard? = null,
)

/**
 * The whole moving milliseconds of [recording] at [nowMillis]: the latest
 * Health Services checkpoint's [activeDurationMillis] plus the time the clock
 * ran since [activeDurationAtMillis] (a pause after the checkpoint does not
 * count), or the recording's own clock before the first checkpoint. Every
 * moving-time consumer projects the same way so live display, laps, splits,
 * notification and summary agree.
 */
internal fun projectedMovingMillis(
    recording: WatchRecording?,
    activeDurationMillis: Long?,
    activeDurationAtMillis: Long?,
    nowMillis: Long,
): Long {
    if (recording == null) return 0
    return if (activeDurationMillis != null && activeDurationAtMillis != null) {
        activeDurationMillis + recording.activeMillisBetween(activeDurationAtMillis, nowMillis)
    } else {
        recording.elapsedMillis(nowMillis)
    }
}

/** The whole moving milliseconds of the workout at [nowMillis]. */
internal fun WorkoutUiState.movingMillis(nowMillis: Long): Long =
    projectedMovingMillis(recording, activeDurationMillis, activeDurationAtMillis, nowMillis)

/** A card the active screen shows in place of the metrics for a few seconds. */
sealed interface WorkoutCard {
    /** The split just closed. */
    data class Split(val alert: WatchSplitAlert) : WorkoutCard

    /** The lap just marked. */
    data class Lap(val lap: WatchLap) : WorkoutCard
}

/** Receives the finished workout's handoff envelope. */
fun interface HandoffSink {
    @Throws(IOException::class)
    fun enqueue(
        data: ByteArray,
        sessionId: String,
    )
}

/** Keeps the summary of the last workout queued for the phone, which the tile and complication show. */
fun interface LastWorkoutSink {
    fun save(summary: WorkoutSummary)
}
