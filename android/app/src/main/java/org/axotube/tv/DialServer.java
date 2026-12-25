package org.axotube.tv;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.MulticastSocket;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Lightweight SSDP discovery responder for Android TV DIAL casting.
 * Advertises the DIAL device description served by ControlServer on port 8090
 * at /dial/ssdp/device-desc.xml so phones on the LAN can discover AxoTube.
 */
final class DialServer {
    static final String SSDP_ADDRESS = "239.255.255.250";
    static final int SSDP_PORT = 1900;
    static final String ST_DIAL = "urn:dial-multiscreen-org:service:dial:1";
    static final String ST_ROOT = "upnp:rootdevice";
    static final String ST_ALL = "ssdp:all";
    static final String DESC_PATH = "/dial/ssdp/device-desc.xml";
    private static final String SERVER_HEADER = "Linux/Android UPnP/1.1 AxoTube/1.0";
    private static final long ALIVE_INTERVAL_SECONDS = 60L;

    private final int httpPort;
    private final String deviceUuid;
    private final String friendlyName;

    private volatile boolean running;
    private MulticastSocket socket;
    private InetAddress group;
    private final List<NetworkInterface> joinedInterfaces = new ArrayList<NetworkInterface>();
    private Thread receiverThread;
    private ScheduledExecutorService announcer;

    DialServer(int httpPort, String deviceUuid, String friendlyName) {
        this.httpPort = httpPort;
        this.deviceUuid = (deviceUuid == null || deviceUuid.trim().isEmpty())
                ? UUID.randomUUID().toString()
                : deviceUuid.trim();
        this.friendlyName = (friendlyName == null || friendlyName.trim().isEmpty())
                ? "AxoTube"
                : friendlyName.trim();
    }

    String deviceUuid() {
        return deviceUuid;
    }

    String friendlyName() {
        return friendlyName;
    }

    int httpPort() {
        return httpPort;
    }

    boolean isRunning() {
        return running;
    }

    String locationUrl(String hostOverride) {
        String host = (hostOverride != null && !hostOverride.trim().isEmpty())
                ? hostOverride.trim()
                : findLanIp();
        return "http://" + host + ":" + httpPort + DESC_PATH;
    }

    synchronized void start() throws IOException {
        if (running) return;
        group = InetAddress.getByName(SSDP_ADDRESS);
        MulticastSocket s = new MulticastSocket(null);
        try {
            s.setReuseAddress(true);
            s.bind(new InetSocketAddress(SSDP_PORT));
            s.setTimeToLive(4);
            joinedInterfaces.clear();
            List<NicAddress> nics = findLanInterfaces();
            InetSocketAddress groupAddr = new InetSocketAddress(group, SSDP_PORT);
            for (NicAddress nic : nics) {
                try {
                    s.joinGroup(groupAddr, nic.iface);
                    joinedInterfaces.add(nic.iface);
                } catch (IOException ignored) {
                }
            }
            if (joinedInterfaces.isEmpty()) {
                s.joinGroup(group);
            }
        } catch (IOException e) {
            s.close();
            throw e;
        }
        socket = s;
        running = true;

        receiverThread = new Thread(new Runnable() {
            @Override public void run() {
                receiveLoop(s);
            }
        }, "axotube-dial-ssdp");
        receiverThread.setDaemon(true);
        receiverThread.start();

        announcer = Executors.newSingleThreadScheduledExecutor(r -> {
            Thread t = new Thread(r, "axotube-dial-announce");
            t.setDaemon(true);
            return t;
        });
        announcer.scheduleAtFixedRate(new Runnable() {
            @Override public void run() {
                if (running) sendNotifyAll("ssdp:alive");
            }
        }, 0L, ALIVE_INTERVAL_SECONDS, TimeUnit.SECONDS);
    }

