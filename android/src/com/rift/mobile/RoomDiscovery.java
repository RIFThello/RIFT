package com.rift.mobile;

import java.io.IOException;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Native implementation of the RIFT LAN room-code discovery protocol.
 * It sends the same UDP query as the desktop client (RIFT-ROOM-FIND/1) and
 * listens for a RIFT-ROOM-REPLY/1 carrying the desktop server's TCP port.
 * No Android classes are used, so a JVM harness can test it against a server.
 */
public final class RoomDiscovery {
  public static final int DEFAULT_DISCOVERY_PORT = 42858;
  private static final String QUERY_MAGIC = "RIFT-ROOM-FIND/1";
  private static final String REPLY_MAGIC = "RIFT-ROOM-REPLY/1";
  private static final Pattern ROOM = Pattern.compile("[A-Z0-9]{5}");

  private RoomDiscovery() {
  }

  public static final class Result {
    public final String ip;
    public final int port;
    public final String code;

    Result(String ip, int port, String code) {
      this.ip = ip;
      this.port = port;
      this.code = code;
    }

    @Override
    public String toString() {
      return ip + ":" + port + "#" + code;
    }
  }

  /**
   * Broadcasts a lookup for {@code code} for up to {@code timeoutMs}.
   * Returns null on timeout or malformed/invalid input; never throws for
   * ordinary network unavailability so callers can show a friendly retry hint.
   */
  public static Result findRoom(String rawCode, int udpPort, int timeoutMs) {
    String code = rawCode == null ? null : rawCode.trim().toUpperCase(Locale.ROOT);
    if (code == null || !ROOM.matcher(code).matches()) return null;
    int port = udpPort > 0 && udpPort <= 65535 ? udpPort : DEFAULT_DISCOVERY_PORT;
    int wait = Math.max(300, Math.min(4000, timeoutMs));
    DatagramSocket socket = null;
    try {
      // Bind explicitly to IPv4 wildcard. A default DatagramSocket() can be
      // IPv6-only on some Windows/JDK configurations and then never receives
      // the IPv4 unicast replies that the desktop RIFT server sends back.
      socket = new DatagramSocket(new InetSocketAddress(InetAddress.getByName("0.0.0.0"), 0));
      socket.setBroadcast(true);
      String nonce = randomNonce();
      byte[] query = (QUERY_MAGIC + "|" + code + "|" + nonce).getBytes(StandardCharsets.UTF_8);
      List<InetAddress> targets = broadcastTargets();
      long deadline = System.currentTimeMillis() + wait;
      long nextSend = 0;
      byte[] buffer = new byte[512];
      while (System.currentTimeMillis() < deadline) {
        long now = System.currentTimeMillis();
        if (now >= nextSend) {
          for (InetAddress target : targets) {
            try {
              socket.send(new DatagramPacket(query, query.length, target, port));
            } catch (IOException ignored) {
              // Try the remaining interfaces.
            }
          }
          nextSend = now + 320;
        }
        long remaining = deadline - System.currentTimeMillis();
        if (remaining <= 0) break;
        socket.setSoTimeout((int) Math.min(100, Math.max(1, remaining)));
        DatagramPacket reply = new DatagramPacket(buffer, buffer.length);
        try {
          socket.receive(reply);
        } catch (SocketTimeoutException timeout) {
          continue;
        }
        String message = new String(reply.getData(), reply.getOffset(), reply.getLength(), StandardCharsets.UTF_8);
        String[] parts = message.split("\\|");
        if (parts.length < 4 || !REPLY_MAGIC.equals(parts[0]) || !code.equals(parts[1]) || !nonce.equals(parts[2])) {
          continue;
        }
        int tcpPort;
        try {
          tcpPort = Integer.parseInt(parts[3].trim());
        } catch (NumberFormatException error) {
          continue;
        }
        if (tcpPort <= 0 || tcpPort > 65535) continue;
        InetAddress address = reply.getAddress();
        if (address == null) continue;
        String ip = address.getHostAddress();
        if (ip == null || ip.isEmpty()) continue;
        return new Result(ip, tcpPort, code);
      }
    } catch (IOException | RuntimeException ignored) {
      // Return null below; UI explains firewall / Wi-Fi requirements.
    } finally {
      if (socket != null) {
        try {
          socket.close();
        } catch (RuntimeException ignored) {
          // Already closed.
        }
      }
    }
    return null;
  }

  private static List<InetAddress> broadcastTargets() {
    Set<InetAddress> targets = new LinkedHashSet<>();
    try {
      targets.add(InetAddress.getByName("255.255.255.255"));
      targets.add(InetAddress.getByName("127.0.0.1"));
    } catch (Exception ignored) {
      // Keep whatever the interfaces provide.
    }
    try {
      Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
      while (interfaces != null && interfaces.hasMoreElements()) {
        NetworkInterface network = interfaces.nextElement();
        try {
          if (!network.isUp()) continue;
        } catch (Exception ignored) {
          continue;
        }
        for (InterfaceAddress address : network.getInterfaceAddresses()) {
          InetAddress broadcast = address.getBroadcast();
          if (broadcast instanceof Inet4Address) targets.add(broadcast);
        }
      }
    } catch (Exception ignored) {
      // Fall back to limited broadcast and loopback.
    }
    return new ArrayList<>(targets);
  }

  private static String randomNonce() {
    byte[] bytes = new byte[6];
    new SecureRandom().nextBytes(bytes);
    StringBuilder out = new StringBuilder(12);
    for (byte value : bytes) {
      out.append(String.format(Locale.ROOT, "%02x", value & 0xff));
    }
    return out.toString();
  }
}
