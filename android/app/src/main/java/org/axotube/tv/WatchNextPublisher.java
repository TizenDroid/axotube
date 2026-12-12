package org.axotube.tv;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.media.tv.TvContract;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import java.util.regex.Pattern;
import org.json.JSONObject;

/**
 * Manages Android TV "Watch Next" row entries via standard TvContract content URIs
 * (API 26+ / Android Oreo and above) without AndroidX TvProvider dependencies.
 */
public final class WatchNextPublisher {
    private static final String TAG = "AxoTubeWatchNext";

    public static final Uri WATCH_NEXT_URI =
            Uri.parse("content://android.media.tv/watch_next_program");

    // Standard TvContract.WatchNextPrograms constants (API 26+).
    public static final int TYPE_CLIP = 4;
    public static final int ASPECT_RATIO_16_9 = 0;
    public static final int WATCH_NEXT_TYPE_CONTINUE = 0;

    public static final double MIN_PROGRESS_RATIO = 0.05;
    public static final double COMPLETION_RATIO = 0.92;

    private static final String DEEP_LINK_PREFIX = "https://www.youtube.com/tv#/watch?v=";
    private static final Pattern VIDEO_ID_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{11}$");

    private WatchNextPublisher() {}

    public static boolean isValidVideoId(String videoId) {
        return videoId != null && VIDEO_ID_PATTERN.matcher(videoId).matches();
    }

    public static String buildIntentUri(String videoId) {
        if (!isValidVideoId(videoId)) return "";
        return DEEP_LINK_PREFIX + videoId;
    }

    public static String defaultPosterArtUri(String videoId) {
        if (!isValidVideoId(videoId)) return "";
        return "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
    }

    /**
     * Publishes or updates a Watch Next entry for an in-progress video.
     * Removes the entry when playback reaches >= 92% completion.
     * Safely no-ops on Android API levels below 26 (Oreo).
     */
    public static boolean updateWatchNext(
            Context ctx,
            String videoId,
            String title,
            String channelName,
            String posterArtUri,
            long positionMs,
            long durationMs) {
        if (ctx == null || !isValidVideoId(videoId)) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;

        long safePos = Math.max(0L, positionMs);
        long safeDur = Math.max(0L, durationMs);

        if (safeDur > 0L) {
            double ratio = (double) safePos / (double) safeDur;
            if (ratio >= COMPLETION_RATIO) {
                return removeWatchNext(ctx, videoId);
            }
            if (ratio < MIN_PROGRESS_RATIO) {
                return false;
            }
        }

        String cleanTitle = title != null ? title.trim() : "";
        if (cleanTitle.isEmpty()) return false;

        String cleanChannel = channelName != null ? channelName.trim() : "";
        String cleanPoster = posterArtUri != null ? posterArtUri.trim() : "";
        if (cleanPoster.isEmpty()) {
            cleanPoster = defaultPosterArtUri(videoId);
        }

        try {
            ContentResolver resolver = ctx.getContentResolver();
            if (resolver == null) return false;

            ContentValues values = new ContentValues();
            values.put("type", TYPE_CLIP);
            values.put("watch_next_type", WATCH_NEXT_TYPE_CONTINUE);
            values.put("title", cleanTitle);
            if (!cleanChannel.isEmpty()) {
                values.put("short_description", cleanChannel);
            }
            values.put("poster_art_uri", cleanPoster);
            values.put("poster_art_aspect_ratio", ASPECT_RATIO_16_9);
            values.put("intent_uri", buildIntentUri(videoId));
            values.put("internal_provider_id", videoId);
            values.put("last_playback_position_millis", safePos);
            if (safeDur > 0L) {
                values.put("duration_millis", safeDur);
            }
            values.put("last_engagement_time_utc_millis", System.currentTimeMillis());

            long existingId = findProgramId(resolver, videoId);
            if (existingId > 0L) {
                int updated = resolver.update(
                        ContentUris.withAppendedId(WATCH_NEXT_URI, existingId),
                        values,
                        null,
                        null);
                return updated > 0;
            }
            Uri inserted = resolver.insert(WATCH_NEXT_URI, values);
            return inserted != null;
        } catch (Exception e) {
            Log.w(TAG, "updateWatchNext failed for " + videoId, e);
            return false;
        }
    }

    /**
     * Convenience wrapper accepting a JSON payload from the WebView JS bridge.
     */
    public static boolean updateWatchNextJson(Context ctx, String jsonPayload) {
        if (ctx == null || jsonPayload == null || jsonPayload.isEmpty()) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;

        try {
            JSONObject obj = new JSONObject(jsonPayload);
            String videoId = obj.optString("videoId", "").trim();
            if (!isValidVideoId(videoId)) return false;

            long positionMs = Math.max(0L, obj.optLong("positionMs", 0L));
            long durationMs = Math.max(0L, obj.optLong("durationMs", 0L));
            boolean completed =
                    obj.optBoolean("completed", false)
                            || (durationMs > 0L
                                    && ((double) positionMs / (double) durationMs) >= COMPLETION_RATIO);
            if (completed) {
                return removeWatchNext(ctx, videoId);
            }

            String title = obj.optString("title", "").trim();
            String channel = obj.optString("channel", obj.optString("subtitle", "")).trim();
            String poster = obj.optString("posterArtUri", obj.optString("imageUrl", "")).trim();
            return updateWatchNext(ctx, videoId, title, channel, poster, positionMs, durationMs);
        } catch (Exception e) {
            Log.w(TAG, "updateWatchNextJson failed", e);
            return false;
        }
    }

    /**
     * Removes a video from the Android TV "Watch Next" row.
     * Safely no-ops on Android API levels below 26 (Oreo).
     */
    public static boolean removeWatchNext(Context ctx, String videoId) {
        if (ctx == null || !isValidVideoId(videoId)) return false;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;

        try {
            ContentResolver resolver = ctx.getContentResolver();
            if (resolver == null) return false;

            long existingId = findProgramId(resolver, videoId);
            if (existingId <= 0L) return false;

            int deleted = resolver.delete(
                    ContentUris.withAppendedId(WATCH_NEXT_URI, existingId),
                    null,
                    null);
            return deleted > 0;
        } catch (Exception e) {
            Log.w(TAG, "removeWatchNext failed for " + videoId, e);
            return false;
        }
    }

    private static long findProgramId(ContentResolver resolver, String videoId) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(
                    WATCH_NEXT_URI,
                    new String[] { "_id", "internal_provider_id" },
                    null,
                    null,
                    null);
            if (cursor != null) {
                int idCol = cursor.getColumnIndex("_id");
                int provCol = cursor.getColumnIndex("internal_provider_id");
                while (cursor.moveToNext()) {
                    String prov = provCol >= 0 ? cursor.getString(provCol) : null;
                    if (videoId.equals(prov) && idCol >= 0) {
                        return cursor.getLong(idCol);
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "findProgramId failed", e);
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Exception ignored) { }
            }
        }
        return -1L;
    }

    /**
     * Exposes TvContract channel browsable check for diagnostics/compatibility.
     */
    public static boolean isSupportedApiLevel() {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && TvContract.AUTHORITY != null;
    }
}
