package org.axotube.tv;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URLDecoder;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Android port of the 8090 control server in service/service.js: pairing,
 * settings sync, phone commands, now-playing, and the phone web page.
 *
 * Also serves DIAL casting endpoints (/dial/ssdp/device-desc.xml and
 * /dial/apps/YouTube) paired with DialServer's SSDP discovery responder.
 */
final class ControlServer {
    static final int DEFAULT_PORT = 8090;
    private static final int MAX_BODY = 64 * 1024;
    private static final int MAX_HEADERS = 32 * 1024;
    private static final int MAX_COMMAND_QUEUE = 50;
    private static final int PAIR_ATTEMPTS = 10;
    private static final long PAIR_WINDOW_MS = 60 * 1000L;
    private static final Charset UTF8 = Charset.forName("UTF-8");

    private final ConfigStore store;
    private final String webPage;
    private final ServerSocket listener;
    private final ExecutorService workers = Executors.newFixedThreadPool(4);
    private final Map<String, long[]> pairAttempts = new HashMap<String, long[]>();
    private final List<Map<String, Object>> commandQueue = new ArrayList<Map<String, Object>>();
    private long nextCommandId = 1;
    private volatile Runnable onConfigSaved;

    /** Called when a DIAL client POSTs launch data to /dial/apps/YouTube. */
    interface DialLaunchListener {
        void onDialLaunch(String launchData);
    }

    private volatile DialServer dialServer;
    private volatile DialLaunchListener onDialLaunch;
    private volatile boolean dialRunning = true;
    private volatile String lastDialLaunchData = "";
    private final Map<String, String> dialAdditionalData = new LinkedHashMap<String, String>();

    /** Called on a worker thread after a config save that changed something. */
    void setOnConfigSaved(Runnable callback) {
        this.onConfigSaved = callback;
    }

    void setDialServer(DialServer dialServer) {
        this.dialServer = dialServer;
    }

    void setOnDialLaunch(DialLaunchListener listener) {
        this.onDialLaunch = listener;
    }

    String lastDialLaunchData() {
        return lastDialLaunchData;
    }

    private Object nowPlaying = Json.NULL;
    private Object lastModsPing = Json.NULL;

    /** A parsed request. */
    private static final class Request {
        String method;
        String path;
        String remote;
        Map<String, String> headers = new HashMap<String, String>();
        String body = "";
    }

    /** A response to write. */
    private static final class Reply {
        final int status;
        final String body;
        final String contentType;
        final Map<String, String> extraHeaders;
        final boolean includeCors;
        Reply(int status, String body, boolean html) {
            this(status, body, html ? "text/html; charset=utf-8" : "application/json; charset=utf-8", null, true);
        }
        Reply(int status, String body, String contentType, Map<String, String> extraHeaders) {
            this(status, body, contentType, extraHeaders, true);
        }
        Reply(int status, String body, String contentType, Map<String, String> extraHeaders, boolean includeCors) {
            this.status = status;
            this.body = body;
            this.contentType = contentType;
            this.extraHeaders = extraHeaders;
            this.includeCors = includeCors;
        }
    }

    /**
     * @param bindAddress "0.0.0.0" so phones on the LAN can reach the pairing page,
     *                    or "127.0.0.1" for tests.
     * @param port        8090 in the app; 0 lets tests pick a free port.
     */
    ControlServer(String bindAddress, int port, ConfigStore store, String webPage) throws IOException {
        this.store = store;
        this.webPage = webPage;
        this.listener = new ServerSocket(port, 32, InetAddress.getByName(bindAddress));
    }

    int port() {
        return listener.getLocalPort();
    }

    void start() {
        Thread acceptor = new Thread(new Runnable() {
            @Override public void run() {
                while (!listener.isClosed()) {
                    try {
                        final Socket client = listener.accept();
                        client.setSoTimeout(15000);
                        workers.execute(new Runnable() {
                            @Override public void run() {
                                serve(client);
                            }
                        });
                    } catch (IOException e) {
                        if (!listener.isClosed()) System.err.println("AxoTube control accept: " + e);
                    }
                }
            }
        }, "axotube-control-accept");
        acceptor.setDaemon(true);
        acceptor.start();
    }

