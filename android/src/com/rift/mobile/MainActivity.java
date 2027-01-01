package com.rift.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.text.InputFilter;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.net.http.SslError;
import android.webkit.SslErrorHandler;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashSet;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * RIFT Mobile: a client of the one central RIFT server. The WebView loads that
 * server's lobby directly; accounts, friends, presence, rooms and matches all
 * live on that server, so Android and Windows players share the same state.
 * The primary address comes from assets/rift-server-url.txt and can be edited
 * on the manual connection page if the server address changes.
 */
public class MainActivity extends Activity {
  private static final int COLOR_BG = 0xFF070B19;
  private static final int COLOR_PANEL_TOP = 0xF21B2440;
  private static final int COLOR_PANEL_BOTTOM = 0xF20D1327;
  private static final int COLOR_FIELD = 0x16FFFFFF;
  private static final int COLOR_PAPER = 0xFFF3EADF;
  private static final int COLOR_SOFT = 0xB3F3EADF;
  private static final int COLOR_MUTED = 0x8FF3EADF;
  private static final int COLOR_CORAL = 0xFFFF6B4A;
  private static final int COLOR_CORAL_HI = 0xFFFF9D7E;
  private static final int COLOR_TEAL = 0xFF6CE5D3;
  private static final int COLOR_LINE = 0x33F3EADF;

  private FrameLayout root;
  private FrameLayout connectLayer;
  private FrameLayout loadingLayer;
  private WebView webView;
  private EditText serverInput;
  private EditText roomInput;
  private Button connectButton;
  private Button discoverButton;
  private Button localLobbyButton;
  private Button loadingCancelButton;
  private TextView statusText;
  private TextView loadingText;
  private TextView loadingUrlText;
  private ProgressBar loadingSpinner;
  private SharedPreferences prefs;
  private ExecutorService executor;
  private String currentUrl;
  private boolean discovering;
  private int discoveryToken;
  private int localStartToken;
  private volatile String localUrl;
  private String centralServerUrl = "http://192.168.1.3:3000";
  private WifiManager.MulticastLock multicastLock;

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_HIDDEN | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
    prefs = getSharedPreferences("rift_mobile", MODE_PRIVATE);
    executor = Executors.newSingleThreadExecutor();

    root = new FrameLayout(this);
    root.setBackgroundColor(COLOR_BG);

