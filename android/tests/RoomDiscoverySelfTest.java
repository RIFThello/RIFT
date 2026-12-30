import com.rift.mobile.RoomDiscovery;

public final class RoomDiscoverySelfTest {
  public static void main(String[] args) {
    if (args.length == 0) {
      System.out.println("Usage: RoomDiscoverySelfTest <ROOM_CODE> [udpPort] [timeoutMs]");
      return;
    }
    String code = args[0];
    int udpPort = args.length > 1 ? Integer.parseInt(args[1]) : RoomDiscovery.DEFAULT_DISCOVERY_PORT;
    int timeoutMs = args.length > 2 ? Integer.parseInt(args[2]) : 2500;
    RoomDiscovery.Result result = RoomDiscovery.findRoom(code, udpPort, timeoutMs);
    if (result == null) {
      System.out.println("ROOM_NOT_FOUND");
      System.exit(2);
    }
    System.out.println("ROOM_FOUND " + result.ip + " " + result.port + " " + result.code);
  }
}
