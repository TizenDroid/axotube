package org.axotube.tv;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.tv.TvContract;
import android.net.Uri;
import android.os.Build;
import android.util.Log;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Publishes AxoTube Home recommendations to an Android TV browsable Preview Channel
 * and updates the Android TV "Watch Next" row using only standard Android SDK APIs
 * (zero AndroidX / TvProvider library dependencies).
 */
public final class SmartChannelPublisher {
    private static final String TAG = "AxoTubeChannel";
    private static final String PREFS_NAME = "axotube_tv_prefs";
    private static final String PREF_CHANNEL_ID = "axotube_tv_channel_id";

    private static final Uri CHANNELS_URI = Uri.parse("content://android.media.tv/channel");
    private static final Uri PREVIEW_PROGRAMS_URI = Uri.parse("content://android.media.tv/preview_program");
    private static final Uri WATCH_NEXT_URI = Uri.parse("content://android.media.tv/watch_next_program");

    // Standard TvContract PreviewProgram / WatchNextProgram integer constants (API 26+).
    private static final String TYPE_PREVIEW = "TYPE_PREVIEW";
    private static final int TYPE_CLIP = 4;
    private static final int ASPECT_RATIO_16_9 = 0;
    private static final int WATCH_NEXT_TYPE_CONTINUE = 0;

    private static final int MAX_PROGRAMS = 12;
    private static final Pattern VIDEO_ID_PATTERN = Pattern.compile("^[A-Za-z0-9_-]{11}$");

    private SmartChannelPublisher() {}

    public static boolean isValidVideoId(String videoId) {
        return videoId != null && VIDEO_ID_PATTERN.matcher(videoId).matches();
    }