    webView = new WebView(this);
    configureWebView();
    webView.setVisibility(View.GONE);
    root.addView(webView, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

    connectLayer = buildConnectLayer();
    connectLayer.setVisibility(View.GONE);
    root.addView(connectLayer, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

    loadingLayer = buildLoadingLayer();
    loadingLayer.setVisibility(View.GONE);
    root.addView(loadingLayer, new FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

    setContentView(root);
    applyConnectSystemBars();
    centralServerUrl = loadCentralServerUrl();
    startCentralServer();
  }

  private void configureWebView() {
    WebSettings settings = webView.getSettings();
    settings.setJavaScriptEnabled(true);
    settings.setDomStorageEnabled(true);
    settings.setDatabaseEnabled(true);
    settings.setMediaPlaybackRequiresUserGesture(false);
    settings.setSupportZoom(false);
    settings.setBuiltInZoomControls(false);
    settings.setDisplayZoomControls(false);
    settings.setLoadWithOverviewMode(true);
    settings.setUseWideViewPort(true);
    settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
    settings.setAllowFileAccess(false);
    settings.setAllowContentAccess(false);
    settings.setCacheMode(WebSettings.LOAD_DEFAULT);
    settings.setUserAgentString(settings.getUserAgentString() + " RIFT-Mobile/1.17.0");
    webView.setBackgroundColor(COLOR_BG);
    webView.setVerticalScrollBarEnabled(false);
    webView.setHorizontalScrollBarEnabled(false);
    webView.setOverScrollMode(View.OVER_SCROLL_NEVER);
    webView.setLongClickable(false);
    webView.setOnLongClickListener(view -> true);
    webView.setWebChromeClient(new WebChromeClient());
    webView.setWebViewClient(new RiftWebViewClient());
    if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
      WebView.setWebContentsDebuggingEnabled(true);
    }
  }

  private FrameLayout buildConnectLayer() {
    FrameLayout layer = new FrameLayout(this);
    GradientDrawable background = new GradientDrawable(
        GradientDrawable.Orientation.TL_BR,
        new int[] { 0xFF0C1226, COLOR_BG, 0xFF080C18 });
    layer.setBackground(background);

    int screenWidth = getResources().getDisplayMetrics().widthPixels;
    int contentWidth = Math.min(dp(580), Math.max(dp(300), screenWidth - dp(32)));

    ScrollView scroll = new ScrollView(this);
    scroll.setFillViewport(true);
    scroll.setVerticalScrollBarEnabled(false);
    scroll.setOverScrollMode(View.OVER_SCROLL_NEVER);
    scroll.setClipToPadding(false);
    FrameLayout.LayoutParams scrollParams = new FrameLayout.LayoutParams(contentWidth, FrameLayout.LayoutParams.MATCH_PARENT, Gravity.CENTER_HORIZONTAL);
    layer.addView(scroll, scrollParams);

    LinearLayout content = new LinearLayout(this);
    content.setOrientation(LinearLayout.VERTICAL);
    content.setGravity(Gravity.CENTER_HORIZONTAL);
    content.setPadding(dp(4), dp(12), dp(4), dp(14));
    scroll.addView(content, new ScrollView.LayoutParams(ScrollView.LayoutParams.MATCH_PARENT, ScrollView.LayoutParams.WRAP_CONTENT));

    TextView eyebrow = new TextView(this);
    eyebrow.setText("RIFT // MOBILE");
    eyebrow.setTextColor(COLOR_CORAL);
    eyebrow.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
    eyebrow.setLetterSpacing(0.26f);
    eyebrow.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
    eyebrow.setGravity(Gravity.CENTER);
    content.addView(eyebrow);

    TextView title = new TextView(this);
    title.setText("手机版 · 完整端游");
    title.setTextColor(COLOR_PAPER);
    title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 29);
    title.setTypeface(Typeface.create("sans-serif-black", Typeface.BOLD));
    title.setGravity(Gravity.CENTER);
    title.setIncludeFontPadding(false);
    LinearLayout.LayoutParams titleParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    titleParams.topMargin = dp(5);
    content.addView(title, titleParams);

    TextView subtitle = new TextView(this);
    subtitle.setText("唯一 RIFT 服务器客户端：与电脑玩家共享同一账号、好友、在线状态、房间与对局");
    subtitle.setTextColor(COLOR_SOFT);
    subtitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
    subtitle.setGravity(Gravity.CENTER);
    subtitle.setLineSpacing(dp(2), 1f);
    LinearLayout.LayoutParams subtitleParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    subtitleParams.topMargin = dp(7);
    subtitleParams.leftMargin = dp(8);
    subtitleParams.rightMargin = dp(8);
    content.addView(subtitle, subtitleParams);

    LinearLayout form = new LinearLayout(this);
    form.setOrientation(LinearLayout.VERTICAL);
    form.setPadding(dp(15), dp(13), dp(15), dp(15));
    GradientDrawable formBackground = new GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        new int[] { COLOR_PANEL_TOP, COLOR_PANEL_BOTTOM });
    formBackground.setCornerRadius(dp(20));
    formBackground.setStroke(dp(1), COLOR_LINE);
    form.setBackground(formBackground);
    LinearLayout.LayoutParams formParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    formParams.topMargin = dp(12);
    content.addView(form, formParams);

