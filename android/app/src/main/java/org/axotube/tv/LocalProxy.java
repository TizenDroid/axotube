package org.axotube.tv;

import android.util.Log;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URI;
import java.net.URL;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;
import java.util.zip.InflaterInputStream;

/** A loopback-only HTTP origin equivalent to standalone/service/index.js. */
final class LocalProxy {
    static final int PORT = 8081;
    private static final String TAG = "AxoTubeProxy";
    private static final String DEFAULT_ORIGIN = "http://localhost:" + PORT;
    private static final int HEADER_LIMIT = 32768;
    private static final int BODY_LIMIT = 8 * 1024 * 1024;
    private static final String CHUNKS_PREFIX = "/axotube/chunks/";
    private static final Pattern CHUNK_NAME_PATTERN = Pattern.compile("^[a-z0-9-]+\\.js$");
    private static final Pattern SCRIPT_NONCE_PATTERN = Pattern.compile(
            "<script\\b[^>]*\\bnonce\\s*=\\s*(?:\"([^\"]+)\"|'([^']+)'|([^\\s\"'=<>`]+))",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern VALID_NONCE_PATTERN = Pattern.compile("^[A-Za-z0-9+/=_-]{4,128}$");
    private static final String NOOP_SW_JS =
            "self.addEventListener('install',function(){self.skipWaiting();});"
            + "self.addEventListener('activate',function(e){e.waitUntil(self.registration.unregister());});";
    private static final int MAX_GZIP_CACHE_ENTRIES = 32;
    // One line per upstream response (path, status, content type, encoding). Turn off
    // once the APK's icon issue is resolved.
    private static final boolean LOG_REQUESTS = true;
    private static final Set<String> CORS_HOSTS = new HashSet<>(Arrays.asList(
            "www.gstatic.com", "fonts.gstatic.com", "yt3.ggpht.com", "clients1.google.com",
            "s.youtube.com", "suggestqueries-clients6.youtube.com", "jnn-pa.googleapis.com",
            "youtubetoken-pa.googleapis.com", "oauthdelegation-pa.googleapis.com",
            "youtubei-att.googleapis.com", "youtubei.googleapis.com",
            "yt3.googleusercontent.com", "redirector.googlevideo.com",
            "i.ytimg.com", "lh3.googleusercontent.com",
            "www.youtube.com", "youtube.com"));
    private static final Set<String> DROP_RESPONSE = new HashSet<>(Arrays.asList(
            "content-encoding", "content-length", "transfer-encoding",
            "content-security-policy", "alt-svc", "connection",
            "access-control-allow-origin", "access-control-allow-credentials",
            "access-control-expose-headers", "keep-alive"));
    private static final List<String> DEFAULT_EXPOSE_HEADERS = Arrays.asList(
            "Content-Length", "Content-Range", "Accept-Ranges", "Content-Type",
            "X-Head-Time-Millis", "X-Head-Seqnum", "X-Walltime-Ms", "X-Segment-Lmt",
            "X-Bandwidth-Est", "X-Bandwidth-Est3", "X-Response-Itag", "X-Restrict-Formats-Hint");
    // Same host list as COOKIE_CORS_HOSTS in service/proxy/authHeaders.js.
    private static final Set<String> COOKIE_CORS_HOSTS = new HashSet<>(Arrays.asList(
            "www.youtube.com", "youtube.com", "s.youtube.com",
            "suggestqueries-clients6.youtube.com", "youtubei-att.googleapis.com"));
    // Same host list as ACCOUNT_CORS_HOSTS in service/proxy/authHeaders.js: the hosts that also
    // identify the account by its Authorization header. The last one the page sent on /youtubei/
    // is kept and given to /api/stats/ requests, which cannot carry one themselves.
    private static final Set<String> ACCOUNT_CORS_HOSTS = new HashSet<>(Arrays.asList(
            "www.youtube.com", "youtube.com", "s.youtube.com",
            "suggestqueries-clients6.youtube.com", "youtubei-att.googleapis.com"));
    // Same host list as BEARER_AUTH_CORS_HOSTS in service/proxy/authHeaders.js.
    private static final Set<String> BEARER_AUTH_CORS_HOSTS = new HashSet<>(Arrays.asList(
            "youtubetoken-pa.googleapis.com", "oauthdelegation-pa.googleapis.com",
            "youtubei.googleapis.com", "youtubei-att.googleapis.com"));
    private static volatile String lastYoutubeAuthorization = null;
    private static volatile String lastYoutubeAuthUser = null;
    private static final Set<String> DROP_REQUEST = new HashSet<>(Arrays.asList(
            "host", "connection", "proxy-connection", "content-length", "transfer-encoding",
            "accept-encoding", "upgrade"));

    private final BundleStore bundles;
    private final ExecutorService workers = Executors.newFixedThreadPool(12);
    private final Map<String, byte[]> gzipCache = new LinkedHashMap<String, byte[]>(32, 0.75f, true) {
        @Override protected boolean removeEldestEntry(Map.Entry<String, byte[]> eldest) {
            return size() > MAX_GZIP_CACHE_ENTRIES;
        }
    };
    private ServerSocket listener;

    LocalProxy(BundleStore bundles) {
        this.bundles = bundles;
    }

    void start() throws Exception {
        // Never expose the proxy on the TV's LAN or an emulator's public interface.
        listener = new ServerSocket(PORT, 32, InetAddress.getByName("127.0.0.1"));
        Thread acceptor = new Thread(() -> {
            while (!listener.isClosed()) {
                try {
                    Socket client = listener.accept();
                    client.setSoTimeout(30000);
                    workers.execute(() -> serve(client));
                } catch (Exception e) {
                    if (!listener.isClosed()) Log.w(TAG, "Accept error", e);
                }
            }
        }, "axotube-proxy-accept");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    void stop() {
        try { if (listener != null) listener.close(); } catch (IOException ignored) { }
        workers.shutdownNow();
    }

    private static final class Request {
        String method;
        String target;
        Map<String, String> headers = new HashMap<>();
        byte[] body;
    }

    private static String readLine(InputStream in, int max) throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (out.size() >= max) throw new IOException("HTTP header too long");
            if (b != '\r') out.write(b);
        }
        if (b == -1 && out.size() == 0) return null;
        return out.toString("ISO-8859-1");
    }

