package com.rift.mobile;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.res.AssetManager;
import android.os.Build;
import android.system.ErrnoException;
import android.system.Os;
import android.util.Log;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;

/**
 * Bundles the real RIFT Node.js server in the APK.
 *
 * The JS server, shared game code, web client and node_modules are copied from
 * assets into the app's private files directory on first launch (or after an
 * APK update). libnode.so (nodejs-mobile 18.20.4) is then started on a native
 * thread with the exact same server/index.js that the Windows distribution
 * runs, so phone hosting, rooms, accounts, bots, maps and friends are the same
 * implementation as the desktop version.
 */
public final class NodeRuntime {
  private static final String TAG = "RiftNode";
  private static final String ASSET_ROOT = "nodejs-project";
  private static final String ASSET_MANIFEST = "nodejs-project-files.txt";
  private static final Object LOCK = new Object();

  static {
    // libnode.so depends on libc++_shared.so; load it explicitly first.
    System.loadLibrary("c++_shared");
    System.loadLibrary("node");
    System.loadLibrary("riftnode");
  }

  private static native int nativeStart(String[] arguments, String nodePath, String logPath);

  private static volatile boolean started = false;
  private static boolean starting = false;
  private static volatile boolean exited = false;
  private static volatile int exitCode = 0;

  private NodeRuntime() {
  }

  public static boolean hasExited() {
    return exited;
  }

  public static int exitCode() {
    return exitCode;
  }

  /**
   * Copies the bundled game/server assets and starts Node once per process.
   * Call from a background thread: extraction plus V8 warm-up can take a
   * moment on first launch.
   */
  public static void start(Context context, String lanHosts) throws IOException {
    synchronized (LOCK) {
      if (started || starting) return;
      starting = true;
    }
    try {
      Context app = context.getApplicationContext();
      File files = app.getFilesDir();
      File project = new File(files, "nodejs-project");
      File data = new File(files, "data");
      if (!data.exists() && !data.mkdirs()) throw new IOException("Cannot create data directory");
      prepareAssets(app, project);

      File logs = new File(files, "logs");
      if (!logs.exists() && !logs.mkdirs()) throw new IOException("Cannot create log directory");
      File logFile = new File(logs, "server.log");
      if (logFile.exists() && logFile.length() > 2 * 1024 * 1024) {
        try (RandomAccessFile raf = new RandomAccessFile(logFile, "rw")) {
          raf.setLength(0);
        } catch (IOException ignored) {
          // Log truncation is best-effort.
        }
      }

      File portFile = new File(files, "local-port.txt");
      if (portFile.exists()) {
        // A file left over from an earlier process must not make the WebView
        // load a port that the new embedded server has not opened yet.
        //noinspection ResultOfMethodCallIgnored
        portFile.delete();
      }
      try {
        Os.setenv("TMPDIR", app.getCacheDir().getAbsolutePath(), true);
        Os.setenv("HOME", files.getAbsolutePath(), true);
        Os.setenv("PORT", "3000", true);
        Os.setenv("HOST", "0.0.0.0", true);
        Os.setenv("RIFT_DISCOVERY_PORT", "42858", true);
        Os.setenv("RIFT_ACCOUNT_FILE", new File(data, "accounts.json").getAbsolutePath(), true);
        Os.setenv("RIFT_PORT_FILE", portFile.getAbsolutePath(), true);
        if (lanHosts != null && !lanHosts.isEmpty()) Os.setenv("RIFT_LAN_HOSTS", lanHosts, true);
        else Os.unsetenv("RIFT_LAN_HOSTS");
      } catch (ErrnoException error) {
        Log.w(TAG, "Could not set one or more process environment values", error);
      }

      final String script = new File(project, "server/index.js").getAbsolutePath();
      final String nodePath = project.getAbsolutePath() + File.pathSeparator + new File(project, "node_modules").getAbsolutePath();
      final String logPath = logFile.getAbsolutePath();
      Thread thread = new Thread(() -> {
        try {
          Log.i(TAG, "Starting embedded RIFT server: " + script);
          int code = nativeStart(new String[] { "node", script }, nodePath, logPath);
          exitCode = code;
          exited = true;
          Log.i(TAG, "Embedded RIFT server exited with " + code);
        } catch (Throwable error) {
          exitCode = -1;
          exited = true;
          Log.e(TAG, "Embedded RIFT server failed", error);
        }
      }, "rift-node-server");
      thread.setDaemon(true);
      synchronized (LOCK) {
        started = true;
        starting = false;
      }
      thread.start();
    } catch (IOException | RuntimeException | Error error) {
      synchronized (LOCK) {
        starting = false;
      }
      throw error;
    }
  }