    void stop() {
        try {
            listener.close();
        } catch (IOException ignored) {
        }
        workers.shutdownNow();
    }

    /** Loopback check, the same rule as isLoopback() in service/service.js. */
    static boolean isLoopbackAddress(String address) {
        String a = address == null ? "" : address.toLowerCase(Locale.ROOT);
        return a.equals("127.0.0.1") || a.equals("::1") || a.equals("::ffff:127.0.0.1")
                || a.equals("/127.0.0.1") || a.equals("0:0:0:0:0:0:0:1");
    }

    private void serve(Socket socket) {
        try {
            Request request = read(socket);
            Reply reply;
            if (request == null) {
                reply = json(400, "{\"ok\":false,\"error\":\"Bad request\"}");
            } else {
                request.remote = socket.getInetAddress() == null ? "" : socket.getInetAddress().getHostAddress();
                reply = route(request);
            }
            write(socket.getOutputStream(), reply);
        } catch (Exception e) {
            try {
                write(socket.getOutputStream(), json(400, "{\"ok\":false,\"error\":\"Bad request\"}"));
            } catch (IOException ignored) {
            }
        } finally {
            try {
                socket.close();
            } catch (IOException ignored) {
            }
        }
    }

    private Reply route(Request req) throws IOException {
        if ("OPTIONS".equals(req.method)) return new Reply(204, "", false);
        String path = req.path;
        boolean loopback = isLoopbackAddress(req.remote);

        if ("/".equals(path) && "GET".equals(req.method)) {
            return new Reply(200, webPage, true);
        }
        if ("/api/pairing-code".equals(path) && "GET".equals(req.method)) {
            if (!loopback) return json(403, "{\"ok\":false,\"error\":\"Loopback only\"}");
            return json(200, Json.write(obj("ok", Boolean.TRUE, "code", store.pairingCode(),
                    "urls", new ArrayList<Object>())));
        }
        if ("/api/pair".equals(path) && "POST".equals(req.method)) {
            if (!allowPairAttempt(req.remote)) {
                return json(429, "{\"ok\":false,\"error\":\"Too many pairing attempts\"}");
            }
            Object body = parseBody(req);
            String code = bodyString(body, "code");
            if (code == null || code.trim().isEmpty() || !code.trim().equals(store.pairingCode())) {
                return json(403, "{\"ok\":false,\"error\":\"Invalid pairing code\"}");
            }
            pairAttempts.remove(req.remote);
            return json(200, Json.write(obj("ok", Boolean.TRUE, "token", store.authToken())));
        }

        if (path.startsWith("/dial/") || path.startsWith("/apps/")) {
            return routeDial(req);
        }

        if ((path.startsWith("/api/") || "/axotube/config".equals(path)) && !loopback && !tokenMatches(req)) {
            return json(401, "{\"ok\":false,\"error\":\"Pairing required\"}");
        }

        if (("/api/config".equals(path) || "/axotube/config".equals(path)) && "GET".equals(req.method)) {
            return json(200, Json.write(obj("revision", Long.valueOf(store.revision()),
                    "config", store.config())));
        }
        if (("/api/config".equals(path) || "/axotube/config".equals(path)) && "POST".equals(req.method)) {
            return saveConfig(parseBody(req), false);
        }
        if ("/api/config/push".equals(path) && "POST".equals(req.method)) {
            return saveConfig(parseBody(req), true);
        }
        if ("/api/command".equals(path) && "POST".equals(req.method)) {
            return enqueue(parseBody(req));
        }
        if ("/api/command".equals(path) && "GET".equals(req.method)) {
            synchronized (commandQueue) {
                if (commandQueue.isEmpty()) return json(200, "{\"id\":null,\"command\":null}");
                return json(200, Json.write(commandQueue.get(0)));
            }
        }
        if ("/api/command/ack".equals(path) && "POST".equals(req.method)) {
            return ack(parseBody(req));
        }
        if ("/api/nowplaying".equals(path) && "POST".equals(req.method)) {
            Object body = parseBody(req);
            synchronized (this) {
                nowPlaying = body instanceof Map ? body : Json.NULL;
            }
            return json(200, "{\"ok\":true}");
        }
        if (("/api/nowplaying".equals(path) || "/api/now-playing".equals(path)) && "GET".equals(req.method)) {
            synchronized (this) {
                return json(200, Json.write(obj("nowPlaying", nowPlaying)));
            }
        }
        if ("/api/cast/restart".equals(path) && "POST".equals(req.method)) {
            if (!loopback) return json(403, "{\"ok\":false,\"error\":\"Loopback only\"}");
            DialServer dial = this.dialServer;
            if (dial == null) {
                return json(200, "{\"ok\":true,\"restarted\":false,\"reason\":\"unsupported\"}");
            }
            try {
                dial.restart();
                return json(200, "{\"ok\":true,\"restarted\":true}");
            } catch (Exception e) {
                return json(500, Json.write(obj("ok", Boolean.FALSE, "restarted", Boolean.FALSE,
                        "error", String.valueOf(e.getMessage()))));
            }
        }
        if ("/api/dns-status".equals(path) && "GET".equals(req.method)) {
            return json(200, "{\"ok\":true,\"degraded\":false,\"fallbackActive\":false,\"reason\":null,\"failureCount\":0}");
        }
        if ("/api/mods-ping".equals(path) && "POST".equals(req.method)) {
            Object body = parseBody(req);
            synchronized (this) {
                lastModsPing = body instanceof Map ? body : Json.NULL;
            }
            return json(200, "{\"ok\":true,\"received\":true}");
        }
        if ("/api/mods-ping".equals(path) && "GET".equals(req.method)) {
            synchronized (this) {
                return json(200, Json.write(obj("ok", Boolean.TRUE, "received", Boolean.valueOf(lastModsPing != Json.NULL),
                        "lastPing", lastModsPing)));
            }
        }
        return json(404, "{\"ok\":false,\"error\":\"Not found\"}");
    }