    synchronized void stop() {
        if (!running && socket == null) return;
        running = false;
        if (announcer != null) {
            announcer.shutdownNow();
            announcer = null;
        }
        sendNotifyAll("ssdp:byebye");
        if (socket != null) {
            try {
                if (group != null) {
                    if (!joinedInterfaces.isEmpty()) {
                        InetSocketAddress groupAddr = new InetSocketAddress(group, SSDP_PORT);
                        for (NetworkInterface nic : joinedInterfaces) {
                            try {
                                socket.leaveGroup(groupAddr, nic);
                            } catch (IOException ignored) {
                            }
                        }
                        joinedInterfaces.clear();
                    } else {
                        socket.leaveGroup(group);
                    }
                }
            } catch (IOException ignored) {
            }
            socket.close();
            socket = null;
        }
        if (receiverThread != null) {
            receiverThread.interrupt();
            receiverThread = null;
        }
    }

    synchronized void restart() throws IOException {
        stop();
        start();
    }

    private void receiveLoop(MulticastSocket s) {
        byte[] buf = new byte[4096];
        while (running && !s.isClosed()) {
            try {
                DatagramPacket packet = new DatagramPacket(buf, buf.length);
                s.receive(packet);
                String msg = new String(packet.getData(), packet.getOffset(), packet.getLength(),
                        StandardCharsets.ISO_8859_1);
                handlePacket(s, msg, packet.getAddress(), packet.getPort());
            } catch (IOException e) {
                if (running && !s.isClosed()) {
                    System.err.println("AxoTube DIAL SSDP receive error: " + e.getMessage());
                }
            }
        }
    }

    private void handlePacket(MulticastSocket s, String msg, InetAddress remoteAddr, int remotePort) {
        if (msg == null || !msg.startsWith("M-SEARCH")) return;
        String st = extractHeader(msg, "ST");
        if (!matchesSearchTarget(st, deviceUuid)) return;

        String location = locationUrl(null);
        String target = ST_ALL.equalsIgnoreCase(st) ? ST_DIAL : st;
        String response = buildSearchResponse(target, deviceUuid, location);
        sendBytes(s, response.getBytes(StandardCharsets.ISO_8859_1), remoteAddr, remotePort);
    }

    private void sendNotifyAll(String nts) {
        MulticastSocket s = socket;
        InetAddress g = group;
        if (s == null || g == null || s.isClosed()) return;
        String[] targets = new String[] { ST_ROOT, "uuid:" + deviceUuid, ST_DIAL };
        List<NicAddress> nics = findLanInterfaces();
        if (nics.isEmpty()) {
            String location = locationUrl(null);
            for (String nt : targets) {
                String pkt = buildNotifyPacket(nts, nt, deviceUuid, location);
                sendBytes(s, pkt.getBytes(StandardCharsets.ISO_8859_1), g, SSDP_PORT);
            }
            return;
        }
        for (NicAddress nic : nics) {
            try {
                s.setNetworkInterface(nic.iface);
            } catch (Exception ignored) {
            }
            String location = locationUrl(nic.ip);
            for (String nt : targets) {
                String pkt = buildNotifyPacket(nts, nt, deviceUuid, location);
                sendBytes(s, pkt.getBytes(StandardCharsets.ISO_8859_1), g, SSDP_PORT);
            }
        }
    }

    private static void sendBytes(MulticastSocket s, byte[] data, InetAddress addr, int port) {
        try {
            DatagramPacket out = new DatagramPacket(data, data.length, addr, port);
            s.send(out);
        } catch (Exception ignored) {
        }
    }

    static String extractHeader(String packet, String name) {
        if (packet == null || name == null) return null;
        String prefix = name.toLowerCase(Locale.ROOT) + ":";
        String[] lines = packet.split("\r?\n");
        for (String line : lines) {
            String lower = line.toLowerCase(Locale.ROOT);
            if (lower.startsWith(prefix)) {
                return line.substring(prefix.length()).trim();
            }
        }
        return null;
    }