    private static void readFully(InputStream stream, byte[] into, int offset, int count) throws IOException {
        while (count > 0) {
            int n = stream.read(into, offset, count);
            if (n < 0) throw new IOException("Unexpected EOF in request body");
            offset += n;
            count -= n;
        }
    }

    private static Request readRequest(InputStream stream) throws Exception {
        String first = readLine(stream, 8192);
        if (first == null) return null;
        String[] parts = first.split(" ", 3);
        if (parts.length != 3 || !parts[2].startsWith("HTTP/") || !parts[1].startsWith("/")) {
            throw new IOException("Malformed HTTP request");
        }
        Request result = new Request();
        result.method = parts[0].toUpperCase(Locale.ROOT);
        result.target = parts[1];
        int total = first.length();
        while (true) {
            String line = readLine(stream, 8192);
            if (line == null || line.isEmpty()) break;
            total += line.length();
            if (total > HEADER_LIMIT) throw new IOException("Too many HTTP headers");
            int colon = line.indexOf(':');
            if (colon > 0) {
                String key = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                String value = line.substring(colon + 1).trim();
                result.headers.put(key, value);
            }
        }
        if ("chunked".equalsIgnoreCase(result.headers.get("transfer-encoding"))) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            while (true) {
                String sizeText = readLine(stream, 128);
                if (sizeText == null) throw new IOException("EOF in chunks");
                int semi = sizeText.indexOf(';');
                long size = Long.parseLong(semi == -1 ? sizeText.trim() : sizeText.substring(0, semi).trim(), 16);
                if (size < 0 || size > BODY_LIMIT - bytes.size()) throw new IOException("Body exceeds limit");
                if (size == 0) {
                    while (true) {
                        String trailer = readLine(stream, 8192);
                        if (trailer == null || trailer.isEmpty()) break;
                    }
                    break;
                }
                byte[] block = new byte[(int) size];
                readFully(stream, block, 0, block.length);
                bytes.write(block);
                if (readLine(stream, 2) == null) throw new IOException("Missing chunk terminator");
            }
            result.body = bytes.toByteArray();
        } else {
            String lengthText = result.headers.get("content-length");
            long size = lengthText == null ? 0 : Long.parseLong(lengthText);
            if (size < 0 || size > BODY_LIMIT) throw new IOException("Request body exceeds limit");
            result.body = new byte[(int) size];
            readFully(stream, result.body, 0, result.body.length);
        }
        return result;
    }

    static String resolveRequestOrigin(Map<String, String> headers) {
        if (headers != null) {
            String host = headers.get("host");
            if (host != null) {
                host = host.trim();
                if (!host.isEmpty() && host.matches("[a-zA-Z0-9.\\-:\\[\\]]+")) {
                    return "http://" + host;
                }
            }
        }
        return DEFAULT_ORIGIN;
    }

    static String extractScriptNonce(String html) {
        if (html == null || html.isEmpty()) return "";
        Matcher m = SCRIPT_NONCE_PATTERN.matcher(html);
        if (!m.find()) return "";
        String candidate = m.group(1) != null ? m.group(1)
                : (m.group(2) != null ? m.group(2) : m.group(3));
        if (candidate == null || !VALID_NONCE_PATTERN.matcher(candidate).matches()) return "";
        return candidate;
    }

    static boolean isHtmlShellPath(String path) {
        if (path == null) return false;
        int qIdx = path.indexOf('?');
        String pathname = qIdx >= 0 ? path.substring(0, qIdx) : path;
        return "/tv".equals(pathname) || "/tv/".equals(pathname)
                || "/tv/splash".equals(pathname) || "/tv/splash/".equals(pathname);
    }

    static boolean isServiceWorkerPath(String path) {
        if (path == null) return false;
        int qIdx = path.indexOf('?');
        String pathname = qIdx >= 0 ? path.substring(0, qIdx) : path;
        return "/tv/sw.js".equals(pathname) || "/sw.js".equals(pathname);
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 204: return "No Content";
            case 206: return "Partial Content";
            case 301: return "Moved Permanently";
            case 302: return "Found";
            case 304: return "Not Modified";
            case 400: return "Bad Request";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            default: return "Response";
        }
    }

    /**
     * The origin to echo for a credentialed request, or null to keep the wildcard.
     * Browsers refuse "*" when credentials are sent (the googlevideo playback POST
     * does this), so only the loopback page and youtube.com are echoed.
     */
    static String corsOrigin(String origin) {
        if (origin == null) return null;
        if (origin.matches("https?://(localhost|127\\.0\\.0\\.1)(:\\d+)?")) return origin;
        if (origin.equals("https://www.youtube.com")) return origin;
        return null;
    }

    private static void appendCorsOrigin(StringBuilder text, String requestOrigin) {
        String origin = corsOrigin(requestOrigin);
        if (origin == null) {
            text.append("Access-Control-Allow-Origin: *\r\n");
            return;
        }
        text.append("Access-Control-Allow-Origin: ").append(origin).append("\r\n");
        text.append("Access-Control-Allow-Credentials: true\r\n");
        text.append("Vary: Origin\r\n");
    }

    static String mergeExposeHeaders(List<String> upstreamValues) {
        java.util.ArrayList<String> merged = new java.util.ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (String h : DEFAULT_EXPOSE_HEADERS) {
            if (seen.add(h.toLowerCase(Locale.ROOT))) merged.add(h);
        }
        if (upstreamValues != null) {
            for (String raw : upstreamValues) {
                if (raw == null) continue;
                for (String part : raw.split(",")) {
                    String trimmed = part.trim();
                    if (trimmed.isEmpty() || trimmed.contains("\r") || trimmed.contains("\n")) continue;
                    if (seen.add(trimmed.toLowerCase(Locale.ROOT))) {
                        merged.add(trimmed);
                    }
                }
            }
        }
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < merged.size(); i++) {
            if (i > 0) sb.append(", ");
            sb.append(merged.get(i));
        }
        return sb.toString();
    }

    private static void startResponse(OutputStream out, int status, Map<String, List<String>> headers,
                                      boolean cors, boolean bodyPresent, long length, String requestOrigin) throws Exception {
        StringBuilder text = new StringBuilder("HTTP/1.1 " + status + " " + reason(status) + "\r\n");
        text.append("Connection: close\r\n");
        if (cors) {
            appendCorsOrigin(text, requestOrigin);
            text.append("Access-Control-Allow-Methods: GET, POST, OPTIONS, PUT, PATCH, DELETE\r\n");
            text.append("Access-Control-Allow-Headers: Content-Type, Range, Accept, Origin, Referer\r\n");
            java.util.ArrayList<String> upstreamExpose = null;
            if (headers != null) {
                for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                    if (entry.getKey() != null && "access-control-expose-headers".equalsIgnoreCase(entry.getKey())) {
                        if (upstreamExpose == null) upstreamExpose = new java.util.ArrayList<>();
                        if (entry.getValue() != null) upstreamExpose.addAll(entry.getValue());
                    }
                }
            }
            text.append("Access-Control-Expose-Headers: ").append(mergeExposeHeaders(upstreamExpose)).append("\r\n");
        }
        if (length >= 0) text.append("Content-Length: ").append(bodyPresent ? length : 0).append("\r\n");
        if (headers != null) {
            for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                String name = entry.getKey();
                if (name == null || DROP_RESPONSE.contains(name.toLowerCase(Locale.ROOT))) continue;
                if (!name.matches("[A-Za-z0-9-]+")) continue;
                for (String value : entry.getValue()) {
                    if (value == null || value.contains("\r") || value.contains("\n")) continue;
                    text.append(name).append(": ").append(value).append("\r\n");
                }
            }
        }
        text.append("\r\n");
        out.write(text.toString().getBytes(StandardCharsets.ISO_8859_1));
    }

    /**
     * Answers a CORS preflight. The headers the browser asks for are echoed back
     * (for example x-goog-api-key), so custom headers pass. Only plain header-name
     * characters are echoed, so a request cannot inject a header line.
     */
    private static void sendPreflight(OutputStream out, String requested, String requestOrigin) throws Exception {
        String allow = "Content-Type, Range, Accept, Origin, Referer";
        if (requested != null && requested.matches("[A-Za-z0-9,\\- ]{1,512}")) allow += ", " + requested;
        StringBuilder head = new StringBuilder("HTTP/1.1 200 OK\r\n");
        head.append("Connection: close\r\n");
        appendCorsOrigin(head, requestOrigin);
        head.append("Access-Control-Allow-Methods: GET, POST, OPTIONS, PUT, PATCH, DELETE\r\n");
        head.append("Access-Control-Allow-Headers: ").append(allow).append("\r\n");
        head.append("Content-Length: 0\r\n\r\n");
        out.write(head.toString().getBytes(StandardCharsets.ISO_8859_1));
    }

    private static void send(OutputStream out, int status, String type, byte[] body, String extra) throws Exception {
        send(out, status, type, body, extra, false);
    }

    private static void send(OutputStream out, int status, String type, byte[] body, String extra, boolean headOnly) throws Exception {
        String head = "HTTP/1.1 " + status + " " + reason(status) + "\r\n"
                + "Connection: close\r\n"
                + "Access-Control-Allow-Origin: *\r\n"
                + "Access-Control-Allow-Methods: GET, POST, OPTIONS, PUT, PATCH, DELETE\r\n"
                + "Access-Control-Allow-Headers: Content-Type, Range, Accept, Origin, Referer\r\n"
                + "Cache-Control: no-cache\r\n"
                + "Content-Type: " + type + "\r\n"
                + (extra == null ? "" : extra)
                + "Content-Length: " + body.length + "\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        if (!headOnly && body.length > 0) out.write(body);
        out.flush();
    }

    private static void sendText(OutputStream out, int status, String value) throws Exception {
        send(out, status, "text/plain; charset=utf-8", value.getBytes(StandardCharsets.UTF_8), null);
    }

    static boolean acceptsGzip(String acceptEncoding) {
        if (acceptEncoding == null || acceptEncoding.isEmpty()) return false;
        String lower = acceptEncoding.toLowerCase(Locale.ROOT);
        if (lower.matches(".*(?:^|,|\\s)gzip\\s*;\\s*q\\s*=\\s*0(?:\\.0+)?(?:\\s|,|$).*")) return false;
        return lower.matches(".*(?:^|,|\\s)gzip(?:;|\\s|,|$).*");
    }

    private byte[] gzipCached(String cacheKey, byte[] raw) throws IOException {
        synchronized (gzipCache) {
            byte[] hit = gzipCache.get(cacheKey);
            if (hit != null) return hit;
        }
        ByteArrayOutputStream compressed = new ByteArrayOutputStream(Math.max(256, raw.length / 3));
        try (GZIPOutputStream gzip = new GZIPOutputStream(compressed)) {
            gzip.write(raw);
        }
        byte[] gzBytes = compressed.toByteArray();
        synchronized (gzipCache) {
            gzipCache.put(cacheKey, gzBytes);
        }
        return gzBytes;
    }

    private void sendScript(OutputStream output, Request req, byte[] bytes, String etag) throws Exception {
        boolean headOnly = "HEAD".equals(req.method);
        boolean useGzip = acceptsGzip(req.headers.get("accept-encoding"));
        String responseEtag = useGzip && etag.endsWith("\"")
                ? etag.substring(0, etag.length() - 1) + "-gzip\""
                : etag;
        String baseExtra = "ETag: " + responseEtag + "\r\nVary: Accept-Encoding\r\n";
        if (responseEtag.equals(req.headers.get("if-none-match"))) {
            send(output, 304, "application/javascript", new byte[0], baseExtra, true);
            return;
        }
        if (useGzip) {
            byte[] gz = gzipCached(responseEtag, bytes);
            send(output, 200, "application/javascript; charset=utf-8", gz,
                    baseExtra + "Content-Encoding: gzip\r\n", headOnly);
            return;
        }
        send(output, 200, "application/javascript; charset=utf-8", bytes, baseExtra, headOnly);
    }

    private static String param(String rawQuery, String key) {
        if (rawQuery == null) return null;
        for (String part : rawQuery.split("&")) {
            int at = part.indexOf('=');
            if (at > 0 && part.substring(0, at).equals(key)) {
                try { return URLDecoder.decode(part.substring(at + 1), "UTF-8"); }
                catch (Exception ignored) { return null; }
            }
        }
        return null;
    }

    private void serve(Socket socket) {
        try (Socket client = socket;
             InputStream input = new BufferedInputStream(client.getInputStream());
             OutputStream output = new BufferedOutputStream(client.getOutputStream())) {
            Request req = readRequest(input);
            if (req == null) return;
            req.target = encodeTarget(req.target);
            if ("OPTIONS".equals(req.method)) {
                sendPreflight(output, req.headers.get("access-control-request-headers"), req.headers.get("origin"));
                return;
            }
            URI target = URI.create(req.target);
            String path = target.getRawPath();
            if (("/axotube/diagnostics".equals(path) || "/axotube/diagnostics.json".equals(path)) && "GET".equals(req.method)) {
                String diag = "{\"service\":{\"version\":\"" + bundles.activeVersion() + "\"},\"bundle\":" + bundles.status().toString() + ",\"launch\":{},\"apis\":{},\"events\":[]}";
                send(output, 200, "application/json; charset=utf-8", diag.getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            if ("/axotube/health".equals(path) && "GET".equals(req.method)) {
                send(output, 200, "text/plain", new byte[0], null);
                return;
            }
            if (("/axotube/config".equals(path) || "/axotube/config/".equals(path)
                    || "/config".equals(path) || "/config/".equals(path)) && "GET".equals(req.method)) {
                String hostHeader = req.headers.get("host");
                String host = "127.0.0.1";
                if (hostHeader != null && !hostHeader.trim().isEmpty()) {
                    String trimmed = hostHeader.trim();
                    if (trimmed.matches("^[a-zA-Z0-9.\\-:\\[\\]]+$")) {
                        if (trimmed.startsWith("[")) {
                            int end = trimmed.indexOf(']');
                            if (end > 1) host = trimmed.substring(0, end + 1);
                        } else {
                            int colon = trimmed.indexOf(':');
                            host = colon >= 0 ? trimmed.substring(0, colon) : trimmed;
                        }
                    }
                    if (host.isEmpty()) host = "127.0.0.1";
                }
                Map<String, List<String>> redirectHeaders = new HashMap<>();
                redirectHeaders.put("Location", java.util.Collections.singletonList("http://" + host + ":" + ControlServer.DEFAULT_PORT + "/"));
                startResponse(output, 302, redirectHeaders, false, false, 0, null);
                output.flush();
                return;
            }
            if (("/axotube/update".equals(path) || "/axotube/update/status".equals(path) || "/axotube/bundle/status".equals(path)) && "GET".equals(req.method)) {
                send(output, 200, "application/json; charset=utf-8",
                        bundles.status().toString().getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            if ("/axotube/update/apply".equals(path) && "POST".equals(req.method)) {
                bundles.apply();
                send(output, 200, "application/json; charset=utf-8",
                        bundles.status().toString().getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            if ("/axotube/update/check".equals(path) && "POST".equals(req.method)) {
                bundles.check(false);
                send(output, 200, "application/json; charset=utf-8",
                        bundles.status().toString().getBytes(StandardCharsets.UTF_8), null);
                return;
            }
            if (("/axotube/early.js".equals(path) || "/axotube/userScript.js".equals(path) || "/axotube/userScript.legacy.js".equals(path) || "/axotube/userScript.modern.js".equals(path))
                    && ("GET".equals(req.method) || "HEAD".equals(req.method))) {
                String name = path.substring("/axotube/".length());
                String requested = param(target.getRawQuery(), "v");
                byte[] bytes = bundles.script(name, requested);
                String etag = "\"" + (requested == null ? bundles.activeVersion() : requested)
                        + "-" + name + "-" + bytes.length + "\"";
                sendScript(output, req, bytes, etag);
                return;
            }
            if (path.startsWith(CHUNKS_PREFIX) || "/axotube/chunks".equals(path)) {
                if (!"GET".equals(req.method) && !"HEAD".equals(req.method)) {
                    sendText(output, 405, "Method Not Allowed");
                    return;
                }
                String rawTargetPath = req.target;
                int qIdx = rawTargetPath.indexOf('?');
                if (qIdx >= 0) rawTargetPath = rawTargetPath.substring(0, qIdx);
                String rawName = rawTargetPath.startsWith(CHUNKS_PREFIX)
                        ? rawTargetPath.substring(CHUNKS_PREFIX.length()) : "";
                String parsedName = path.startsWith(CHUNKS_PREFIX)
                        ? path.substring(CHUNKS_PREFIX.length()) : "";
                boolean chunkHead = "HEAD".equals(req.method);
                if (!CHUNK_NAME_PATTERN.matcher(rawName).matches()
                        || !CHUNK_NAME_PATTERN.matcher(parsedName).matches()
                        || !rawName.equals(parsedName)) {
                    send(output, 400, "text/plain; charset=utf-8",
                            "Invalid chunk name".getBytes(StandardCharsets.UTF_8), null, chunkHead);
                    return;
                }
                String requested = param(target.getRawQuery(), "v");
                byte[] bytes = bundles.chunk(rawName, requested);
                if (bytes == null) {
                    send(output, 404, "text/plain; charset=utf-8",
                            "Chunk not found".getBytes(StandardCharsets.UTF_8), null, chunkHead);
                    return;
                }
                String etag = "\"" + (requested == null ? bundles.activeVersion() : requested)
                        + "-chunks-" + rawName + "-" + bytes.length + "\"";
                sendScript(output, req, bytes, etag);
                return;
            }
            if (path.startsWith("/axotube/")) {
                sendText(output, 404, "Unknown local endpoint");
                return;
            }
            if ("/".equals(path)) {
                send(output, 302, "text/plain", new byte[0], "Location: /tv\r\n");
                return;
            }
            // Android's HttpURLConnection rejects PATCH. Return a clear 405
            // instead of quietly changing the upstream request's semantics.
            if (!"GET".equals(req.method) && !"POST".equals(req.method)
                    && !"HEAD".equals(req.method) && !"PUT".equals(req.method)
                    && !"DELETE".equals(req.method)) {
                sendText(output, 405, "Unsupported method");
                return;
            }
            boolean cors = path.startsWith("/cors-bypass/");
            URL upstream;
            if (cors) {
                String encoded = req.target.substring("/cors-bypass/".length());
                // Signed googlevideo queries can contain literal '+'. A form
                // URLDecoder would silently convert it to a space, breaking
                // signatures and returning 403 for otherwise playable video.
                if (!encoded.startsWith("https://") && !encoded.startsWith("http://")) {
                    encoded = URLDecoder.decode(encoded.replace("+", "%2B"), "UTF-8");
                }
                if (!encoded.contains("://")) encoded = "https://" + encoded;
                URI destination = new URI(encoded);
                if (!allowedCors(destination)) {
                    sendText(output, 403, "Blocked CORS proxy target");
                    return;
                }
                upstream = destination.toURL();
            } else {
                upstream = new URL("https://www.youtube.com" + req.target);
            }
            if (!cors && isHtmlShellPath(path)) {
                // First install is automatic like WGT, bounded to four seconds.
                bundles.waitForFirstCheck();
            }
            proxy(req, upstream, output, cors, path);
        } catch (Exception e) {
            Log.e(TAG, "Proxy request error", e);
            try {
                if (!socket.isClosed()) sendText(socket.getOutputStream(), 502, "AxoTube proxy error");
            } catch (Exception ignored) { }
        }
    }

    /**
     * Percent-encodes what a browser can send raw but java.net.URI rejects: | ^ [ ] { }
     * " &lt; &gt; backslash, backtick, spaces and control characters. Without this,
     * URI.create() throws before routing and the request fails with a 502, so the
     * asset silently disappears. Existing %XX escapes are left alone.
     */
    static String encodeTarget(String raw) {
        StringBuilder out = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); ) {
            int cp = raw.codePointAt(i);
            int length = Character.charCount(cp);
            boolean bad = cp <= 0x20 || cp >= 0x7f || "|^[]{}\"<>\\`".indexOf(cp) >= 0;
            if (!bad) {
                out.append(raw, i, i + length);
            } else {
                byte[] bytes = raw.substring(i, i + length).getBytes(StandardCharsets.UTF_8);
                for (byte b : bytes) out.append('%').append(String.format(Locale.ROOT, "%02X", b & 0xff));
            }
            i += length;
        }
        return out.toString();
    }

    // Same rule as rewriteCorsRedirect in service/proxy/authHeaders.js: a redirect to an allowed
    // host is wrapped in cors-bypass; anything else is returned unchanged.
    private static String rewriteCorsRedirect(String location, URL from, String reqOrigin) {
        try {
            URI absolute = from.toURI().resolve(location);
            return allowedCors(absolute) ? reqOrigin + "/cors-bypass/" + absolute : location;
        } catch (Exception e) {
            return location;
        }
    }

    // Same rule as rewriteNonCorsRedirect in service/proxy/authHeaders.js:
    // resolve against upstream URL; rewrite www.youtube.com/youtube.com to reqOrigin,
    // wrap allowed CORS hosts in cors-bypass, and pass everything else through.
    private static String rewriteNonCorsRedirect(String location, URL from, String reqOrigin) {
        try {
            URI absolute = from.toURI().resolve(location);
            String host = absolute.getHost();
            if (host != null) {
                String lowerHost = host.toLowerCase(Locale.ROOT);
                if ("www.youtube.com".equals(lowerHost) || "youtube.com".equals(lowerHost)) {
                    String rawPath = absolute.getRawPath();
                    StringBuilder sb = new StringBuilder(reqOrigin);
                    sb.append(rawPath == null || rawPath.isEmpty() ? "/" : rawPath);
                    if (absolute.getRawQuery() != null) sb.append('?').append(absolute.getRawQuery());
                    if (absolute.getRawFragment() != null) sb.append('#').append(absolute.getRawFragment());
                    return sb.toString();
                }
            }
            if (allowedCors(absolute)) {
                return reqOrigin + "/cors-bypass/" + absolute;
            }
            return location;
        } catch (Exception e) {
            return location;
        }
    }

    private static boolean allowedCors(URI uri) {
        String host = uri.getHost();
        if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getRawUserInfo() != null
                || host == null || (uri.getPort() != -1 && uri.getPort() != 443)) return false;
        host = host.toLowerCase(Locale.ROOT);
        if (CORS_HOSTS.contains(host)) return true;
        return host.endsWith(".googlevideo.com") || host.equals("googlevideo.com");
    }

    private static void copyStreaming(InputStream input, OutputStream output) throws IOException {
        byte[] buf = new byte[32768];
        int n;
        while ((n = input.read(buf)) != -1) {
            output.write(buf, 0, n);
            output.flush();
        }
    }

    private static String replace(String original, String regex, String replacement) {
        return Pattern.compile(regex).matcher(original).replaceAll(replacement);
    }

    static String rewriteTrustedText(String text) {
        return rewriteTrustedText(text, DEFAULT_ORIGIN);
    }

    // Maintain the WGT's YouTube TV URL patches for video, images, and telemetry.
    static String rewriteTrustedText(String text, String originArg) {
        String origin = (originArg == null || originArg.isEmpty())
                ? DEFAULT_ORIGIN
                : originArg.replaceAll("/+$", "");
        String proxy = origin + "/cors-bypass/";
        String originScheme = origin.startsWith("https://") ? "https:" : "http:";
        String originAuthority = origin.replaceFirst("^https?://", "");
        // YouTube also embeds video URLs as JSON-escaped strings. Match both
        // escaped variants before plain URLs, preserving the original slashes.
        for (String slash : Arrays.asList("\\/", "\\\\/")) {
            String escaped = "https:" + slash + slash;
            String prefix = originScheme + slash + slash + originAuthority
                    + slash + "cors-bypass" + slash + escaped;
            String pattern = Pattern.quote(escaped) + "([a-zA-Z0-9.-]+)"
                    + Pattern.quote(".googlevideo.com");
            text = replace(text, pattern, Matcher.quoteReplacement(prefix) + "$1.googlevideo.com");
        }
        text = replace(text, "https://([a-zA-Z0-9.-]+)\\.googlevideo\\.com",
                Matcher.quoteReplacement(proxy + "https://") + "$1.googlevideo.com");
        // Bare redirector hostnames are occasionally used in player config.
        // Exclude an existing URL to avoid double-prefixed proxy addresses.
        text = replace(text, "(?<![/.A-Za-z0-9])redirector\\.googlevideo\\.com",
                Matcher.quoteReplacement(proxy + "https://redirector.googlevideo.com"));
        text = text.replace("\"//www.gstatic.com", "\"" + proxy + "https://www.gstatic.com");
        text = text.replace("(//www.gstatic.com", "(" + proxy + "https://www.gstatic.com");
        for (String host : Arrays.asList("www.gstatic.com", "yt3.ggpht.com",
                "clients1.google.com", "s.youtube.com", "suggestqueries-clients6.youtube.com",
                "jnn-pa.googleapis.com", "youtubetoken-pa.googleapis.com",
                "oauthdelegation-pa.googleapis.com", "youtubei-att.googleapis.com",
                "youtubei.googleapis.com", "yt3.googleusercontent.com")) {
            text = text.replace("https://" + host, proxy + "https://" + host);
        }
        String escapedSingle = originScheme + "\\/\\/" + originAuthority + "\\/cors-bypass\\/";
        for (String escapedHost : Arrays.asList("s.youtube.com", "suggestqueries-clients6.youtube.com",
                "youtubetoken-pa.googleapis.com", "oauthdelegation-pa.googleapis.com",
                "youtubei-att.googleapis.com", "youtubei.googleapis.com")) {
            text = text.replace("https:\\/\\/" + escapedHost,
                    escapedSingle + "https:\\/\\/" + escapedHost);
            text = text.replace("\"//" + escapedHost, "\"" + proxy + "https://" + escapedHost);
        }
        // TV lounge pairing (see proxy.js): route www.youtube.com/api/lounge through cors-bypass.
        text = replace(text, "(?<![/:.A-Za-z0-9])(?:https?:)?//www\\.youtube\\.com/api/lounge",
                Matcher.quoteReplacement(proxy + "https://www.youtube.com/api/lounge"));
        text = text.replace("http://www.gstatic.com", proxy + "https://www.gstatic.com")
                .replace("http://clients1.google.com", proxy + "https://clients1.google.com")
                .replace("http://suggestqueries-clients6.youtube.com", proxy + "https://suggestqueries-clients6.youtube.com")
                .replace("\"//clients1.google.com", "\"" + proxy + "https://clients1.google.com")
                .replace("\"//yt3.googleusercontent.com", "\"" + proxy + "https://yt3.googleusercontent.com");
        String originHost = "";
        Matcher hostMatcher = Pattern.compile("^https?://([^/?#:]+)", Pattern.CASE_INSENSITIVE).matcher(origin);
        if (hostMatcher.find()) {
            originHost = hostMatcher.group(1).replace("\"", "");
        }
        String extraHosts = "\"localhost\"";
        if (!originHost.isEmpty() && !"localhost".equals(originHost)) {
            extraHosts += ", \"" + originHost + "\"";
        }
        text = text.replace("Set([\"www.youtube.com\",\"accounts.google.com\"]);",
                "Set([\"www.youtube.com\", \"accounts.google.com\", " + extraHosts + "]);");
        text = text.replace(":document.location.toString()",
                ":document.location.toString().replace(\"" + origin + "\", \"https://www.youtube.com\")");
        // Same rule as proxy.js: never rewrite a value that spans an argument list.
        text = replace(text, "euri:(?:[^,(){}]+|[\\w$.]+\\(\\)),",
                Matcher.quoteReplacement("euri:document.location.toString().replace(\"" + origin
                        + "\", \"https://www.youtube.com\"),"));
        text = text.replace("this.scheme=\"https\"", "this.scheme=\"http\"")
                .replace("=window.location.href;", "=window.location.href.replace(\"" + origin
                        + "\", \"https://www.youtube.com\");")
                .replace("=document.location.href", "=document.location.href.replace(\"" + origin
                        + "\", \"https://www.youtube.com\")");
        // Collapse any doubled proxy prefix from repeated passes (matching service/proxy.js).
        String doubled = proxy + proxy;
        while (text.contains(doubled)) {
            text = text.replace(doubled, proxy);
        }
        String escapedDoubled = escapedSingle + escapedSingle;
        while (text.contains(escapedDoubled)) {
            text = text.replace(escapedDoubled, escapedSingle);
        }
        return text;
    }

    static boolean isAccountStatsPath(String upstreamPath) {
        if (upstreamPath == null) return false;
        return upstreamPath.startsWith("/api/stats/")
                || "/ptracking".equals(upstreamPath)
                || upstreamPath.startsWith("/ptracking/")
                || upstreamPath.startsWith("/ptracking?");
    }

    private void proxy(Request req, URL upstream, OutputStream output, boolean cors, String path) throws Exception {
        String reqOrigin = resolveRequestOrigin(req.headers);
        String upstreamHost = upstream.getHost().toLowerCase(Locale.ROOT);
        String upstreamPath = upstream.getPath() == null ? "" : upstream.getPath();
        boolean isLongLivedStream = upstreamPath.contains("/api/lounge/bc/bind")
                || upstreamPath.contains("/videoplayback");
        HttpURLConnection conn = (HttpURLConnection) upstream.openConnection();
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(isLongLivedStream ? 120000 : 20000);
        conn.setInstanceFollowRedirects(false);
        conn.setRequestMethod(req.method);
        conn.setRequestProperty("Accept-Encoding", "gzip, deflate");
        conn.setRequestProperty("Host", upstream.getHost());
        conn.setRequestProperty("Origin", "https://www.youtube.com");
        boolean cookieHost = COOKIE_CORS_HOSTS.contains(upstreamHost);
        boolean accountHost = ACCOUNT_CORS_HOSTS.contains(upstreamHost);
        boolean bearerAuthHost = BEARER_AUTH_CORS_HOSTS.contains(upstreamHost);
        String pageAuthorization = req.headers.get("authorization");
        String pageAuthUser = req.headers.get("x-goog-authuser");
        if (accountHost && upstreamPath.startsWith("/youtubei/")) {
            if (pageAuthorization != null && !pageAuthorization.isEmpty()) {
                lastYoutubeAuthorization = pageAuthorization;
            }
            if (pageAuthUser != null && !pageAuthUser.isEmpty()) {
                lastYoutubeAuthUser = pageAuthUser;
            }
        }
        for (Map.Entry<String, String> entry : req.headers.entrySet()) {
            String key = entry.getKey();
            if (DROP_REQUEST.contains(key)) continue;
            if (cors) {
                if ("cookie".equals(key) && !cookieHost) continue;
                if ("authorization".equals(key) && !bearerAuthHost) continue;
                if ("proxy-authorization".equals(key) || "x-axotube-token".equals(key)) continue;
            }
            String value = entry.getValue();
            if ("cookie".equals(key)) {
                value = value.replace("__LocalSecure-", "__Secure-").replace("__LocalHost-", "__Host-");
            } else if ("referer".equals(key)) {
                value = "https://www.youtube.com/tv";
            } else if ("x-origin".equals(key)) {
                value = "https://www.youtube.com";
            } else if ("origin".equals(key)) {
                continue;
            }
            conn.setRequestProperty(key, value);
        }
        if (accountHost && isAccountStatsPath(upstreamPath)) {
            if (lastYoutubeAuthorization != null && ((cors && !bearerAuthHost) || pageAuthorization == null)) {
                conn.setRequestProperty("authorization", lastYoutubeAuthorization);
            }
            if (lastYoutubeAuthUser != null && (pageAuthUser == null || pageAuthUser.isEmpty())) {
                conn.setRequestProperty("x-goog-authuser", lastYoutubeAuthUser);
            }
        }
        if (req.body.length > 0 && !"GET".equals(req.method) && !"HEAD".equals(req.method)) {
            conn.setDoOutput(true);
            conn.setFixedLengthStreamingMode(req.body.length);
            try (OutputStream request = conn.getOutputStream()) { request.write(req.body); }
        }
        try {
            int code = conn.getResponseCode();
            String contentType = conn.getContentType() == null ? "" : conn.getContentType().toLowerCase(Locale.ROOT);
            boolean isSwReq = !cors && isServiceWorkerPath(path);
            if (isSwReq && (code != 200 || !contentType.contains("javascript"))) {
                send(output, 200, "application/javascript; charset=utf-8",
                        NOOP_SW_JS.getBytes(StandardCharsets.UTF_8), null, "HEAD".equals(req.method));
                return;
            }
            boolean isRedirect = code >= 300 && code < 400;
            boolean isTimedText = upstreamPath.contains("/api/timedtext");
            boolean textLike = !isRedirect && !isTimedText && (contentType.contains("text/html")
                    || contentType.contains("application/json")
                    || contentType.contains("javascript") || contentType.contains("text/css"));
            Map<String, List<String>> headers = new HashMap<>(conn.getHeaderFields());
            Map<String, List<String>> rewritten = new HashMap<>();
            for (Map.Entry<String, List<String>> entry : headers.entrySet()) {
                if (entry.getKey() == null) continue;
                if ("set-cookie".equalsIgnoreCase(entry.getKey())) {
                    if (cors) continue;
                    java.util.ArrayList<String> cookies = new java.util.ArrayList<>();
                    for (String value : entry.getValue()) {
                        cookies.add(value.replaceAll("(?i)^__Secure-", "__LocalSecure-")
                                .replaceAll("(?i)^__Host-", "__LocalHost-")
                                .replaceAll("(?i);\\s*Domain=[^;]+", "")
                                .replaceAll("(?i)^\\s*Domain=[^;]+;\\s*", "")
                                .replaceAll("(?i);\\s*Secure", "")
                                .replaceAll("(?i);\\s*SameSite=None", "")
                                .replaceAll(";\\s*;", ";")
                                .replaceAll(";\\s*$", ""));
                    }
                    rewritten.put("Set-Cookie", cookies);
                } else if ("location".equalsIgnoreCase(entry.getKey())) {
                    // Keep redirects on the proxy. A cors-bypass redirect to a media host
                    // must be wrapped too, or the follow-up request fails CORS.
                    java.util.ArrayList<String> locations = new java.util.ArrayList<>();
                    for (String location : entry.getValue()) {
                        locations.add(cors ? rewriteCorsRedirect(location, upstream, reqOrigin)
                                : rewriteNonCorsRedirect(location, upstream, reqOrigin));
                    }
                    rewritten.put("Location", locations);
                } else {
                    rewritten.put(entry.getKey(), entry.getValue());
                }
            }
            if (isSwReq) {
                rewritten.put("Content-Type", Arrays.asList("application/javascript; charset=utf-8"));
            } else if (contentType.contains("text/") && !rewritten.containsKey("Content-Type")) {
                rewritten.put("Content-Type", Arrays.asList(contentType));
            }
            boolean hasBody = !"HEAD".equals(req.method) && code != 204 && code != 304;
            InputStream stream = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String encoding = conn.getHeaderField("Content-Encoding");
            long upstreamContentLength = -1;
            if (encoding == null) {
                String clHeader = conn.getHeaderField("Content-Length");
                if (clHeader != null) {
                    try {
                        long parsedCl = Long.parseLong(clHeader.trim());
                        if (parsedCl >= 0) upstreamContentLength = parsedCl;
                    } catch (NumberFormatException ignored) { }
                }
            }
            if (stream != null && hasBody && encoding != null) {
                // DROP_RESPONSE removes Content-Encoding, so decode compressed bodies
                // before forwarding or rewriting, matching the Node proxy.
                String enc = encoding.trim().toLowerCase(Locale.ROOT);
                if ("gzip".equals(enc) || "x-gzip".equals(enc)) stream = new GZIPInputStream(stream);
                else if ("deflate".equals(enc)) stream = new InflaterInputStream(stream);
                else if (!"identity".equals(enc)) throw new IOException("Unsupported Content-Encoding: " + enc);
            }
            if (LOG_REQUESTS) {
                Log.d(TAG, req.method + " " + path + " -> " + code + " " + contentType
                        + (encoding == null ? "" : " enc=" + encoding));
            }
            if (code >= 400) Log.w(TAG, "Upstream " + code + " for " + upstream);
            if (textLike && hasBody && stream != null) {
                // A bounded text response avoids buffering video/media segments.
                ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                byte[] chunk = new byte[16384];
                int n;
                while ((n = stream.read(chunk)) != -1) {
                    if (buffer.size() + n > BODY_LIMIT) throw new IOException("Upstream text response too large");
                    buffer.write(chunk, 0, n);
                }
                String text = new String(buffer.toByteArray(), StandardCharsets.UTF_8);
                if (!cors && code == 200 && contentType.contains("text/html") && isHtmlShellPath(path)) {
                    String version = bundles.activeVersion();
                    String nonce = extractScriptNonce(text);
                    String nonceAttr = nonce.isEmpty() ? "" : " nonce=\"" + nonce + "\"";
                    // Marker first: the page uses it to find the control server (8090),
                    // independent of the user agent. Same as proxy.js.
                    String early = "<script" + nonceAttr + ">if(typeof location!==\"undefined\"&&location.origin){window.__axotubeProxyOrigin=location.origin;}window.__axotubeServiceUrl=\"http://127.0.0.1:8090\";</script>"
                            + "<script" + nonceAttr + " src=\"" + reqOrigin + "/axotube/early.js?v=" + version + "\"></script>";
                    Matcher head = Pattern.compile("<head(\\s[^>]*)?>", Pattern.CASE_INSENSITIVE).matcher(text);
                    text = head.find() ? head.replaceFirst(Matcher.quoteReplacement(head.group() + early)) : early + text;
                    String bundleName = MainActivity.selectBundleForUserAgent(req.headers.get("user-agent"));
                    String bundleTag = "<script" + nonceAttr + " src=\"" + reqOrigin + "/axotube/" + bundleName + "?v=" + version + "\"></script>";
                    Matcher bodyClose = Pattern.compile("</body>", Pattern.CASE_INSENSITIVE).matcher(text);
                    if (bodyClose.find()) {
                        text = bodyClose.replaceFirst(Matcher.quoteReplacement(bundleTag + bodyClose.group()));
                    } else {
                        Matcher htmlClose = Pattern.compile("</html>", Pattern.CASE_INSENSITIVE).matcher(text);
                        if (htmlClose.find()) {
                            text = htmlClose.replaceFirst(Matcher.quoteReplacement(bundleTag + htmlClose.group()));
                        } else {
                            text += bundleTag;
                        }
                    }
                }
                byte[] encoded = rewriteTrustedText(text, reqOrigin).getBytes(StandardCharsets.UTF_8);
                startResponse(output, code, rewritten, true, true, encoded.length, req.headers.get("origin"));
                output.write(encoded);
            } else {
                long streamLength = (encoding == null && upstreamContentLength >= 0) ? upstreamContentLength : -1;
                startResponse(output, code, rewritten, true, hasBody, streamLength, req.headers.get("origin"));
                output.flush();
                if (hasBody && stream != null) copyStreaming(stream, output);
            }
            output.flush();
        } finally {
            conn.disconnect();
        }
    }
}