  public static String tailLog(Context context) {
    File logFile = new File(context.getFilesDir(), "logs/server.log");
    if (!logFile.isFile()) return "";
    try (FileInputStream input = new FileInputStream(logFile)) {
      long length = input.getChannel().size();
      long start = Math.max(0, length - 6000);
      input.getChannel().position(start);
      byte[] bytes = new byte[(int) (length - start)];
      int offset = 0;
      while (offset < bytes.length) {
        int read = input.read(bytes, offset, bytes.length - offset);
        if (read < 0) break;
        offset += read;
      }
      String text = new String(bytes, 0, offset, StandardCharsets.UTF_8);
      if (start > 0) {
        int newline = text.indexOf('\n');
        if (newline >= 0) text = text.substring(newline + 1);
      }
      return text.trim();
    } catch (IOException error) {
      return "";
    }
  }

  private static void prepareAssets(Context context, File project) throws IOException {
    int versionCode = 0;
    try {
      PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
      versionCode = (int) (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode);
    } catch (Exception error) {
      Log.w(TAG, "Could not read own package version", error);
    }
    File marker = new File(project, ".assets-version");
    if (marker.isFile() && marker.length() < 64) {
      try (BufferedReader reader = new BufferedReader(new InputStreamReader(new FileInputStream(marker), StandardCharsets.UTF_8))) {
        if (String.valueOf(versionCode).equals(reader.readLine())) return;
      } catch (IOException ignored) {
        // Re-extract when the marker cannot be read.
      }
    }

    Log.i(TAG, "Extracting bundled RIFT web/server assets to " + project);
    deleteRecursively(project);
    if (!project.mkdirs()) throw new IOException("Cannot create nodejs-project directory");
    AssetManager assets = context.getAssets();
    int copied = 0;
    try (BufferedReader manifest = new BufferedReader(new InputStreamReader(assets.open(ASSET_MANIFEST), StandardCharsets.UTF_8))) {
      String line;
      while ((line = manifest.readLine()) != null) {
        String relative = line.trim();
        if (relative.isEmpty() || relative.startsWith("#")) continue;
        File destination = new File(project, relative);
        String rootPath = project.getCanonicalPath() + File.separator;
        if (!destination.getCanonicalPath().startsWith(rootPath)) {
          throw new IOException("Unsafe asset path: " + relative);
        }
        File parent = destination.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) throw new IOException("Cannot create " + parent);
        try (InputStream input = assets.open(ASSET_ROOT + "/" + relative);
             OutputStream output = new FileOutputStream(destination)) {
          byte[] buffer = new byte[65536];
          int count;
          while ((count = input.read(buffer)) >= 0) output.write(buffer, 0, count);
        }
        copied++;
      }
    }
    try (FileOutputStream output = new FileOutputStream(marker)) {
      output.write(String.valueOf(versionCode).getBytes(StandardCharsets.UTF_8));
    }
    Log.i(TAG, "Bundled assets ready: " + copied + " files");
  }

  private static void deleteRecursively(File file) {
    if (!file.exists()) return;
    File[] children = file.listFiles();
    if (children != null) {
      for (File child : children) deleteRecursively(child);
    }
    //noinspection ResultOfMethodCallIgnored
    file.delete();
  }
}