    localLobbyButton = makeButton("连接唯一服务器", true, 48);
    localLobbyButton.setOnClickListener(view -> {
      hideKeyboard();
      startCentralServer();
    });
    form.addView(localLobbyButton, topMarginParams(dp(2)));

    TextView localHint = new TextView(this);
    localHint.setText("所有电脑和手机都只连接这一台服务器；不在手机本地开服，好友、在线状态与房间由服务端统一管理。");
    localHint.setTextColor(COLOR_MUTED);
    localHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
    localHint.setLineSpacing(dp(2), 1f);
    localHint.setPadding(dp(3), dp(5), dp(3), 0);
    form.addView(localHint, topMarginParams(dp(4)));

    form.addView(makeLabel("唯一服务器地址（可修改）"), topMarginParams(dp(14)));
    serverInput = makeField("http://192.168.1.3:3000", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    serverInput.setImeOptions(EditorInfo.IME_ACTION_NEXT);
    serverInput.setFilters(new InputFilter[] { new InputFilter.LengthFilter(2048) });
    form.addView(serverInput, topMarginParams(dp(5)));

    form.addView(makeLabel("房间号（可选，5 位）"), topMarginParams(dp(10)));
    roomInput = makeField("例如 AB12C", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
    roomInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
    roomInput.setFilters(new InputFilter[] { new InputFilter.LengthFilter(8) });
    form.addView(roomInput, topMarginParams(dp(5)));

    connectButton = makeButton("连接这个服务器", false, 44);
    connectButton.setOnClickListener(view -> connectWithServer());
    form.addView(connectButton, topMarginParams(dp(14)));

    discoverButton = makeButton("仅凭房间号查找（同一 Wi-Fi）", false, 40);
    discoverButton.setOnClickListener(view -> findRoomByCode());
    form.addView(discoverButton, topMarginParams(dp(8)));

    statusText = new TextView(this);
    statusText.setTextColor(COLOR_SOFT);
    statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
    statusText.setGravity(Gravity.CENTER);
    statusText.setLineSpacing(dp(2), 1f);
    statusText.setMinHeight(dp(34));
    statusText.setPadding(dp(2), dp(6), dp(2), 0);
    form.addView(statusText, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

    TextView help = new TextView(this);
    help.setText("使用说明\n"
        + "1. 唯一服务器在电脑上：服务器电脑运行 RIFT 服务器（RIFT.exe --server --no-open 或 start-server.cmd），保持它运行。\n"
        + "2. 手机与服务器电脑连接同一 Wi-Fi，打开游戏会自动连接唯一服务器并进入同一个大厅。账号、好友、在线状态、房间与对局全部由服务端统一管理。\n"
        + "3. 如服务器地址变化或连接失败，在「唯一服务器地址」填 http://服务器IP:3000 后点「连接唯一服务器」或「连接这个服务器」。手机端不再启动本机服务器。\n"
        + "连接失败时请确认服务器电脑已开机、RIFT 服务器正在运行、手机与服务器在同一 Wi-Fi，Windows 防火墙允许 node.exe 访问网络（TCP 3000 与 UDP 42858），且路由器未开启 AP 隔离。\n"
        + "操作：横屏，左侧摇杆移动，右侧拖动瞄准，按开火/瞄准等屏幕按钮；其余玩法与电脑版相同。");
    help.setTextColor(COLOR_MUTED);
    help.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
    help.setLineSpacing(dp(2), 1f);
    help.setPadding(dp(2), dp(2), dp(2), 0);
    LinearLayout.LayoutParams helpParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    helpParams.topMargin = dp(8);
    helpParams.leftMargin = dp(5);
    helpParams.rightMargin = dp(5);
    content.addView(help, helpParams);

    String lastServer = prefs.getString("last_server", "");
    if (!lastServer.isEmpty()) serverInput.setText(lastServer);
    return layer;
  }

  private FrameLayout buildLoadingLayer() {
    FrameLayout layer = new FrameLayout(this);
    layer.setBackgroundColor(COLOR_BG);
    layer.setClickable(true);
    layer.setFocusable(true);

    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER_HORIZONTAL);
    box.setPadding(dp(24), dp(18), dp(24), dp(18));
    GradientDrawable panel = new GradientDrawable(
        GradientDrawable.Orientation.TOP_BOTTOM,
        new int[] { COLOR_PANEL_TOP, COLOR_PANEL_BOTTOM });
    panel.setCornerRadius(dp(22));
    panel.setStroke(dp(1), COLOR_LINE);
    box.setBackground(panel);
    FrameLayout.LayoutParams boxParams = new FrameLayout.LayoutParams(dp(380), FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER);
    layer.addView(box, boxParams);

    loadingSpinner = new ProgressBar(this);
    loadingSpinner.setIndeterminate(true);
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
      loadingSpinner.setIndeterminateTintList(ColorStateList.valueOf(COLOR_CORAL));
    }
    box.addView(loadingSpinner, new LinearLayout.LayoutParams(dp(44), dp(44)));

    loadingText = new TextView(this);
    loadingText.setText("正在连接唯一服务器…");
    loadingText.setTextColor(COLOR_PAPER);
    loadingText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
    loadingText.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
    loadingText.setGravity(Gravity.CENTER);
    LinearLayout.LayoutParams loadingTextParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    loadingTextParams.topMargin = dp(10);
    box.addView(loadingText, loadingTextParams);

    loadingUrlText = new TextView(this);
    loadingUrlText.setText("");
    loadingUrlText.setTextColor(COLOR_SOFT);
    loadingUrlText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11f);
    loadingUrlText.setGravity(Gravity.CENTER);
    loadingUrlText.setPadding(dp(6), dp(5), dp(6), 0);
    box.addView(loadingUrlText, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

    loadingCancelButton = makeButton("手动连接其他服务器", false, 38);
    loadingCancelButton.setOnClickListener(view -> showConnectScreen());
    LinearLayout.LayoutParams cancelParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    cancelParams.topMargin = dp(10);
    box.addView(loadingCancelButton, cancelParams);
    return layer;
  }

