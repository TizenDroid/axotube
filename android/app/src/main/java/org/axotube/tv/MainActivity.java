package org.axotube.tv;

import android.app.Activity;
import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.media.MediaMetadata;
import android.media.session.MediaSession;
import android.media.session.PlaybackState;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.Rational;
import android.view.Display;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

/** Android TV WebView shell; local service lives only while this app is running. */
public final class MainActivity extends Activity {
    private static final String TAG = "AxoTube";
    // The 8090 control server (pairing, settings sync, phone commands, and DIAL casting)
    // runs here alongside DialServer's SSDP responder.
    private static final String URL = "http://localhost:8081/tv";
    private static final String TV_USER_AGENT =
            "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 "
                    + "(KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
    // Interactive Smart TV agent with modern Chrome (no CrKey token, which puts YouTube TV into
    // Cast-only "You can cast now" receiver mode and blocks the interactive Home UI).
    static final String ANDROID_TV_USER_AGENT =
            "Mozilla/5.0 (SMART-TV; LINUX; Tizen 7.0) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/125.0.0.0 TV Safari/537.36";
    private LocalProxy server;
    private ControlServer control;
    private volatile DialServer dial;
    private volatile WifiManager.MulticastLock multicastLock;
    private volatile boolean destroyed;
    private volatile boolean autoPipOnLeave = true;
    private volatile boolean playbackActive = false;
    private volatile boolean backgroundAudioEnabled = false;
    private volatile boolean backgroundServiceRunning = false;
    private volatile String currentMediaTitle = "";
    private MediaSession mediaSession;
    private ConfigStore store;
    private WebView webview;
    private final ExecutorService channelExecutor = Executors.newSingleThreadExecutor();
    private static final Pattern DEEP_LINK_VIDEO_ID = Pattern.compile("^[A-Za-z0-9_-]{11}$");
    private static final int REQUEST_VOICE_SEARCH = 4102;
    private volatile String pendingDeepLinkHash;
    private volatile String pendingVoiceQuery;
    private volatile boolean vp9RedTintFixEnabled = false;
    private volatile boolean androidAmbilightEnabled = false;
    private volatile boolean watchNextEnabled = true;
    private volatile boolean voiceSearchEnabled = true;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        immersive();
        initMediaSession();
        BackgroundAudioService.setNoisyListener(() -> dispatchMediaActionToJs("pause", "null"));
        handleDeepLinkIntent(getIntent());
        handleVoiceSearchIntent(getIntent());
        startControlServer();
        try {
            BundleStore bundles = new BundleStore(this);
            server = new LocalProxy(bundles);
            server.start();
            // Same messages the WGT shows: a toast on the next page poll.
            bundles.setNotifier(text -> {
                if (control != null) control.queueToast(text);
            });
            bundles.start();
            if (control != null) control.queueToast("AxoTube service is running");
            startBrowser();
        } catch (Exception e) {
            Log.e(TAG, "Unable to start local AxoTube service", e);
            TextView message = new TextView(this);
            message.setText("AxoTube service failed to start.\n" + e.getMessage() + "\nRestart the app.");
            message.setTextSize(20);
            message.setTextColor(Color.WHITE);
            message.setBackgroundColor(Color.rgb(15, 15, 15));
            message.setPadding(36, 36, 36, 36);
            setContentView(message);
        }
    }

    private void startBackgroundAudioService() {
        if (destroyed) return;
        try {
            Intent intent = new Intent(this, BackgroundAudioService.class);
            intent.putExtra(BackgroundAudioService.EXTRA_TITLE, currentMediaTitle);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                startForegroundService(intent);
            } else {
                startService(intent);
            }
            backgroundServiceRunning = true;
        } catch (Exception e) {
            Log.w(TAG, "Failed to start BackgroundAudioService", e);
            backgroundServiceRunning = false;
        }
    }

    private void stopBackgroundAudioService() {
        if (!backgroundServiceRunning) return;
        backgroundServiceRunning = false;
        try {
            stopService(new Intent(this, BackgroundAudioService.class));
        } catch (Exception e) {
            Log.w(TAG, "Failed to stop BackgroundAudioService", e);
        }
    }

    @Override protected void onResume() {
        super.onResume();
        stopBackgroundAudioService();
        if (webview != null && !destroyed) {
            webview.onResume();
            webview.resumeTimers();
        }
    }

    @Override protected void onPause() {
        super.onPause();
        if (backgroundAudioEnabled && playbackActive && !destroyed) {
            // Keep WebView timers and audio decoder alive in background.
            startBackgroundAudioService();
        } else {
            stopBackgroundAudioService();
            if (webview != null && !destroyed) {
                webview.onPause();
                webview.pauseTimers();
            }
        }
    }

    @Override protected void onStop() {
        super.onStop();
        if (backgroundAudioEnabled && playbackActive && !destroyed) {
            startBackgroundAudioService();
        } else {
            stopBackgroundAudioService();
        }
    }

    static String extractDeepLinkHash(Intent intent) {
        if (intent == null) return null;
        Uri data = intent.getData();
        if (data == null) return null;
        String scheme = data.getScheme();
        if ("axotube".equalsIgnoreCase(scheme)) {
            String host = data.getHost();
            if ("watch".equalsIgnoreCase(host)) {
                String videoId = data.getQueryParameter("v");
                if (videoId != null && DEEP_LINK_VIDEO_ID.matcher(videoId).matches()) {
                    return "#/watch?v=" + videoId;
                }
            } else if ("home".equalsIgnoreCase(host)) {
                return "#/";
            }
            return null;
        }
        if (("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                && "www.youtube.com".equalsIgnoreCase(data.getHost())) {
            String fragment = data.getFragment();
            if (fragment != null && fragment.startsWith("/watch?v=")) {
                String videoId = fragment.substring("/watch?v=".length());
                int amp = videoId.indexOf('&');
                if (amp >= 0) videoId = videoId.substring(0, amp);
                if (DEEP_LINK_VIDEO_ID.matcher(videoId).matches()) {
                    return "#/watch?v=" + videoId;
                }
            }
        }
        return null;
    }

    private void handleDeepLinkIntent(Intent intent) {
        final String hash = extractDeepLinkHash(intent);
        if (hash == null) return;
        pendingDeepLinkHash = hash;
        if (webview != null && !destroyed) {
            runOnUiThread(() -> {
                if (webview == null || destroyed) return;
                webview.loadUrl(URL + hash);
            });
        }
    }

    private void handleVoiceSearchIntent(Intent intent) {
        if (!voiceSearchEnabled) return;
        final String query = VoiceSearchBridge.extractVoiceQuery(intent);
        if (query == null) return;
        pendingVoiceQuery = query;
        if (webview != null && !destroyed) {
            runOnUiThread(() -> {
                if (webview == null || destroyed) return;
                if (VoiceSearchBridge.dispatchToWebView(webview, query)) {
                    pendingVoiceQuery = null;
                }
            });
        }
    }

    private void applyAndroidAmbilightMode(final boolean enabled) {
        androidAmbilightEnabled = enabled;
        runOnUiThread(() -> {
            if (destroyed) return;
            try {
                if (enabled) {
                    getWindow().clearFlags(WindowManager.LayoutParams.FLAG_SECURE);
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED);
                }
            } catch (Exception e) {
                Log.w(TAG, "Failed to update window flags for Android Ambilight mode", e);
            }
            if (webview != null) {
                if (enabled) {
                    try {
                        webview.setLayerType(View.LAYER_TYPE_HARDWARE, null);
                    } catch (Exception e) {
                        Log.w(TAG, "Failed to configure WebView layer for Android Ambilight mode", e);
                    }
                }
                String js = "window.__AXOTUBE_ANDROID_AMBILIGHT__="
                        + (enabled ? "true" : "false") + ";";
                try {
                    webview.evaluateJavascript(js, null);
                } catch (Exception e) {
                    Log.w(TAG, "Failed to sync Android Ambilight flag to WebView", e);
                }
            }
        });
    }

    private void applyVp9RedTintMitigation(final boolean enabled) {
        vp9RedTintFixEnabled = enabled;
        runOnUiThread(() -> {
            if (destroyed) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && enabled) {
                try {
                    getWindow().setColorMode(ActivityInfo.COLOR_MODE_DEFAULT);
                } catch (Exception e) {
                    Log.w(TAG, "Failed to apply sRGB color mode for VP9 red-tint mitigation", e);
                }
            }
            if (webview != null) {
                if (enabled) {
                    try {
                        webview.setLayerType(View.LAYER_TYPE_HARDWARE, null);
                    } catch (Exception e) {
                        Log.w(TAG, "Failed to configure WebView layer for VP9 red-tint mitigation", e);
                    }
                }
                String js = "window.__AXOTUBE_ANDROID_VP9_RED_TINT_FIX__="
                        + (enabled ? "true" : "false") + ";";
                try {
                    webview.evaluateJavascript(js, null);
                } catch (Exception ignored) { }
            }
        });
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLinkIntent(intent);
        handleVoiceSearchIntent(intent);
    }

    @Override protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQUEST_VOICE_SEARCH && resultCode == RESULT_OK && data != null) {
            handleVoiceSearchIntent(data);
        }
    }

    private void initMediaSession() {
        try {
            mediaSession = new MediaSession(this, "AxoTube");
            mediaSession.setFlags(
                    MediaSession.FLAG_HANDLES_MEDIA_BUTTONS
                            | MediaSession.FLAG_HANDLES_TRANSPORT_CONTROLS);
            mediaSession.setCallback(new MediaSession.Callback() {
                @Override public void onPlay() {
                    dispatchMediaActionToJs("play", "null");
                }

                @Override public void onPause() {
                    dispatchMediaActionToJs("pause", "null");
                }

                @Override public void onSkipToNext() {
                    dispatchMediaActionToJs("next", "null");
                }

                @Override public void onSkipToPrevious() {
                    dispatchMediaActionToJs("prev", "null");
                }

                @Override public void onSeekTo(long pos) {
                    dispatchMediaActionToJs("seekTo", String.valueOf(pos));
                }

                @Override public void onStop() {
                    dispatchMediaActionToJs("stop", "null");
                }
            });
            PlaybackState initialState = new PlaybackState.Builder()
                    .setActions(
                            PlaybackState.ACTION_PLAY
                                    | PlaybackState.ACTION_PAUSE
                                    | PlaybackState.ACTION_PLAY_PAUSE
                                    | PlaybackState.ACTION_SKIP_TO_NEXT
                                    | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                                    | PlaybackState.ACTION_SEEK_TO
                                    | PlaybackState.ACTION_STOP)
                    .setState(PlaybackState.STATE_STOPPED, 0L, 1.0f)
                    .build();
            mediaSession.setPlaybackState(initialState);
            mediaSession.setActive(true);
        } catch (Exception e) {
            Log.w(TAG, "MediaSession init failed", e);
            mediaSession = null;
        }
    }

    private void dispatchMediaActionToJs(final String action, final String argExpr) {
        final String safeAction = action == null ? "" : action.replace("\\", "\\\\").replace("'", "\\'");
        runOnUiThread(() -> {
            if (webview == null || destroyed) return;
            String js = "window.__AXOTUBE_ANDROID_MEDIA_ACTION__ && window.__AXOTUBE_ANDROID_MEDIA_ACTION__('"
                    + safeAction + "', " + argExpr + ");";
            webview.evaluateJavascript(js, null);
        });
    }

    private boolean enterPipInternal() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        try {
            PictureInPictureParams params = new PictureInPictureParams.Builder()
                    .setAspectRatio(new Rational(16, 9))
                    .build();
            return enterPictureInPictureMode(params);
        } catch (Exception e) {
            Log.w(TAG, "Failed to enter Picture-in-Picture mode", e);
            return false;
        }
    }

    @Override protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (autoPipOnLeave && playbackActive && !destroyed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            enterPipInternal();
        }
    }

    @Override public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (webview != null && !destroyed) {
            String js = "window.__AXOTUBE_ANDROID_PIP_CHANGE__ && window.__AXOTUBE_ANDROID_PIP_CHANGE__("
                    + (isInPictureInPictureMode ? "true" : "false") + ");";
            webview.evaluateJavascript(js, null);
        }
    }

    private static boolean isHardwareDecoder(MediaCodecInfo info) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            return info.isHardwareAccelerated();
        }
        String name = info.getName() != null ? info.getName().toLowerCase(Locale.US) : "";
        return !name.startsWith("omx.google.")
                && !name.startsWith("c2.android.")
                && !name.contains(".sw.");
    }

    /** Native JavaScript bridge exposed to the WebView as window.AndroidBridge. */
    final class AndroidBridge {
        @JavascriptInterface
        public String setPreferredRefreshRate(final float fps) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
                return "unsupported";
            }
            if (Float.isNaN(fps) || Float.isInfinite(fps)) {
                return "unsupported";
            }
            if (fps <= 0.0f) {
                runOnUiThread(() -> {
                    if (destroyed) return;
                    WindowManager.LayoutParams lp = getWindow().getAttributes();
                    lp.preferredDisplayModeId = 0;
                    getWindow().setAttributes(lp);
                });
                return "reset";
            }
            Display display = getWindowManager() != null ? getWindowManager().getDefaultDisplay() : null;
            if (display == null) return "unsupported";
            Display.Mode current = display.getMode();
            Display.Mode[] modes = display.getSupportedModes();
            if (current == null || modes == null || modes.length == 0) return "unsupported";

            int width = current.getPhysicalWidth();
            int height = current.getPhysicalHeight();
            Display.Mode exactMatch = null;
            float exactDelta = Float.MAX_VALUE;
            Display.Mode doubleMatch = null;
            float doubleDelta = Float.MAX_VALUE;

            for (Display.Mode mode : modes) {
                if (mode.getPhysicalWidth() != width || mode.getPhysicalHeight() != height) {
                    continue;
                }
                float rate = mode.getRefreshRate();
                float diffExact = Math.abs(rate - fps);
                if (diffExact <= 0.1f && diffExact < exactDelta) {
                    exactDelta = diffExact;
                    exactMatch = mode;
                }
                float diffDouble = Math.abs(rate - (fps * 2.0f));
                if (diffDouble <= 0.15f && diffDouble < doubleDelta) {
                    doubleDelta = diffDouble;
                    doubleMatch = mode;
                }
            }

            final Display.Mode chosen = exactMatch != null ? exactMatch : doubleMatch;
            if (chosen == null) return "unsupported";

            final int modeId = chosen.getModeId();
            runOnUiThread(() -> {
                if (destroyed) return;
                WindowManager.LayoutParams lp = getWindow().getAttributes();
                lp.preferredDisplayModeId = modeId;
                getWindow().setAttributes(lp);
            });
            return String.format(Locale.US, "ok:%.2f", chosen.getRefreshRate());
        }

        @JavascriptInterface
        public void updateMediaSession(
                final String title,
                final String channel,
                final String state,
                final long positionMs,
                final long durationMs) {
            playbackActive = "playing".equalsIgnoreCase(state);
            if (title != null) currentMediaTitle = title;
            if (!playbackActive && backgroundServiceRunning) {
                stopBackgroundAudioService();
            }
            if (mediaSession == null) return;
            runOnUiThread(() -> {
                if (mediaSession == null || destroyed) return;
                try {
                    MediaMetadata.Builder meta = new MediaMetadata.Builder()
                            .putString(MediaMetadata.METADATA_KEY_TITLE, title != null ? title : "")
                            .putString(MediaMetadata.METADATA_KEY_ARTIST, channel != null ? channel : "");
                    if (durationMs > 0L) {
                        meta.putLong(MediaMetadata.METADATA_KEY_DURATION, durationMs);
                    }
                    mediaSession.setMetadata(meta.build());

                    int pbState = PlaybackState.STATE_STOPPED;
                    float speed = 0.0f;
                    if ("playing".equalsIgnoreCase(state)) {
                        pbState = PlaybackState.STATE_PLAYING;
                        speed = 1.0f;
                    } else if ("paused".equalsIgnoreCase(state)) {
                        pbState = PlaybackState.STATE_PAUSED;
                    }
                    PlaybackState ps = new PlaybackState.Builder()
                            .setActions(
                                    PlaybackState.ACTION_PLAY
                                            | PlaybackState.ACTION_PAUSE
                                            | PlaybackState.ACTION_PLAY_PAUSE
                                            | PlaybackState.ACTION_SKIP_TO_NEXT
                                            | PlaybackState.ACTION_SKIP_TO_PREVIOUS
                                            | PlaybackState.ACTION_SEEK_TO
                                            | PlaybackState.ACTION_STOP)
                            .setState(pbState, Math.max(0L, positionMs), speed)
                            .build();
                    mediaSession.setPlaybackState(ps);
                } catch (Exception e) {
                    Log.w(TAG, "updateMediaSession failed", e);
                }
            });
        }

        @JavascriptInterface
        public boolean enterPictureInPicture() {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
            final boolean[] result = new boolean[] { false };
            final CountDownLatch latch = new CountDownLatch(1);
            runOnUiThread(() -> {
                try {
                    if (!destroyed) {
                        result[0] = enterPipInternal();
                    }
                } finally {
                    latch.countDown();
                }
            });
            try {
                latch.await(1, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            return result[0];
        }

        @JavascriptInterface
        public void setAutoPipOnLeave(boolean enabled) {
            autoPipOnLeave = enabled;
        }

        @JavascriptInterface
        public void setBackgroundAudioEnabled(boolean enabled) {
            backgroundAudioEnabled = enabled;
            if (!enabled && backgroundServiceRunning) {
                stopBackgroundAudioService();
            }
        }

        @JavascriptInterface
        public void notifyPlaybackState(boolean playing, String title) {
            playbackActive = playing;
            currentMediaTitle = title != null ? title : "";
            if (!playing && backgroundServiceRunning) {
                stopBackgroundAudioService();
            }
        }

        @JavascriptInterface
        public void publishHomeChannel(final String json) {
            if (destroyed || json == null || json.isEmpty()) return;
            final Context appCtx = getApplicationContext();
            try {
                channelExecutor.execute(() -> {
                    if (destroyed) return;
                    SmartChannelPublisher.publishHomeChannel(appCtx, json);
                });
            } catch (Exception e) {
                Log.w(TAG, "Failed to schedule publishHomeChannel", e);
            }
        }

        @JavascriptInterface
        public void publishWatchNext(final String json) {
            if (destroyed || !watchNextEnabled || json == null || json.isEmpty()) return;
            final Context appCtx = getApplicationContext();
            try {
                channelExecutor.execute(() -> {
                    if (destroyed) return;
                    WatchNextPublisher.updateWatchNextJson(appCtx, json);
                });
            } catch (Exception e) {
                Log.w(TAG, "Failed to schedule publishWatchNext", e);
            }
        }

        @JavascriptInterface
        public boolean updateWatchNext(
                final String videoId,
                final String title,
                final String channel,
                final String posterArtUri,
                final long positionMs,
                final long durationMs) {
            if (destroyed || !watchNextEnabled || !WatchNextPublisher.isValidVideoId(videoId)) {
                return false;
            }
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
            final Context appCtx = getApplicationContext();
            try {
                channelExecutor.execute(() -> {
                    if (destroyed) return;
                    WatchNextPublisher.updateWatchNext(
                            appCtx, videoId, title, channel, posterArtUri, positionMs, durationMs);
                });
                return true;
            } catch (Exception e) {
                Log.w(TAG, "Failed to schedule updateWatchNext", e);
                return false;
            }
        }

        @JavascriptInterface
        public boolean removeWatchNext(final String videoId) {
            if (destroyed || !WatchNextPublisher.isValidVideoId(videoId)) return false;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
            final Context appCtx = getApplicationContext();
            try {
                channelExecutor.execute(() -> {
                    if (destroyed) return;
                    WatchNextPublisher.removeWatchNext(appCtx, videoId);
                });
                return true;
            } catch (Exception e) {
                Log.w(TAG, "Failed to schedule removeWatchNext", e);
                return false;
            }
        }

        @JavascriptInterface
        public boolean isWatchNextEnabled() {
            return watchNextEnabled;
        }

        @JavascriptInterface
        public void setWatchNextEnabled(final boolean enabled) {
            watchNextEnabled = enabled;
        }

        @JavascriptInterface
        public boolean isVp9RedTintFixEnabled() {
            return vp9RedTintFixEnabled;
        }

        @JavascriptInterface
        public void setVp9RedTintFixEnabled(final boolean enabled) {
            applyVp9RedTintMitigation(enabled);
        }

        @JavascriptInterface
        public boolean isAndroidAmbilightEnabled() {
            return androidAmbilightEnabled;
        }

        @JavascriptInterface
        public void setAndroidAmbilightEnabled(final boolean enabled) {
            applyAndroidAmbilightMode(enabled);
        }

        @JavascriptInterface
        public boolean isVoiceSearchEnabled() {
            return voiceSearchEnabled;
        }

        @JavascriptInterface
        public void setVoiceSearchEnabled(final boolean enabled) {
            voiceSearchEnabled = enabled;
        }

        @JavascriptInterface
        public String consumePendingVoiceQuery() {
            String q = pendingVoiceQuery;
            pendingVoiceQuery = null;
            return q != null ? q : "";
        }

        @JavascriptInterface
        public boolean startVoiceSearch() {
            if (destroyed || !voiceSearchEnabled) return false;
            runOnUiThread(() -> {
                if (destroyed) return;
                try {
                    startActivityForResult(
                            VoiceSearchBridge.createRecognizerIntent("Search YouTube"),
                            REQUEST_VOICE_SEARCH);
                } catch (Exception e) {
                    Log.w(TAG, "Voice search recognizer unavailable", e);
                }
            });
            return true;
        }

        @JavascriptInterface
        public String getHardwareCodecsJson() {
            boolean av1 = false;
            boolean vp9 = false;
            boolean hevc = false;
            boolean avc = false;
            try {
                MediaCodecList list = new MediaCodecList(MediaCodecList.ALL_CODECS);
                MediaCodecInfo[] infos = list.getCodecInfos();
                if (infos != null) {
                    for (MediaCodecInfo info : infos) {
                        if (info == null || info.isEncoder() || !isHardwareDecoder(info)) continue;
                        String[] types = info.getSupportedTypes();
                        if (types == null) continue;
                        for (String type : types) {
                            if ("video/av01".equalsIgnoreCase(type)) av1 = true;
                            else if ("video/x-vnd.on2.vp9".equalsIgnoreCase(type)) vp9 = true;
                            else if ("video/hevc".equalsIgnoreCase(type)) hevc = true;
                            else if ("video/avc".equalsIgnoreCase(type)) avc = true;
                        }
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "Hardware codec enumeration failed", e);
            }

            boolean hdr10 = false;
            boolean hlg = false;
            boolean dolbyVision = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                try {
                    Display display = getWindowManager() != null ? getWindowManager().getDefaultDisplay() : null;
                    Display.HdrCapabilities hdr = display != null ? display.getHdrCapabilities() : null;
                    if (hdr != null) {
                        int[] types = hdr.getSupportedHdrTypes();
                        if (types != null) {
                            for (int t : types) {
                                if (t == Display.HdrCapabilities.HDR_TYPE_HDR10) hdr10 = true;
                                else if (t == Display.HdrCapabilities.HDR_TYPE_HLG) hlg = true;
                                else if (t == Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION) dolbyVision = true;
                            }
                        }
                    }
                } catch (Exception e) {
                    Log.w(TAG, "HDR capability detection failed", e);
                }
            }

            return "{\"av1\":" + av1
                    + ",\"vp9\":" + vp9
                    + ",\"hevc\":" + hevc
                    + ",\"avc\":" + avc
                    + ",\"hdr\":{\"hdr10\":" + hdr10
                    + ",\"hlg\":" + hlg
                    + ",\"dolbyVision\":" + dolbyVision + "}}";
        }
    }

    /**
     * Starts the 8090 control server. A failure here is logged and does not stop
     * the proxy or the browser: the video page still works, only phone pairing and
     * settings sync are unavailable.
     */
    private void startControlServer() {
        try {
            Map<String, Object> schema = castMap(Json.parse(readAsset("bundles/config-schema.json")));
            store = new ConfigStore(new File(getFilesDir(), "axotube-config-store.json"), schema);
            syncUpgradeFlagsFromStore();
            String page = readAsset("bundles/webConfigPage.html");
            control = new ControlServer("0.0.0.0", ControlServer.DEFAULT_PORT, store, page);
            control.setOnConfigSaved(() -> applyUserAgentFromSave());
            startDialServer(control);
            control.start();
        } catch (Exception e) {
            Log.w(TAG, "Control server not started; phone settings sync is unavailable", e);
            control = null;
            store = null;
        }
    }

    private void startDialServer(ControlServer ctrl) {
        final String token = store != null ? store.authToken() : null;
        final String uuid = (token != null && token.length() >= 32) ? token.substring(0, 32) : null;
        final String model = Build.MODEL != null && !Build.MODEL.trim().isEmpty()
                ? "AxoTube (" + Build.MODEL.trim() + ")"
                : "AxoTube";
        ctrl.setOnDialLaunch(launchData -> Log.i(TAG, "DIAL launch received: " + launchData));
        Thread starter = new Thread(() -> {
            if (destroyed) return;
            WifiManager.MulticastLock lock = null;
            DialServer dial = null;
            try {
                WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wifi != null) {
                    lock = wifi.createMulticastLock("axotube-dial");
                    lock.setReferenceCounted(false);
                    lock.acquire();
                    multicastLock = lock;
                }
                dial = new DialServer(ControlServer.DEFAULT_PORT, uuid, model);
                dial.start();
                if (destroyed) {
                    dial.stop();
                    releaseMulticastLock(lock);
                    return;
                }
                this.dial = dial;
                ctrl.setDialServer(dial);
            } catch (Exception e) {
                Log.w(TAG, "DIAL discovery not started; casting unavailable", e);
                if (dial != null) dial.stop();
                releaseMulticastLock(lock);
                this.dial = null;
                ctrl.setDialServer(null);
            }
        }, "axotube-dial-start");
        starter.setDaemon(true);
        starter.start();
    }

    private static void releaseMulticastLock(WifiManager.MulticastLock lock) {
        if (lock != null && lock.isHeld()) {
            try { lock.release(); } catch (Exception ignored) { }
        }
    }

    private boolean readBooleanConfig(String key, boolean defaultValue) {
        if (store == null) return defaultValue;
        Object value = store.config().get(key);
        return value instanceof Boolean ? ((Boolean) value).booleanValue() : defaultValue;
    }

    private void syncUpgradeFlagsFromStore() {
        vp9RedTintFixEnabled = readBooleanConfig("enableAndroidVp9RedTintFix", false);
        androidAmbilightEnabled = readBooleanConfig("enableAndroidAmbilight", false);
        watchNextEnabled = readBooleanConfig("enableAndroidWatchNext", true);
        voiceSearchEnabled = readBooleanConfig("enableAndroidVoiceSearch", true);
    }

    /** The saved user agent profile, or "auto" when the config store is unavailable. */
    private String currentUserAgentProfile() {
        if (store == null) return "auto";
        Object value = store.config().get("userAgentProfile");
        return value instanceof String ? (String) value : "auto";
    }

    /**
     * Maps a profile to the agent string the WebView sends. "auto" (the default) is
     * the Android TV agent, so YouTube serves the TV layout. "samsung" is the Tizen TV
     * agent. "android" is the phone layout: the WebView's own agent with its "; wv"
     * marker removed. null resets to the default.
     */
    static String selectBundleForUserAgent(String userAgent) {
        if (userAgent == null) return "userScript.legacy.js";
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("(?:Chrom(?:e|ium))/(\\d+)", java.util.regex.Pattern.CASE_INSENSITIVE)
                .matcher(userAgent);
        if (m.find()) {
            try {
                int major = Integer.parseInt(m.group(1));
                if (major >= 88) return "userScript.modern.js";
            } catch (NumberFormatException ignored) { }
        }
        return "userScript.legacy.js";
    }

    static String resolveUserAgent(String profile, String webViewDefault) {
        if ("samsung".equals(profile)) return TV_USER_AGENT;
        if ("android".equals(profile)) {
            if (webViewDefault == null) return null;
            return webViewDefault.replace("; wv", "");
        }
        return ANDROID_TV_USER_AGENT;
    }

    /** Applies the saved profile. Must run on the UI thread; takes effect on the next navigation. */
    private void applyUserAgent() {
        if (webview == null) return;
        webview.getSettings().setUserAgentString(
                resolveUserAgent(currentUserAgentProfile(), WebSettings.getDefaultUserAgent(this)));
    }

    /**
     * Called on the control server's worker thread after a config save that changed
     * something. Waits up to a second for the UI thread, so the new agent is in
     * place before the phone's follow-up reload command arrives.
     */
    private void applyUserAgentFromSave() {
        final CountDownLatch done = new CountDownLatch(1);
        runOnUiThread(() -> {
            try {
                applyUserAgent();
                syncUpgradeFlagsFromStore();
                applyVp9RedTintMitigation(vp9RedTintFixEnabled);
                applyAndroidAmbilightMode(androidAmbilightEnabled);
            } finally {
                done.countDown();
            }
        });
        try {
            done.await(1, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private String readAsset(String name) throws IOException {
        InputStream in = getAssets().open(name);
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) >= 0) bytes.write(buf, 0, n);
            return new String(bytes.toByteArray(), "UTF-8");
        } finally {
            in.close();
        }
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> castMap(Object value) throws IOException {
        if (!(value instanceof Map)) throw new IOException("config-schema.json is not an object");
        return (Map<String, Object>) value;
    }

    private void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(
                View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    private void startBrowser() {
        webview = new WebView(this);
        webview.setBackgroundColor(Color.rgb(15, 15, 15));
        webview.setFocusable(true);
        webview.setFocusableInTouchMode(true);
        AndroidBridge bridge = new AndroidBridge();
        webview.addJavascriptInterface(bridge, "AndroidBridge");
        webview.addJavascriptInterface(bridge, "AxoTubeAndroid");
        applyVp9RedTintMitigation(vp9RedTintFixEnabled);
        applyAndroidAmbilightMode(androidAmbilightEnabled);
        webview.setWebViewClient(new WebViewClient() {
            @Override public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                if (destroyed || view == null) return;
                String flagJs = "window.__AXOTUBE_ANDROID_VP9_RED_TINT_FIX__="
                        + (vp9RedTintFixEnabled ? "true" : "false") + ";"
                        + "window.__AXOTUBE_ANDROID_AMBILIGHT__="
                        + (androidAmbilightEnabled ? "true" : "false") + ";";
                view.evaluateJavascript(flagJs, null);
                String pending = pendingVoiceQuery;
                if (voiceSearchEnabled && pending != null && !pending.isEmpty()) {
                    if (VoiceSearchBridge.dispatchToWebView(view, pending)) {
                        pendingVoiceQuery = null;
                    }
                }
            }

            @Override public void onReceivedError(WebView view, int errorCode,
                    String description, String failingUrl) {
                Log.w(TAG, "WebView error " + errorCode + ": " + description + " at " + failingUrl);
            }

            // Sub-resources (icons, fonts, scripts) do not reach the main-frame callback
            // above. These report them, with the URL and status, to logcat.
            @Override public void onReceivedHttpError(WebView view, WebResourceRequest request,
                    WebResourceResponse response) {
                Log.w(TAG, "HTTP " + response.getStatusCode() + " for " + request.getUrl());
            }

            @Override public void onReceivedError(WebView view, WebResourceRequest request,
                    WebResourceError error) {
                if (request.isForMainFrame()) return; // already logged above
                Log.w(TAG, "Resource error " + error.getErrorCode() + ": " + error.getDescription()
                        + " at " + request.getUrl());
            }
        });
        webview.setWebChromeClient(new WebChromeClient());
        WebSettings settings = webview.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setSupportMultipleWindows(false);
        applyUserAgent();
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        FrameLayout screen = new FrameLayout(this);
        screen.setBackgroundColor(Color.rgb(15, 15, 15));
        screen.addView(webview, new FrameLayout.LayoutParams(-1, -1));
        setContentView(screen);
        webview.requestFocus();
        String initialHash = pendingDeepLinkHash;
        webview.loadUrl(initialHash != null ? URL + initialHash : URL);
    }

    private static int tvMediaCode(int androidCode) {
        switch (androidCode) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: return 10252;
            case KeyEvent.KEYCODE_MEDIA_PLAY: return 415;
            case KeyEvent.KEYCODE_MEDIA_PAUSE: return 19;
            case KeyEvent.KEYCODE_MEDIA_STOP: return 413;
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: return 417;
            case KeyEvent.KEYCODE_MEDIA_REWIND: return 412;
            case KeyEvent.KEYCODE_MEDIA_NEXT: return 10233;
            case KeyEvent.KEYCODE_MEDIA_PREVIOUS: return 10232;
            default: return 0;
        }
    }

    @Override public boolean dispatchKeyEvent(KeyEvent event) {
        int media = tvMediaCode(event.getKeyCode());
        if (media != 0 && webview != null) {
            if (event.getAction() == KeyEvent.ACTION_DOWN && event.getRepeatCount() == 0) {
                // YouTube TV registers media keys as the Tizen Web key codes.
                String js = "(function(){var e=new KeyboardEvent('keydown',{bubbles:true,cancelable:true});"
                        + "Object.defineProperty(e,'keyCode',{get:function(){return " + media + ";}});"
                        + "Object.defineProperty(e,'which',{get:function(){return " + media + ";}});"
                        // A document event bubbles to window. Dispatch once to
                        // avoid toggling playback twice for one remote keypress.
                        + "document.dispatchEvent(e);})();";
                webview.evaluateJavascript(js, null);
            }
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    @Override public void onBackPressed() {
        if (webview != null && webview.canGoBack()) webview.goBack();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        destroyed = true;
        BackgroundAudioService.setNoisyListener(null);
        stopBackgroundAudioService();
        if (mediaSession != null) {
            try {
                mediaSession.setActive(false);
                mediaSession.release();
            } catch (Exception ignored) { }
            mediaSession = null;
        }
        if (webview != null) {
            webview.loadUrl("about:blank");
            webview.destroy();
            webview = null;
        }
        final DialServer dial = this.dial;
        final WifiManager.MulticastLock lockToRelease = this.multicastLock;
        this.dial = null;
        this.multicastLock = null;
        if (dial != null || lockToRelease != null) {
            Thread stopper = new Thread(() -> {
                if (dial != null) dial.stop();
                releaseMulticastLock(lockToRelease);
            }, "axotube-dial-stop");
            stopper.setDaemon(true);
            stopper.start();
        }
        channelExecutor.shutdownNow();
        if (server != null) server.stop();
        if (control != null) control.stop();
        super.onDestroy();
    }
}
