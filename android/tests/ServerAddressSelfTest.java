import com.rift.mobile.ServerAddress;

public final class ServerAddressSelfTest {
  private static void equal(String actual, String expected, String label) {
    if (!expected.equals(actual)) {
      throw new AssertionError(label + ": expected " + expected + " but got " + actual);
    }
  }

  private static void invalid(String server, String room, String label) {
    try {
      ServerAddress.buildUrl(server, room);
    } catch (IllegalArgumentException expected) {
      return;
    }
    throw new AssertionError(label + ": expected IllegalArgumentException");
  }

  public static void main(String[] args) {
    equal(ServerAddress.buildUrl("192.168.1.3:3000", null), "http://192.168.1.3:3000/", "bare host and port");
    equal(ServerAddress.buildUrl(" 192.168.1.3:3000 ", "ab12c"), "http://192.168.1.3:3000/?room=AB12C", "room code");
    equal(ServerAddress.buildUrl("http://192.168.1.3:3000/?room=ab12c", null), "http://192.168.1.3:3000/?room=AB12C", "invite link");
    equal(ServerAddress.buildUrl("https://rift.example.com/?room=OLD12", "NEW34"), "https://rift.example.com/?room=NEW34", "explicit room overrides invite");
    equal(ServerAddress.buildUrl("localhost:3000", null), "http://localhost:3000/", "localhost");
    equal(ServerAddress.buildUrl("http://[::1]:3000/?room=AB12C", null), "http://[::1]:3000/?room=AB12C", "IPv6 host");
    equal(ServerAddress.buildUrl("192.168.1.3:3000#ab12c", null), "http://192.168.1.3:3000/?room=AB12C", "hash room invite");
    equal(ServerAddress.normalizeRoom(" ab-12 c "), "AB12C", "normalize room separators");
    equal(ServerAddress.roomFromInvite("http://192.168.1.3:3000/?room=ab12c"), "AB12C", "roomFromInvite query");
    equal(ServerAddress.roomFromInvite("192.168.1.3:3000#ab12c"), "AB12C", "roomFromInvite hash");

    invalid("", null, "empty server");
    invalid("http://", null, "missing host");
    invalid("ftp://192.168.1.3:3000", null, "unsupported scheme");
    invalid("http://192.168.1.3:3000/not-root", null, "non-root path");
    invalid("http://user@192.168.1.3:3000", null, "userinfo");
    invalid("192.168.1.3:3000", "BAD", "short room code");
    invalid("192.168.1.3:3000", "ABCDEF", "long room code");
    System.out.println("SERVER_ADDRESS_SELF_TEST_OK");
  }
}