    private static String extractHostName(String hostHeader) {
        if (hostHeader == null) return "";
        String s = hostHeader.trim();
        if (s.isEmpty() || s.contains("\r") || s.contains("\n") || s.contains(" ")) return "";
        if (s.startsWith("[")) {
            int end = s.indexOf(']');
            return end > 1 ? s.substring(1, end).toLowerCase(Locale.ROOT) : "";
        }
        int colon = s.indexOf(':');
        return (colon >= 0 ? s.substring(0, colon) : s).toLowerCase(Locale.ROOT);
    }

    static boolean isPrivateLanOrLoopback(String rawAddr) {
        if (rawAddr == null) return false;
        String a = rawAddr.trim().toLowerCase(Locale.ROOT);
        if (a.startsWith("/")) a = a.substring(1);
        if (a.startsWith("::ffff:")) a = a.substring(7);
        int zone = a.indexOf('%');
        if (zone >= 0) a = a.substring(0, zone);
        if (isLoopbackAddress(a) || "localhost".equals(a)) return true;
        if (a.startsWith("fc") || a.startsWith("fd") || a.startsWith("fe80:")) return true;
        String[] parts = a.split("\\.");
        if (parts.length != 4) return false;
        try {
            int p0 = Integer.parseInt(parts[0]);
            int p1 = Integer.parseInt(parts[1]);
            int p2 = Integer.parseInt(parts[2]);
            int p3 = Integer.parseInt(parts[3]);
            if (p0 < 0 || p0 > 255 || p1 < 0 || p1 > 255 || p2 < 0 || p2 > 255 || p3 < 0 || p3 > 255) return false;
            if (p0 == 127 || p0 == 10) return true;
            if (p0 == 192 && p1 == 168) return true;
            if (p0 == 172 && p1 >= 16 && p1 <= 31) return true;
            if (p0 == 169 && p1 == 254) return true;
        } catch (NumberFormatException ignored) {
            return false;
        }
        return false;
    }

