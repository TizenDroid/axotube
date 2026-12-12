package org.axotube.tv;

import android.app.SearchManager;
import android.content.Intent;
import android.net.Uri;
import android.speech.RecognizerIntent;
import android.util.Log;
import android.webkit.WebView;
import java.util.ArrayList;

/**
 * Extracts voice / launcher search queries from Android TV Intents and dispatches
 * them safely (JSON-escaped) into the WebView via window.__axotubeVoiceSearch(query).
 */
public final class VoiceSearchBridge {
    private static final String TAG = "AxoTubeVoiceSearch";
    public static final String ACTION_GMS_SEARCH = "com.google.android.gms.actions.SEARCH_ACTION";
    public static final String ACTION_MEDIA_PLAY_FROM_SEARCH =
            "android.media.action.MEDIA_PLAY_FROM_SEARCH";
    public static final int MAX_QUERY_LENGTH = 256;

    private VoiceSearchBridge() {}

    /**
     * Extracts a non-empty search query from an Android TV voice/search Intent.
     * Supports RecognizerIntent.EXTRA_RESULTS, SearchManager.QUERY, ACTION_SEARCH,
     * MEDIA_PLAY_FROM_SEARCH, and axotube://search?q=... deep links.
     */
    public static String extractVoiceQuery(Intent intent) {
        if (intent == null) return null;

        try {
            ArrayList<String> results =
                    intent.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (results != null && !results.isEmpty()) {
                String first = normalizeQuery(results.get(0));
                if (first != null) return first;
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to read RecognizerIntent.EXTRA_RESULTS", e);
        }

        try {
            String searchMgrQuery = normalizeQuery(intent.getStringExtra(SearchManager.QUERY));
            if (searchMgrQuery != null) return searchMgrQuery;
        } catch (Exception e) {
            Log.w(TAG, "Failed to read SearchManager.QUERY", e);
        }

        String action = intent.getAction();
        boolean isSearchAction =
                Intent.ACTION_SEARCH.equals(action)
                        || ACTION_GMS_SEARCH.equals(action)
                        || ACTION_MEDIA_PLAY_FROM_SEARCH.equals(action)
                        || RecognizerIntent.ACTION_RECOGNIZE_SPEECH.equals(action);
        if (isSearchAction) {
            try {
                String extraQuery = normalizeQuery(intent.getStringExtra("query"));
                if (extraQuery != null) return extraQuery;
                String extraText = normalizeQuery(intent.getStringExtra(Intent.EXTRA_TEXT));
                if (extraText != null) return extraText;
            } catch (Exception e) {
                Log.w(TAG, "Failed to read fallback search extras", e);
            }
        }

        Uri data = intent.getData();
        if (data != null
                && "axotube".equalsIgnoreCase(data.getScheme())
                && "search".equalsIgnoreCase(data.getHost())) {
            String q = normalizeQuery(data.getQueryParameter("q"));
            if (q != null) return q;
            String sq = normalizeQuery(data.getQueryParameter("search_query"));
            if (sq != null) return sq;
        }

        return null;
    }

    /**
     * Trims whitespace, collapses newlines/tabs, and enforces MAX_QUERY_LENGTH.
     */
    public static String normalizeQuery(String raw) {
        if (raw == null) return null;
        String cleaned = raw.replace('\r', ' ').replace('\n', ' ').replace('\t', ' ').trim();
        if (cleaned.isEmpty()) return null;
        if (cleaned.length() > MAX_QUERY_LENGTH) {
            cleaned = cleaned.substring(0, MAX_QUERY_LENGTH).trim();
        }
        return cleaned.isEmpty() ? null : cleaned;
    }

    /**
     * Encodes a string as a safe JSON string literal suitable for embedding in JS.
     */
    public static String escapeJsonString(String value) {
        if (value == null) return "\"\"";
        StringBuilder sb = new StringBuilder(value.length() + 16);
        sb.append('"');
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '"':
                    sb.append("\\\"");
                    break;
                case '\\':
                    sb.append("\\\\");
                    break;
                case '\b':
                    sb.append("\\b");
                    break;
                case '\f':
                    sb.append("\\f");
                    break;
                case '\n':
                    sb.append("\\n");
                    break;
                case '\r':
                    sb.append("\\r");
                    break;
                case '\t':
                    sb.append("\\t");
                    break;
                case '<':
                    sb.append("\\u003c");
                    break;
                case '>':
                    sb.append("\\u003e");
                    break;
                case '&':
                    sb.append("\\u0026");
                    break;
                case '\u2028':
                    sb.append("\\u2028");
                    break;
                case '\u2029':
                    sb.append("\\u2029");
                    break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                    break;
            }
        }
        sb.append('"');
        return sb.toString();
    }

    /**
     * Builds the JavaScript snippet that invokes window.__axotubeVoiceSearch(query).
     */
    public static String buildDispatchScript(String query) {
        String clean = normalizeQuery(query);
        if (clean == null) return null;
        return "window.__axotubeVoiceSearch && window.__axotubeVoiceSearch("
                + escapeJsonString(clean)
                + ");";
    }

    /**
     * Dispatches a recognized voice query into the WebView. Must be called on the UI thread.
     */
    public static boolean dispatchToWebView(WebView webView, String query) {
        if (webView == null) return false;
        String js = buildDispatchScript(query);
        if (js == null) return false;
        try {
            webView.evaluateJavascript(js, null);
            return true;
        } catch (Exception e) {
            Log.w(TAG, "dispatchToWebView failed", e);
            return false;
        }
    }

    /**
     * Builds a standard Android TV speech recognizer Intent.
     */
    public static Intent createRecognizerIntent(String prompt) {
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(
                RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        if (prompt != null && !prompt.trim().isEmpty()) {
            intent.putExtra(RecognizerIntent.EXTRA_PROMPT, prompt.trim());
        }
        return intent;
    }
}