  private TextView makeLabel(String text) {
    TextView label = new TextView(this);
    label.setText(text);
    label.setTextColor(COLOR_SOFT);
    label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
    label.setLetterSpacing(0.06f);
    label.setTypeface(Typeface.create("sans-serif-medium", Typeface.BOLD));
    return label;
  }

  private EditText makeField(String hint, int inputType) {
    EditText field = new EditText(this);
    field.setHint(hint);
    field.setHintTextColor(0x66F3EADF);
    field.setTextColor(COLOR_PAPER);
    field.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f);
    field.setSingleLine(true);
    field.setInputType(inputType);
    field.setBackground(rounded(COLOR_FIELD, 12, 0x33F3EADF, 1));
    field.setPadding(dp(12), 0, dp(12), 0);
    field.setGravity(Gravity.CENTER_VERTICAL);
    field.setMinHeight(dp(46));
    field.setMinimumHeight(dp(46));
    field.setSelectAllOnFocus(false);
    field.setFocusable(true);
    field.setFocusableInTouchMode(true);
    return field;
  }

  private Button makeButton(String text, boolean primary, int heightDp) {
    Button button = new Button(this);
    button.setText(text);
    button.setAllCaps(false);
    button.setTextSize(TypedValue.COMPLEX_UNIT_SP, primary ? 15f : 12.5f);
    button.setTypeface(Typeface.create("sans-serif-medium", primary ? Typeface.BOLD : Typeface.NORMAL));
    button.setTextColor(primary ? Color.WHITE : COLOR_PAPER);
    button.setGravity(Gravity.CENTER);
    button.setPadding(dp(14), 0, dp(14), 0);
    button.setMinHeight(0);
    button.setMinimumHeight(0);
    button.setMinWidth(0);
    button.setMinimumWidth(0);
    button.setStateListAnimator(null);
    button.setBackgroundTintList(null);
    button.setMinHeight(dp(heightDp));
    button.setMinimumHeight(dp(heightDp));
    if (primary) {
      GradientDrawable gradient = new GradientDrawable(
          GradientDrawable.Orientation.LEFT_RIGHT,
          new int[] { COLOR_CORAL_HI, COLOR_CORAL });
      gradient.setCornerRadius(dp(14));
      gradient.setStroke(dp(1), 0x66FFD4BF);
      button.setBackground(gradient);
    } else {
      button.setBackground(rounded(0xF21A223B, 13, 0x526CE5D3, 1));
    }
    button.setLayoutParams(new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(heightDp)));
    return button;
  }

  private GradientDrawable rounded(int color, float radiusDp, int strokeColor, float strokeDp) {
    GradientDrawable drawable = new GradientDrawable();
    drawable.setColor(color);
    drawable.setCornerRadius(dp(radiusDp));
    drawable.setStroke(dp(strokeDp), strokeColor);
    return drawable;
  }

  private LinearLayout.LayoutParams topMarginParams(int topMargin) {
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    params.topMargin = topMargin;
    return params;
  }

  private int dp(float value) {
    return Math.round(value * getResources().getDisplayMetrics().density);
  }

  /** Reads the single central server base URL baked into this APK by build-android.ps1. */
  private String loadCentralServerUrl() {
    String fallback = centralServerUrl;
    try (InputStream input = getAssets().open("rift-server-url.txt");
         BufferedReader reader = new BufferedReader(new InputStreamReader(input, StandardCharsets.UTF_8))) {
      String line;
      while ((line = reader.readLine()) != null) {
        line = line.trim();
        if (line.isEmpty() || line.startsWith("#")) continue;
        if (!line.startsWith("http://") && !line.startsWith("https://")) line = "http://" + line;
        while (line.endsWith("/")) line = line.substring(0, line.length() - 1);
        return line;
      }
    } catch (IOException ignored) {
      // Fall through to the compiled-in default.
    }
    return fallback;
  }

  /**
   * Client mode: connect the WebView to the one shared RIFT server. The APK
   * never starts its bundled Node runtime here, so every desktop and phone
   * player shares the same accounts, friends, presence, rooms and matches.
   */
  private void startCentralServer() {
    if (discovering) {
      discovering = false;
      setConnectButtonsEnabled(true);
    }
    discoveryToken++;
    localStartToken++;
    localUrl = centralServerUrl;
    currentUrl = null;
    connectLayer.setVisibility(View.GONE);
    loadingLayer.setVisibility(View.VISIBLE);
    loadingText.setText("正在连接唯一服务器…");
    loadingUrlText.setText(centralServerUrl);
    loadingCancelButton.setText("手动连接其他服务器");
    loadingCancelButton.setEnabled(true);
    if (localLobbyButton != null) localLobbyButton.setText("连接唯一服务器");
    applyConnectSystemBars();
    acquireMulticastLock();
    startGame(centralServerUrl);
  }

  /** IPv4 LAN addresses visible to Android; passed to the Node server for invite URLs. */
  private String collectLanHosts() {
    LinkedHashSet<String> hosts = new LinkedHashSet<>();
    try {
      ConnectivityManager manager = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
      if (manager != null) {
        for (Network network : manager.getAllNetworks()) {
          LinkProperties properties = manager.getLinkProperties(network);
          if (properties == null) continue;
          for (LinkAddress link : properties.getLinkAddresses()) {
            InetAddress address = link.getAddress();
            if (address instanceof Inet4Address && !address.isLoopbackAddress() && !address.isLinkLocalAddress()) {
              hosts.add(address.getHostAddress());
            }
          }
        }
      }
    } catch (Throwable ignored) {
      // Node may still enumerate usable interfaces on its own.
    }
    StringBuilder joined = new StringBuilder();
    for (String host : hosts) {
      if (joined.length() > 0) joined.append(',');
      joined.append(host);
    }
    return joined.toString();
  }

  private int readLocalPort() {
    File portFile = new File(getFilesDir(), "local-port.txt");
    if (!portFile.isFile()) return 0;
    try (BufferedReader reader = new BufferedReader(new InputStreamReader(new FileInputStream(portFile), StandardCharsets.UTF_8))) {
      String line = reader.readLine();
      if (line == null) return 0;
      int port = Integer.parseInt(line.trim());
      return port > 0 && port < 65536 ? port : 0;
    } catch (IOException | NumberFormatException error) {
      return 0;
    }
  }

  /** Loopback health probe for the embedded server. Never performs network I/O off the device. */
  private boolean probeLocalHealth(int port) {
    HttpURLConnection connection = null;
    try {
      URL url = new URL("http://127.0.0.1:" + port + "/healthz");
      connection = (HttpURLConnection) url.openConnection();
      connection.setConnectTimeout(800);
      connection.setReadTimeout(800);
      connection.setUseCaches(false);
      connection.setRequestMethod("GET");
      int status = connection.getResponseCode();
      return status >= 200 && status < 300;
    } catch (IOException error) {
      return false;
    } finally {
      if (connection != null) connection.disconnect();
    }
  }

  private void acquireMulticastLock() {
    if (multicastLock != null) return;
    try {
      WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
      if (wifi == null) return;
      WifiManager.MulticastLock lock = wifi.createMulticastLock("rift-lan-discovery");
      lock.setReferenceCounted(false);
      lock.acquire();
      multicastLock = lock;
    } catch (Throwable ignored) {
      // Discovery is best effort; direct address connections still work.
    }
  }

  private void releaseMulticastLock() {
    if (multicastLock == null) return;
    try {
      multicastLock.release();
    } catch (Throwable ignored) {
      // Already released by the system.
    }
    multicastLock = null;
  }

  private void connectWithServer() {
    if (discovering) return;
    String server = serverInput.getText().toString().trim();
    String room = roomInput.getText().toString().trim();
    String url;
    try {
      url = ServerAddress.buildUrl(server, room.isEmpty() ? null : room);
    } catch (IllegalArgumentException error) {
      setStatus(error.getMessage(), COLOR_CORAL_HI);
      return;
    }
    saveLastServer(server);
    hideKeyboard();
    setStatus("", COLOR_SOFT);
    startGame(url);
  }

  private void findRoomByCode() {
    if (discovering) return;
    String code = ServerAddress.normalizeRoom(roomInput.getText().toString());
    if (code == null) {
      setStatus("请输入正确的 5 位房间号（字母或数字，例如 AB12C）", COLOR_CORAL_HI);
      return;
    }
    discovering = true;
    final int token = ++discoveryToken;
    setConnectButtonsEnabled(false);
    hideKeyboard();
    setStatus("正在同一 Wi-Fi 查找房间 " + code + "…", COLOR_TEAL);
    final String wanted = code;
    executor.execute(() -> {
      final RoomDiscovery.Result result = RoomDiscovery.findRoom(wanted, RoomDiscovery.DEFAULT_DISCOVERY_PORT, 2200);
      runOnUiThread(() -> {
        if (isFinishing() || isDestroyed() || token != discoveryToken) return;
        discovering = false;
        setConnectButtonsEnabled(true);
        if (result == null) {
          setStatus("未找到房间 " + wanted + "。请确认电脑端 RIFT 已启动并创建了该房间、手机与电脑在同一 Wi-Fi、Windows 防火墙允许 node.exe（UDP 42858 与游戏端口）。也可以直接填写电脑地址连接。", COLOR_CORAL_HI);
          return;
        }
        String address = result.ip + ":" + result.port;
        serverInput.setText(address);
        saveLastServer(address);
        setStatus("已找到房主 " + result.ip + " · 正在进入房间…", COLOR_TEAL);
        startGame(ServerAddress.buildUrl(address, wanted));
      });
    });
  }

  private void setConnectButtonsEnabled(boolean enabled) {
    if (connectButton != null) connectButton.setEnabled(enabled);
    if (discoverButton != null) discoverButton.setEnabled(enabled);
    if (connectButton != null) connectButton.setAlpha(enabled ? 1f : 0.55f);
    if (discoverButton != null) discoverButton.setAlpha(enabled ? 1f : 0.55f);
  }

  private void saveLastServer(String server) {
    if (prefs != null) prefs.edit().putString("last_server", server).apply();
  }

  private void startGame(String url) {
    currentUrl = url;
    boolean central = url != null && url.equals(centralServerUrl);
    loadingText.setText(central ? "正在连接唯一服务器…" : "正在连接服务器…");
    loadingUrlText.setText(url);
    loadingCancelButton.setText("取消并返回连接页");
    loadingCancelButton.setEnabled(true);
    loadingLayer.setVisibility(View.VISIBLE);
    connectLayer.setVisibility(View.GONE);
    webView.setVisibility(View.VISIBLE);
    webView.loadUrl(url);
    applyGameSystemBars();
  }

  private void showConnectScreen() {
    discoveryToken++;
    localStartToken++;
    discovering = false;
    currentUrl = null;
    if (webView != null) {
      webView.stopLoading();
      webView.loadUrl("about:blank");
      webView.setVisibility(View.GONE);
    }
    if (loadingLayer != null) loadingLayer.setVisibility(View.GONE);
    if (connectLayer != null) connectLayer.setVisibility(View.VISIBLE);
    if (localLobbyButton != null) localLobbyButton.setText("连接唯一服务器");
    setConnectButtonsEnabled(true);
    setStatus("", COLOR_SOFT);
    applyConnectSystemBars();
  }

  private void handleConnectionFailure() {
    if (currentUrl == null || webView == null || webView.getVisibility() != View.VISIBLE) return;
    final boolean central = currentUrl.startsWith(centralServerUrl);
    final String failedUrl = currentUrl;
    currentUrl = null;
    webView.stopLoading();
    webView.setVisibility(View.GONE);
    webView.loadUrl("about:blank");
    loadingLayer.setVisibility(View.GONE);
    connectLayer.setVisibility(View.VISIBLE);
    setConnectButtonsEnabled(true);
    if (central) {
      if (localLobbyButton != null) localLobbyButton.setText("重新连接唯一服务器");
      setStatus("无法连接唯一服务器：" + failedUrl + "。请确认服务器电脑已开机、RIFT 服务器已启动、手机与服务器在同一 Wi-Fi，且 Windows 防火墙允许 node.exe 访问 TCP 3000。地址变化时可在下方修改服务器地址。", COLOR_CORAL_HI);
    } else {
      setStatus("连接失败：无法访问服务器。请检查地址和端口、手机与服务器是否在同一 Wi-Fi、服务器电脑的 RIFT 是否已启动，以及防火墙是否允许 node.exe 访问专用网络（TCP 端口与 UDP 42858）。", COLOR_CORAL_HI);
    }
    applyConnectSystemBars();
  }

  private void setStatus(String message, int color) {
    if (statusText == null) return;
    statusText.setTextColor(color);
    statusText.setText(message);
  }

  private void hideKeyboard() {
    View focused = getCurrentFocus();
    if (focused == null) return;
    InputMethodManager input = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
    if (input != null) input.hideSoftInputFromWindow(focused.getWindowToken(), 0);
    focused.clearFocus();
  }

  private void applyConnectSystemBars() {
    Window window = getWindow();
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.setDecorFitsSystemWindows(true);
      WindowInsetsController controller = window.getInsetsController();
      if (controller != null) controller.show(WindowInsets.Type.systemBars());
    } else {
      window.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      WindowManager.LayoutParams params = window.getAttributes();
      params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
      window.setAttributes(params);
    }
    window.setStatusBarColor(COLOR_BG);
    window.setNavigationBarColor(COLOR_BG);
  }

  private void applyGameSystemBars() {
    Window window = getWindow();
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
      window.setDecorFitsSystemWindows(false);
      WindowInsetsController controller = window.getInsetsController();
      if (controller != null) {
        controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
        controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
      }
    } else {
      window.getDecorView().setSystemUiVisibility(
          View.SYSTEM_UI_FLAG_FULLSCREEN
              | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
              | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
              | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
              | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
              | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN);
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      WindowManager.LayoutParams params = window.getAttributes();
      params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
      window.setAttributes(params);
    }
    window.setStatusBarColor(Color.TRANSPARENT);
    window.setNavigationBarColor(Color.TRANSPARENT);
  }

  @Override
  public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (!hasFocus) return;
    if (webView != null && webView.getVisibility() == View.VISIBLE) applyGameSystemBars();
    else applyConnectSystemBars();
  }

  @Override
  public void onBackPressed() {
    if (webView == null || webView.getVisibility() != View.VISIBLE) {
      if (connectLayer != null && connectLayer.getVisibility() == View.VISIBLE) {
        // Leave the manual connection page normally instead of looping back
        // into the same loading screen when the central server is offline.
        super.onBackPressed();
      } else {
        super.onBackPressed();
      }
      return;
    }
    if (loadingLayer.getVisibility() == View.VISIBLE) {
      showConnectScreen();
      return;
    }
    final String[] actions = { "继续游戏", "返回唯一服务器", "手动连接其他服务器", "退出应用" };
    new AlertDialog.Builder(this)
        .setTitle("离开当前页面？")
        .setItems(actions, (dialog, which) -> {
          if (which == 1) {
            if (localUrl != null) {
              startGame(localUrl);
            } else {
              startCentralServer();
            }
          } else if (which == 2) {
            showConnectScreen();
          } else if (which == 3) {
            finish();
          }
        })
        .show();
  }

  @Override
  protected void onDestroy() {
    discoveryToken++;
    localStartToken++;
    releaseMulticastLock();
    if (executor != null) executor.shutdownNow();
    if (webView != null) {
      try {
        webView.stopLoading();
        webView.loadUrl("about:blank");
        webView.removeAllViews();
        webView.destroy();
      } catch (RuntimeException ignored) {
        // Activity is already being torn down.
      }
      webView = null;
    }
    super.onDestroy();
  }

  private final class RiftWebViewClient extends WebViewClient {
    @Override
    public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
      Uri uri = request.getUrl();
      String scheme = uri.getScheme();
      return !("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme));
    }

    @Override
    public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
      super.onPageStarted(view, url, favicon);
      if (currentUrl == null) return;
      loadingText.setText("正在加载 RIFT 游戏…");
    }

    @Override
    public void onPageFinished(WebView view, String url) {
      super.onPageFinished(view, url);
      if (currentUrl == null) return;
      loadingLayer.setVisibility(View.GONE);
      webView.setVisibility(View.VISIBLE);
      applyGameSystemBars();
    }

    @Override
    public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
      super.onReceivedError(view, request, error);
      if (request != null && request.isForMainFrame()) handleConnectionFailure();
    }

    @Override
    public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse errorResponse) {
      super.onReceivedHttpError(view, request, errorResponse);
      if (request != null && request.isForMainFrame() && errorResponse != null && errorResponse.getStatusCode() >= 400) {
        handleConnectionFailure();
      }
    }

    @Override
    public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
      // Never bypass certificate errors; go back to the connection screen instead.
      handler.cancel();
      handleConnectionFailure();
    }
  }
}