    private static boolean isValidDialHostHeader(String hostHeader) {
        if (hostHeader == null || hostHeader.trim().isEmpty()) return true;
        String host = extractHostName(hostHeader);
        return !host.isEmpty() && isPrivateLanOrLoopback(host);
    }

    private static boolean isValidDialOriginHeader(String originHeader) {
        if (originHeader == null || originHeader.trim().isEmpty()) return true;
        String o = originHeader.trim().toLowerCase(Locale.ROOT);
        int scheme = o.indexOf("://");
        if (scheme < 0) return false;
        String rest = o.substring(scheme + 3);
        int slash = rest.indexOf('/');
        String hostPort = slash >= 0 ? rest.substring(0, slash) : rest;
        String host = extractHostName(hostPort);
        return !host.isEmpty() && isPrivateLanOrLoopback(host);
    }

    private String dialHostPort(Request req) {
        String hostHeader = req.headers.get("host");
        if (hostHeader != null && !hostHeader.trim().isEmpty() && isValidDialHostHeader(hostHeader)) {
            return hostHeader.trim();
        }
        return DialServer.findLanIp() + ":" + port();
    }

    private Reply routeDial(Request req) {
        if (!isPrivateLanOrLoopback(req.remote)
                || !isValidDialHostHeader(req.headers.get("host"))
                || !isValidDialOriginHeader(req.headers.get("origin"))) {
            return new Reply(403, "{\"ok\":false,\"error\":\"DIAL access denied\"}",
                    "application/json; charset=utf-8", null, false);
        }
        String path = req.path.startsWith("/apps/") ? ("/dial" + req.path) : req.path;
        String hostPort = dialHostPort(req);
        if ("/dial/ssdp/device-desc.xml".equals(path) && "GET".equals(req.method)) {
            DialServer dial = this.dialServer;
            String uuid = dial != null ? dial.deviceUuid() : "axotube-android-dial";
            String name = escapeXml(dial != null ? dial.friendlyName() : "AxoTube");
            String xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
                    + "<root xmlns=\"urn:schemas-upnp-org:device-1-0\">\n"
                    + "  <specVersion><major>1</major><minor>0</minor></specVersion>\n"
                    + "  <device>\n"
                    + "    <deviceType>urn:dial-multiscreen-org:device:dial:1</deviceType>\n"
                    + "    <friendlyName>" + name + "</friendlyName>\n"
                    + "    <manufacturer>AxoTube</manufacturer>\n"
                    + "    <modelName>AxoTube</modelName>\n"
                    + "    <UDN>uuid:" + escapeXml(uuid) + "</UDN>\n"
                    + "  </device>\n"
                    + "</root>\n";
            Map<String, String> extra = new LinkedHashMap<String, String>();
            extra.put("Application-URL", "http://" + hostPort + "/dial/apps/");
            return new Reply(200, xml, "application/xml; charset=utf-8", extra, false);
        }
        if (("/dial/apps/YouTube/dial_data".equals(path) || "/dial/apps/YouTube/dial_data/".equals(path))
                && "POST".equals(req.method)) {
            Map<String, String> data = parseFormEncoded(req.body == null ? "" : req.body);
            synchronized (dialAdditionalData) {
                for (Map.Entry<String, String> entry : data.entrySet()) {
                    String k = entry.getKey() == null ? "" : entry.getKey().trim();
                    if (!k.matches("[A-Za-z_][A-Za-z0-9_.-]{0,63}")) continue;
                    String v = entry.getValue() == null ? "" : entry.getValue();
                    if (v.length() > 1024) v = v.substring(0, 1024);
                    if (dialAdditionalData.size() < 32 || dialAdditionalData.containsKey(k)) {
                        dialAdditionalData.put(k, v);
                    }
                }
            }
            return new Reply(200, "", "text/plain; charset=utf-8", null, false);
        }
        if (("/dial/apps/YouTube".equals(path) || "/dial/apps/YouTube/".equals(path))
                && "GET".equals(req.method)) {
            String state = dialRunning ? "running" : "stopped";
            String link = dialRunning ? "  <link rel=\"run\" href=\"run\"/>\n" : "";
            StringBuilder addXml = new StringBuilder();
            synchronized (dialAdditionalData) {
                if (!dialAdditionalData.isEmpty()) {
                    addXml.append("  <additionalData>\n");
                    for (Map.Entry<String, String> entry : dialAdditionalData.entrySet()) {
                        addXml.append("    <").append(entry.getKey()).append(">")
                                .append(escapeXml(entry.getValue()))
                                .append("</").append(entry.getKey()).append(">\n");
                    }
                    addXml.append("  </additionalData>\n");
                }
            }
            String xml = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n"
                    + "<service xmlns=\"urn:dial-multiscreen-org:schemas:dial\" dialVer=\"2.1\">\n"
                    + "  <name>YouTube</name>\n"
                    + "  <options allowStop=\"true\"/>\n"
                    + "  <state>" + state + "</state>\n"
                    + link
                    + addXml.toString()
                    + "</service>\n";
            return new Reply(200, xml, "application/xml; charset=utf-8", null, false);
        }
        if (("/dial/apps/YouTube".equals(path) || "/dial/apps/YouTube/".equals(path))
                && "POST".equals(req.method)) {
            dialRunning = true;
            String launchData = req.body == null ? "" : req.body;
            lastDialLaunchData = launchData;
            Map<String, String> params = parseFormEncoded(launchData);
            String videoId = params.get("v");
            String listId = params.get("list");
            String pairingCode = params.get("pairingCode");
            boolean hasVideo = videoId != null && !videoId.trim().isEmpty();
            boolean hasList = listId != null && !listId.trim().isEmpty();
            boolean hasPairing = pairingCode != null && !pairingCode.trim().isEmpty();
            if (hasVideo || hasList || hasPairing) {
                Map<String, Object> cmd = obj("action", "play");
                if (hasVideo) cmd.put("videoId", videoId.trim());
                if (hasList) cmd.put("playlistId", listId.trim());
                if (hasPairing) cmd.put("pairingCode", pairingCode.trim());
                String rawTime = params.containsKey("t") ? params.get("t") : params.get("start_time");
                if (rawTime != null && !rawTime.trim().isEmpty()) {
                    try {
                        double sec = Double.parseDouble(rawTime.trim());
                        if (sec >= 0 && !Double.isNaN(sec) && !Double.isInfinite(sec)) {
                            cmd.put("startTimeSeconds", Double.valueOf(Math.floor(sec)));
                        }
                    } catch (NumberFormatException ignored) {
                    }
                }
                String rawIdx = params.get("index");
                if (rawIdx != null && !rawIdx.trim().isEmpty()) {
                    try {
                        int idx = Integer.parseInt(rawIdx.trim());
                        if (idx >= 0) cmd.put("playlistIndex", Integer.valueOf(idx));
                    } catch (NumberFormatException ignored) {
                    }
                }
                synchronized (commandQueue) {
                    if (commandQueue.size() < MAX_COMMAND_QUEUE) {
                        commandQueue.add(obj("id", Long.valueOf(nextCommandId++), "command", cmd));
                    }
                }
            }
            DialLaunchListener listener = this.onDialLaunch;
            if (listener != null) {
                try {
                    listener.onDialLaunch(launchData);
                } catch (Exception ignored) {
                }
            }
            Map<String, String> extra = new LinkedHashMap<String, String>();
            extra.put("Location", "http://" + hostPort + "/dial/apps/YouTube/run");
            return new Reply(201, "", "text/plain; charset=utf-8", extra, false);
        }
        if (("/dial/apps/YouTube".equals(path) || "/dial/apps/YouTube/".equals(path)
                || "/dial/apps/YouTube/run".equals(path)) && "DELETE".equals(req.method)) {
            dialRunning = false;
            return new Reply(200, "", "text/plain; charset=utf-8", null, false);
        }
        return new Reply(404, "{\"ok\":false,\"error\":\"Not found\"}",
                "application/json; charset=utf-8", null, false);
    }

