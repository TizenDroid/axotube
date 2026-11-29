package org.axotube.tv;

import android.app.Activity;
import android.content.Context;
import android.net.wifi.WifiManager;
import android.os.Build;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import android.graphics.Color;
import android.os.Bundle;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.TextView;
import android.widget.FrameLayout;
import android.util.Log;

/** Android TV WebView shell; local service lives only while this app is running. */
public final class MainActivity extends Activity {
    private static final String TAG = "AxoTube";
    // The 8090 control server (pairing, settings sync, phone commands, and DIAL casting)
    // runs here alongside DialServer's SSDP responder.
    private static final String URL = "http://localhost:8081/tv";
    private static final String TV_USER_AGENT =
            "Mozilla/5.0 (SMART-TV; LINUX; Tizen 4.0) AppleWebKit/537.3 "
                    + "(KHTML, like Gecko) SamsungBrowser/2.1 TV Safari/537.3";
    // What an Android TV sends (Chromecast / Google TV family). YouTube serves its TV layout to it.
    static final String ANDROID_TV_USER_AGENT =
            "Mozilla/5.0 (Linux; Android 12; Android TV) AppleWebKit/537.36 "
                    + "(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36 CrKey/1.56.500000";
    private LocalProxy server;
    private ControlServer control;
    private volatile DialServer dial;
    private volatile WifiManager.MulticastLock multicastLock;
    private volatile boolean destroyed;
    private ConfigStore store;
    private WebView webview;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        immersive();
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

    /**
     * Starts the 8090 control server. A failure here is logged and does not stop
     * the proxy or the browser: the video page still works, only phone pairing and
     * settings sync are unavailable.
     */
    private void startControlServer() {
        try {
            Map<String, Object> schema = castMap(Json.parse(readAsset("bundles/config-schema.json")));
            store = new ConfigStore(new File(getFilesDir(), "axotube-config-store.json"), schema);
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
        webview.setWebViewClient(new WebViewClient() {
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
        webview.loadUrl(URL);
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
        if (server != null) server.stop();
        if (control != null) control.stop();
        super.onDestroy();
    }
}
