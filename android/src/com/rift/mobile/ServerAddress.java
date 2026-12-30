package com.rift.mobile;

import java.net.URI;
import java.net.URISyntaxException;
import java.net.URLDecoder;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Normalises the native connection screen's inputs into a RIFT game URL.
 * Kept free of Android imports so the same class can be unit-tested on a JVM.
 */
public final class ServerAddress {
  private static final Pattern ROOM = Pattern.compile("[A-Z0-9]{5}");
  private static final Pattern HAS_SCHEME = Pattern.compile("^[A-Za-z][A-Za-z0-9+.-]*://.*");

  private ServerAddress() {
  }

  /** Returns an uppercase 5-character room code, or null when invalid. */
  public static String normalizeRoom(String raw) {
    if (raw == null) return null;
    String code = raw.trim().toUpperCase(Locale.ROOT).replaceAll("[\\s-]", "");
    return ROOM.matcher(code).matches() ? code : null;
  }

  /** Extracts a room code (if any) without requiring a server address. */
  public static String roomFromInvite(String text) {
    if (text == null) return null;
    String value = text.trim();
    if (value.isEmpty()) return null;
    if (!HAS_SCHEME.matcher(value).matches()) {
      int hash = value.lastIndexOf('#');
      if (hash > 0) return normalizeRoom(value.substring(hash + 1));
      return normalizeRoom(value);
    }
    try {
      URI uri = new URI(value);
      String fromQuery = queryParameter(uri.getRawQuery(), "room");
      if (fromQuery != null) return normalizeRoom(fromQuery);
      return normalizeRoom(uri.getRawFragment());
    } catch (URISyntaxException error) {
      return null;
    }
  }

  /**
   * Builds the URL loaded by the WebView. A bare host:port gets http://;
   * http/https invite links are accepted and their ?room= code is preserved.
   * An explicit room field overrides a room code embedded in the URL.
   */
  public static String buildUrl(String serverInput, String roomInput) {
    String text = serverInput == null ? "" : serverInput.trim();
    if (text.isEmpty()) {
      throw new IllegalArgumentException("请填写电脑房主的地址，例如 192.168.1.3:3000");
    }
    if (text.length() > 2048 || text.indexOf(' ') >= 0 || text.indexOf('\n') >= 0 || text.indexOf('\r') >= 0 || text.indexOf('\t') >= 0) {
      throw new IllegalArgumentException("地址格式不正确，请填写 IP:端口 或粘贴邀请链接");
    }
    String withScheme = HAS_SCHEME.matcher(text).matches() ? text : "http://" + text;
    URI uri;
    try {
      uri = new URI(withScheme);
    } catch (URISyntaxException error) {
      throw new IllegalArgumentException("地址格式不正确，请填写 IP:端口 或粘贴邀请链接");
    }
    String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
    if (!scheme.equals("http") && !scheme.equals("https")) {
      throw new IllegalArgumentException("只支持 http:// 或 https:// 的 RIFT 服务器地址");
    }
    String host = uri.getHost();
    String authority = uri.getRawAuthority();
    if (host == null || host.isEmpty() || authority == null || authority.indexOf('@') >= 0) {
      throw new IllegalArgumentException("地址格式不正确，请填写 IP:端口，例如 192.168.1.3:3000");
    }
    int port = uri.getPort();
    if (port == 0 || port > 65535) {
      throw new IllegalArgumentException("端口应在 1-65535 之间");
    }
    String path = uri.getRawPath();
    if (path != null && !path.isEmpty() && !path.equals("/")) {
      throw new IllegalArgumentException("请填写服务器根地址，例如 http://192.168.1.3:3000");
    }

    String explicitRoom = roomInput == null ? "" : roomInput.trim();
    String room = normalizeRoom(explicitRoom);
    if (!explicitRoom.isEmpty() && room == null) {
      throw new IllegalArgumentException("房间号应为 5 位字母或数字");
    }
    if (room == null) {
      String fromQuery = queryParameter(uri.getRawQuery(), "room");
      if (fromQuery != null) room = normalizeRoom(fromQuery);
    }
    if (room == null) room = normalizeRoom(uri.getRawFragment());

    StringBuilder url = new StringBuilder();
    url.append(scheme).append("://").append(authority).append('/');
    if (room != null) url.append("?room=").append(room);
    return url.toString();
  }

  private static String queryParameter(String rawQuery, String key) {
    if (rawQuery == null) return null;
    for (String pair : rawQuery.split("&")) {
      int equals = pair.indexOf('=');
      String name = equals >= 0 ? pair.substring(0, equals) : pair;
      if (!key.equals(name)) continue;
      String value = equals >= 0 ? pair.substring(equals + 1) : "";
      try {
        return URLDecoder.decode(value, "UTF-8");
      } catch (Exception error) {
        return value;
      }
    }
    return null;
  }
}