    static Map<String, String> parseFormEncoded(String raw) {
        Map<String, String> out = new LinkedHashMap<String, String>();
        if (raw == null || raw.isEmpty()) return out;
        String[] parts = raw.split("&");
        for (String part : parts) {
            if (part.isEmpty()) continue;
            int eq = part.indexOf('=');
            String rawKey = eq >= 0 ? part.substring(0, eq) : part;
            String rawVal = eq >= 0 ? part.substring(eq + 1) : "";
            try {
                out.put(URLDecoder.decode(rawKey, "UTF-8"), URLDecoder.decode(rawVal, "UTF-8"));
            } catch (Exception e) {
                out.put(rawKey, rawVal);
            }
        }
        return out;
    }

    private static String escapeXml(String s) {
        if (s == null) return "";
        return s.replace("&", "&amp;")
                .replace("<", "&lt;")
                .replace(">", "&gt;")
                .replace("\"", "&quot;")
                .replace("'", "&apos;");
    }

    private Reply saveConfig(Object body, boolean push) {
        Map<String, Object> clean;
        if (push) {
            Object rev = body instanceof Map ? ((Map<?, ?>) body).get("revision") : null;
            clean = store.sanitize(body instanceof Map ? ((Map<?, ?>) body).get("config") : null);
            if (clean == null) return json(400, "{\"ok\":false,\"error\":\"Invalid config push\"}");
            if (!(rev instanceof Number) || ((Number) rev).longValue() != store.revision()) {
                return json(409, Json.write(obj("ok", Boolean.FALSE, "applied", Boolean.FALSE,
                        "error", "Stale config revision", "revision", Long.valueOf(store.revision()))));
            }
        } else {
            boolean envelope = body instanceof Map && ((Map<?, ?>) body).containsKey("config");
            clean = store.sanitize(envelope ? ((Map<?, ?>) body).get("config") : body);
            if (clean == null) return json(400, "{\"ok\":false,\"error\":\"Invalid config payload\"}");
            if (envelope) {
                Object rev = ((Map<?, ?>) body).get("revision");
                if (!(rev instanceof Number) || !isNonNegativeInteger(((Number) rev).doubleValue())) {
                    return json(400, "{\"ok\":false,\"error\":\"Invalid config revision\"}");
                }
                if (((Number) rev).longValue() != store.revision()) {
                    return json(409, Json.write(obj("ok", Boolean.FALSE,
                            "error", "Settings changed on TV; reload before saving",
                            "revision", Long.valueOf(store.revision()))));
                }
            }
        }
        ConfigStore.Commit result = store.commit(clean);
        if (!result.ok) {
            return json(503, "{\"ok\":false,\"applied\":false,\"error\":\"Unable to save settings\"}");
        }
        // Runs before the response, so the phone's follow-up reload sees the new user agent.
        if (result.changed && onConfigSaved != null) onConfigSaved.run();
        return json(200, Json.write(obj("ok", Boolean.TRUE, "applied", Boolean.TRUE,
                "changed", Boolean.valueOf(result.changed),
                "revision", Long.valueOf(store.revision()))));
    }