    /**
     * Creates or reuses the "AxoTube" browsable preview channel, clears stale preview
     * programs for that channel, and inserts up to 12 recommendations from JSON.
     */
    public static void publishHomeChannel(Context ctx, String jsonPayload) {
        if (ctx == null || jsonPayload == null || jsonPayload.isEmpty()) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;

        try {
            JSONArray items;
            String trimmed = jsonPayload.trim();
            if (trimmed.startsWith("[")) {
                items = new JSONArray(trimmed);
            } else {
                JSONObject root = new JSONObject(trimmed);
                items = root.optJSONArray("items");
            }
            if (items == null || items.length() == 0) return;

            ContentResolver resolver = ctx.getContentResolver();
            if (resolver == null) return;

            long channelId = ensureChannel(ctx, resolver);
            if (channelId <= 0L) return;

            // Clear stale preview programs belonging to our channel.
            try {
                resolver.delete(
                        PREVIEW_PROGRAMS_URI,
                        "channel_id = ?",
                        new String[] { String.valueOf(channelId) });
            } catch (Exception e) {
                Log.w(TAG, "Failed to clear stale preview programs", e);
            }

            int inserted = 0;
            for (int i = 0; i < items.length() && inserted < MAX_PROGRAMS; i++) {
                JSONObject item = items.optJSONObject(i);
                if (item == null) continue;
                String videoId = item.optString("videoId", "").trim();
                String title = item.optString("title", "").trim();
                String channelName = item.optString("channel", item.optString("subtitle", "")).trim();
                String posterArtUri = item.optString("posterArtUri", item.optString("imageUrl", "")).trim();

                if (!isValidVideoId(videoId) || title.isEmpty()) continue;
                if (posterArtUri.isEmpty()) {
                    posterArtUri = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
                }

                ContentValues values = new ContentValues();
                values.put("channel_id", channelId);
                values.put("type", TYPE_CLIP);
                values.put("title", title);
                values.put("short_description", channelName);
                values.put("poster_art_uri", posterArtUri);
                values.put("poster_art_aspect_ratio", ASPECT_RATIO_16_9);
                values.put("intent_uri", "axotube://watch?v=" + videoId);
                values.put("internal_provider_id", videoId);
                values.put("weight", MAX_PROGRAMS - inserted);

                try {
                    resolver.insert(PREVIEW_PROGRAMS_URI, values);
                    inserted++;
                } catch (Exception e) {
                    Log.w(TAG, "Failed to insert preview program " + videoId, e);
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "publishHomeChannel failed", e);
        }
    }

    /**
     * Upserts an in-progress video into the Android TV "Watch Next" row, or removes
     * it once playback completion exceeds 95%.
     */
    public static void publishWatchNext(Context ctx, String jsonPayload) {
        if (ctx == null || jsonPayload == null || jsonPayload.isEmpty()) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;

        try {
            JSONObject obj = new JSONObject(jsonPayload);
            String videoId = obj.optString("videoId", "").trim();
            if (!isValidVideoId(videoId)) return;

            ContentResolver resolver = ctx.getContentResolver();
            if (resolver == null) return;

            long positionMs = Math.max(0L, obj.optLong("positionMs", 0L));
            long durationMs = Math.max(0L, obj.optLong("durationMs", 0L));
            boolean completed =
                    obj.optBoolean("completed", false)
                            || (durationMs > 0L && positionMs >= (long) (durationMs * 0.95));

            long existingId = findWatchNextProgramId(resolver, videoId);
            if (completed) {
                if (existingId > 0L) {
                    try {
                        resolver.delete(ContentUris.withAppendedId(WATCH_NEXT_URI, existingId), null, null);
                    } catch (Exception e) {
                        Log.w(TAG, "Failed to remove completed watch_next_program", e);
                    }
                }
                return;
            }

            String title = obj.optString("title", "").trim();
            if (title.isEmpty()) return;
            String channelName = obj.optString("channel", obj.optString("subtitle", "")).trim();
            String posterArtUri = obj.optString("posterArtUri", obj.optString("imageUrl", "")).trim();
            if (posterArtUri.isEmpty()) {
                posterArtUri = "https://i.ytimg.com/vi/" + videoId + "/hqdefault.jpg";
            }

            ContentValues values = new ContentValues();
            values.put("type", TYPE_CLIP);
            values.put("watch_next_type", WATCH_NEXT_TYPE_CONTINUE);
            values.put("title", title);
            values.put("short_description", channelName);
            values.put("poster_art_uri", posterArtUri);
            values.put("poster_art_aspect_ratio", ASPECT_RATIO_16_9);
            values.put("intent_uri", "axotube://watch?v=" + videoId);
            values.put("internal_provider_id", videoId);
            values.put("last_playback_position_millis", positionMs);
            if (durationMs > 0L) {
                values.put("duration_millis", durationMs);
            }
            values.put("last_engagement_time_utc_millis", System.currentTimeMillis());

            if (existingId > 0L) {
                resolver.update(ContentUris.withAppendedId(WATCH_NEXT_URI, existingId), values, null, null);
            } else {
                resolver.insert(WATCH_NEXT_URI, values);
            }
        } catch (Exception e) {
            Log.w(TAG, "publishWatchNext failed", e);
        }
    }

    private static long ensureChannel(Context ctx, ContentResolver resolver) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        long savedId = prefs.getLong(PREF_CHANNEL_ID, -1L);
        if (savedId > 0L && channelExists(resolver, savedId)) {
            return savedId;
        }

        ContentValues values = new ContentValues();
        values.put("type", TYPE_PREVIEW);
        values.put("display_name", "AxoTube");
        values.put("app_link_intent_uri", "axotube://home");
        values.put("internal_provider_id", "axotube_home_channel");

        Uri insertedUri = resolver.insert(CHANNELS_URI, values);
        if (insertedUri == null) return -1L;

        long channelId = ContentUris.parseId(insertedUri);
        if (channelId > 0L) {
            prefs.edit().putLong(PREF_CHANNEL_ID, channelId).apply();
            try {
                TvContract.requestChannelBrowsable(ctx, channelId);
            } catch (Exception e) {
                Log.w(TAG, "requestChannelBrowsable failed", e);
            }
        }
        return channelId;
    }

    private static boolean channelExists(ContentResolver resolver, long channelId) {
        Cursor cursor = null;
        try {
            cursor = resolver.query(
                    ContentUris.withAppendedId(CHANNELS_URI, channelId),
                    new String[] { "_id" },
                    null,
                    null,
                    null);
            return cursor != null && cursor.moveToFirst();
        } catch (Exception e) {
            return false;
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Exception ignored) {}
            }
        }
    }

    private static long findWatchNextProgramId(ContentResolver resolver, String videoId) {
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
            Log.w(TAG, "findWatchNextProgramId failed", e);
        } finally {
            if (cursor != null) {
                try {
                    cursor.close();
                } catch (Exception ignored) {}
            }
        }
        return -1L;
    }
}