    static boolean matchesSearchTarget(String st, String uuid) {
        if (st == null || st.isEmpty()) return false;
        String normalized = st.trim().toLowerCase(Locale.ROOT);
        if (ST_DIAL.equals(normalized) || ST_ROOT.equals(normalized) || ST_ALL.equals(normalized)) {
            return true;
        }
        return uuid != null && ("uuid:" + uuid.toLowerCase(Locale.ROOT)).equals(normalized);
    }

    static String buildSearchResponse(String st, String uuid, String location) {
        String usn = ("uuid:" + uuid).equalsIgnoreCase(st) ? "uuid:" + uuid : "uuid:" + uuid + "::" + st;
        return "HTTP/1.1 200 OK\r\n"
                + "CACHE-CONTROL: max-age=1800\r\n"
                + "EXT:\r\n"
                + "LOCATION: " + location + "\r\n"
                + "SERVER: " + SERVER_HEADER + "\r\n"
                + "ST: " + st + "\r\n"
                + "USN: " + usn + "\r\n"
                + "BOOTID.UPNP.ORG: 1\r\n"
                + "CONFIGID.UPNP.ORG: 1\r\n"
                + "\r\n";
    }

    static String buildNotifyPacket(String nts, String nt, String uuid, String location) {
        String usn = ("uuid:" + uuid).equalsIgnoreCase(nt) ? "uuid:" + uuid : "uuid:" + uuid + "::" + nt;
        StringBuilder sb = new StringBuilder();
        sb.append("NOTIFY * HTTP/1.1\r\n");
        sb.append("HOST: ").append(SSDP_ADDRESS).append(':').append(SSDP_PORT).append("\r\n");
        sb.append("NT: ").append(nt).append("\r\n");
        sb.append("NTS: ").append(nts).append("\r\n");
        sb.append("USN: ").append(usn).append("\r\n");
        if ("ssdp:alive".equals(nts)) {
            sb.append("CACHE-CONTROL: max-age=1800\r\n");
            sb.append("LOCATION: ").append(location).append("\r\n");
            sb.append("SERVER: ").append(SERVER_HEADER).append("\r\n");
        }
        sb.append("\r\n");
        return sb.toString();
    }

    private static final class NicAddress {
        final NetworkInterface iface;
        final String ip;
        NicAddress(NetworkInterface iface, String ip) {
            this.iface = iface;
            this.ip = ip;
        }
    }

    private static List<NicAddress> findLanInterfaces() {
        List<NicAddress> primary = new ArrayList<NicAddress>();
        List<NicAddress> linkLocal = new ArrayList<NicAddress>();
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback() || iface.isVirtual()) continue;
                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        NicAddress entry = new NicAddress(iface, addr.getHostAddress());
                        if (!addr.isLinkLocalAddress()) primary.add(entry);
                        else linkLocal.add(entry);
                        break;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return !primary.isEmpty() ? primary : linkLocal;
    }

    /** Returns the first non-loopback IPv4 LAN address, or 127.0.0.1 if unavailable. */
    static String findLanIp() {
        String fallback = null;
        try {
            Enumeration<NetworkInterface> ifaces = NetworkInterface.getNetworkInterfaces();
            while (ifaces != null && ifaces.hasMoreElements()) {
                NetworkInterface iface = ifaces.nextElement();
                if (!iface.isUp() || iface.isLoopback() || iface.isVirtual()) continue;
                Enumeration<InetAddress> addrs = iface.getInetAddresses();
                while (addrs.hasMoreElements()) {
                    InetAddress addr = addrs.nextElement();
                    if (addr instanceof Inet4Address && !addr.isLoopbackAddress()) {
                        String host = addr.getHostAddress();
                        if (!addr.isLinkLocalAddress()) return host;
                        if (fallback == null) fallback = host;
                    }
                }
            }
        } catch (Exception ignored) {
        }
        return fallback != null ? fallback : "127.0.0.1";
    }
}