    private Reply enqueue(Object body) {
        Map<String, Object> command = normalizeCommand(body);
        if (command == null) return json(400, "{\"ok\":false,\"error\":\"Unsupported command\"}");
        synchronized (commandQueue) {
            if (commandQueue.size() >= MAX_COMMAND_QUEUE) {
                return json(429, "{\"ok\":false,\"error\":\"Command queue full\"}");
            }
            Map<String, Object> queued = obj("id", Long.valueOf(nextCommandId++), "command", command);
            commandQueue.add(queued);
            return json(200, Json.write(obj("ok", Boolean.TRUE, "id", queued.get("id"),
                    "command", command)));
        }
    }

    private Reply ack(Object body) {
        Object raw = body instanceof Map ? ((Map<?, ?>) body).get("id") : null;
        if (!(raw instanceof Number)) return json(400, "{\"ok\":false,\"error\":\"Invalid command id\"}");
        long id = ((Number) raw).longValue();
        synchronized (commandQueue) {
            if (!commandQueue.isEmpty() && ((Number) commandQueue.get(0).get("id")).longValue() == id) {
                commandQueue.remove(0);
                return json(200, "{\"ok\":true}");
            }
        }
        return json(409, "{\"ok\":false,\"error\":\"Command is no longer pending\"}");
    }

    /**
     * Service-side message for the page's toast. It shares the phone command queue,
     * but normalizeCommand() never accepts "toast", so phones cannot send one.
     */
    void queueToast(String text) {
        String shown = text.length() > 200 ? text.substring(0, 200) : text;
        synchronized (commandQueue) {
            if (commandQueue.size() >= MAX_COMMAND_QUEUE) return;
            commandQueue.add(obj("id", Long.valueOf(nextCommandId++),
                    "command", obj("action", "toast", "text", shown)));
        }
    }

    /** Same accepted shapes as normalizeCommand() in service/service.js. */
    static Map<String, Object> normalizeCommand(Object body) {
        if (!(body instanceof Map)) return null;
        Map<?, ?> m = (Map<?, ?>) body;
        Object action = m.get("action");
        if ("play".equals(action) && nonBlank(m.get("videoId"))) {
            Map<String, Object> out = obj("action", "play", "videoId", ((String) m.get("videoId")).trim());
            if (nonBlank(m.get("playlistId"))) out.put("playlistId", m.get("playlistId"));
            return out;
        }
        if ("search".equals(action) && nonBlank(m.get("query"))) {
            return obj("action", "search", "query", ((String) m.get("query")).trim());
        }
        if ("browse".equals(action) && nonBlank(m.get("browseId"))) {
            return obj("action", "browse", "browseId", ((String) m.get("browseId")).trim());
        }
        if ("reload".equals(action)) return obj("action", "reload");
        return null;
    }

    private boolean tokenMatches(Request req) {
        String auth = req.headers.get("authorization");
        String supplied = null;
        if (auth != null && auth.startsWith("Bearer ")) supplied = auth.substring(7).trim();
        if (supplied == null) {
            supplied = req.headers.get("x-axotube-token");
            supplied = supplied == null ? "" : supplied.trim();
        }
        String expected = store.authToken();
        return supplied.length() == expected.length() && constantTimeEquals(supplied, expected);
    }

    private static boolean constantTimeEquals(String a, String b) {
        int diff = 0;
        for (int i = 0; i < a.length(); i++) diff |= a.charAt(i) ^ b.charAt(i);
        return diff == 0;
    }

    private synchronized boolean allowPairAttempt(String remote) {
        long now = System.currentTimeMillis();
        long[] state = pairAttempts.get(remote);
        if (state == null || now - state[0] > PAIR_WINDOW_MS) {
            state = new long[] { now, 0 };
        }
        state[1]++;
        pairAttempts.put(remote, state);
        return state[1] <= PAIR_ATTEMPTS;
    }

    private Object parseBody(Request req) {
        if (req.body.isEmpty()) return Json.NULL;
        try {
            return Json.parse(req.body);
        } catch (IOException e) {
            return Json.NULL;
        }
    }

    private static String bodyString(Object body, String key) {
        if (!(body instanceof Map)) return null;
        Object value = ((Map<?, ?>) body).get(key);
        return value instanceof String ? (String) value : null;
    }

    private static boolean nonBlank(Object value) {
        return value instanceof String && !((String) value).trim().isEmpty();
    }

    private static boolean isNonNegativeInteger(double d) {
        return d == Math.rint(d) && d >= 0;
    }

    static Map<String, Object> obj(Object... pairs) {
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        for (int i = 0; i + 1 < pairs.length; i += 2) out.put((String) pairs[i], pairs[i + 1]);
        return out;
    }

    private static Reply json(int status, String body) {
        return new Reply(status, body, false);
    }

    private static Request read(Socket socket) throws IOException {
        InputStream in = new BufferedInputStream(socket.getInputStream());
        String first = line(in, 8192);
        if (first == null) return null;
        String[] parts = first.split(" ");
        if (parts.length < 2) return null;
        Request req = new Request();
        req.method = parts[0].toUpperCase(Locale.ROOT);
        String target = parts[1];
        int q = target.indexOf('?');
        req.path = q >= 0 ? target.substring(0, q) : target;
        int total = first.length();
        while (true) {
            String header = line(in, 8192);
            if (header == null || header.isEmpty()) break;
            total += header.length();
            if (total > MAX_HEADERS) throw new IOException("Headers too large");
            int colon = header.indexOf(':');
            if (colon > 0) {
                req.headers.put(header.substring(0, colon).trim().toLowerCase(Locale.ROOT),
                        header.substring(colon + 1).trim());
            }
        }
        String lengthText = req.headers.get("content-length");
        int length = 0;
        if (lengthText != null) {
            try {
                length = Integer.parseInt(lengthText);
            } catch (NumberFormatException e) {
                throw new IOException("Bad Content-Length");
            }
        }
        if (length < 0 || length > MAX_BODY) throw new IOException("Body too large");
        if (length > 0) {
            byte[] body = new byte[length];
            int off = 0;
            while (off < length) {
                int n = in.read(body, off, length - off);
                if (n < 0) throw new IOException("Unexpected end of body");
                off += n;
            }
            req.body = new String(body, UTF8);
        }
        return req;
    }

    private static String line(InputStream in, int max) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') break;
            if (out.size() >= max) throw new IOException("Line too long");
            if (b != '\r') out.write(b);
        }
        if (b == -1 && out.size() == 0) return null;
        return new String(out.toByteArray(), "ISO-8859-1");
    }

    private static void write(OutputStream out, Reply reply) throws IOException {
        byte[] bytes = reply.body.getBytes(UTF8);
        String type = reply.contentType != null ? reply.contentType : "application/json; charset=utf-8";
        StringBuilder head = new StringBuilder();
        head.append("HTTP/1.1 ").append(reply.status).append(' ').append(reason(reply.status)).append("\r\n");
        head.append("Content-Type: ").append(type).append("\r\n");
        head.append("Content-Length: ").append(bytes.length).append("\r\n");
        if (reply.extraHeaders != null) {
            for (Map.Entry<String, String> e : reply.extraHeaders.entrySet()) {
                if (e.getKey() != null && e.getValue() != null) {
                    head.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
                }
            }
        }
        head.append("Cache-Control: no-store\r\n");
        if (reply.includeCors) {
            head.append("Access-Control-Allow-Origin: *\r\n");
            head.append("Access-Control-Allow-Methods: GET,HEAD,PUT,PATCH,POST,DELETE\r\n");
            head.append("Access-Control-Allow-Headers: Content-Type, Authorization, X-Axotube-Token\r\n");
        }
        head.append("Connection: close\r\n\r\n");
        out.write(head.toString().getBytes(UTF8));
        out.write(bytes);
        out.flush();
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 201: return "Created";
            case 204: return "No Content";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 409: return "Conflict";
            case 429: return "Too Many Requests";
            case 500: return "Internal Server Error";
            case 503: return "Service Unavailable";
            default: return "Error";
        }
    }
}
