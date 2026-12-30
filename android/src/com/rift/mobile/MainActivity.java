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
 * RIFT Mobile: native Android shell around the complete RIFT game. The same
 * Node.js server, shared game code and web client that ship with the Windows
 * build are bundled in the APK and started in-process; the WebView loads the
 * local lobby. The manual connection page remains available for joining a
 * desktop or another phone, so rooms can be hosted or joined either way.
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
    startLocalServer();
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
    settings.setUserAgentString(settings.getUserAgentString() + " RIFT-Mobile/1.16.0");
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
    subtitle.setText("内置与电脑版相同的完整 RIFT：手机自开服、建房、联机；也可手动连接电脑或其他手机");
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

    localLobbyButton = makeButton("进入手机本机大厅（手机自开服）", true, 48);
    localLobbyButton.setOnClickListener(view -> {
      hideKeyboard();
      startLocalServer();
    });
    form.addView(localLobbyButton, topMarginParams(dp(2)));

    TextView localHint = new TextView(this);
    localHint.setText("同一套服务端、地图、武器、账号与联机逻辑。首次启动会自动解压内置游戏资源。");
    localHint.setTextColor(COLOR_MUTED);
    localHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f);
    localHint.setLineSpacing(dp(2), 1f);
    localHint.setPadding(dp(3), dp(5), dp(3), 0);
    form.addView(localHint, topMarginParams(dp(4)));

    form.addView(makeLabel("其他房主地址（电脑或另一台手机）"), topMarginParams(dp(14)));
    serverInput = makeField("192.168.1.3:3000 或粘贴邀请链接", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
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
        + "1. 手机自开服（推荐）：打开游戏后会自动进入本机大厅。手机内置完整端游，可直接游玩、用房间号/邀请链接让别人加入，联机规则与电脑版完全一致。\n"
        + "2. 电脑或其他手机加入手机房主：所有设备连接同一 Wi-Fi，在对方 RIFT 的主页填写本机大厅显示的邀请地址或 5 位房间号。\n"
        + "3. 手机加入电脑或其他手机房主：在上方「其他房主地址」填 http://192.168.1.3:3000 这样的地址（或粘贴邀请链接）并填写房间号；或只填房间号点「仅凭房间号查找」。\n"
        + "本机大厅请保持应用在前台；退出应用或系统回收进程后，手机会停止作为房主。连接失败时请确认对方 RIFT 仍在运行、地址与端口正确、Windows 防火墙允许 node.exe 访问网络（TCP 端口与 UDP 42858），且路由器未开启 AP 隔离。\n"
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
    loadingText.setText("正在启动手机本机服务器…");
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

  /**
   * Starts the bundled Node.js RIFT server (if needed) and opens the local
   * lobby in the WebView once it is healthy. Runs on the single background
   * executor, so extraction can never race with a second start request.
   */
  private void startLocalServer() {
    if (discovering) {
      discovering = false;
      setConnectButtonsEnabled(true);
    }
    discoveryToken++;
    localStartToken++;
    final int token = localStartToken;
    localUrl = null;
    currentUrl = null;
    if (webView != null) {
      webView.stopLoading();
      webView.loadUrl("about:blank");
      webView.setVisibility(View.GONE);
    }
    connectLayer.setVisibility(View.GONE);
    loadingLayer.setVisibility(View.VISIBLE);
    loadingText.setText("正在启动手机本机服务器…");
    loadingUrlText.setText("首次启动会解压内置的完整端游，请稍候…");
    loadingCancelButton.setText("手动连接其他服务器");
    loadingCancelButton.setEnabled(true);
    if (localLobbyButton != null) localLobbyButton.setText("进入手机本机大厅（手机自开服）");
    applyConnectSystemBars();
    acquireMulticastLock();
    final android.content.Context app = getApplicationContext();
    executor.execute(() -> {
      String failure = null;
      int port = 0;
      try {
        if (token != localStartToken || isFinishing()) return;
        NodeRuntime.start(app, collectLanHosts());
        long deadline = SystemClock.uptimeMillis() + 180000L;
        while (token == localStartToken && !isFinishing() && !isDestroyed()) {
          if (NodeRuntime.hasExited()) {
            failure = "本机服务器已退出（退出码 " + NodeRuntime.exitCode() + "）";
            break;
          }
          int candidate = readLocalPort();
          if (candidate > 0 && probeLocalHealth(candidate)) {
            port = candidate;
            break;
          }
          if (SystemClock.uptimeMillis() > deadline) {
            failure = "本机服务器启动超时";
            break;
          }
          try {
            Thread.sleep(200L);
          } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return;
          }
        }
      } catch (Throwable error) {
        failure = "无法启动本机服务器：" + error.getClass().getSimpleName()
            + (error.getMessage() == null ? "" : "（" + error.getMessage() + "）");
      }
      if (port <= 0) {
        // A null failure means the user navigated away while we were waiting.
        if (failure == null || token != localStartToken) return;
        final String message = failure;
        runOnUiThread(() -> {
          if (token == localStartToken && !isFinishing() && !isDestroyed()) showLocalStartFailure(message);
        });
        return;
      }
      final int boundPort = port;
      runOnUiThread(() -> {
        if (token != localStartToken || isFinishing() || isDestroyed()) return;
        localUrl = "http://127.0.0.1:" + boundPort + "/";
        startGame(localUrl);
      });
    });
  }

  private void showLocalStartFailure(String message) {
    localStartToken++;
    String log = NodeRuntime.tailLog(this);
    showConnectScreen();
    StringBuilder detail = new StringBuilder(message);
    if (!log.isEmpty()) {
      if (log.length() > 900) log = log.substring(log.length() - 900);
      detail.append("\n\n").append(log);
    } else {
      detail.append("\n未生成服务器日志。请重试，或手动连接电脑/其他手机的 RIFT 服务器。");
    }
    if (localLobbyButton != null) localLobbyButton.setText("重试启动手机本机服务器");
    setStatus(detail.toString(), COLOR_CORAL_HI);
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
    boolean local = url != null && url.startsWith("http://127.0.0.1:");
    loadingText.setText(local ? "正在打开手机本机大厅…" : "正在连接服务器…");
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
    if (localLobbyButton != null) localLobbyButton.setText("进入手机本机大厅（手机自开服）");
    setConnectButtonsEnabled(true);
    setStatus("", COLOR_SOFT);
    applyConnectSystemBars();
  }

  private void handleConnectionFailure() {
    if (currentUrl == null || webView == null || webView.getVisibility() != View.VISIBLE) return;
    final boolean local = currentUrl.startsWith("http://127.0.0.1:");
    final String failedUrl = currentUrl;
    currentUrl = null;
    webView.stopLoading();
    webView.setVisibility(View.GONE);
    webView.loadUrl("about:blank");
    loadingLayer.setVisibility(View.GONE);
    connectLayer.setVisibility(View.VISIBLE);
    setConnectButtonsEnabled(true);
    if (local) {
      String log = NodeRuntime.tailLog(this);
      StringBuilder message = new StringBuilder("本机大厅加载失败：无法访问 ").append(failedUrl)
          .append("。内置服务器可能已退出，可点上方按钮重试。");
      if (!log.isEmpty()) {
        if (log.length() > 500) log = log.substring(log.length() - 500);
        message.append("\n\n").append(log);
      }
      if (localLobbyButton != null) localLobbyButton.setText("重试启动手机本机服务器");
      setStatus(message.toString(), COLOR_CORAL_HI);
    } else {
      setStatus("连接失败：无法访问服务器。请检查地址和端口、手机与对方是否在同一 Wi-Fi、对方 RIFT 是否已启动，以及电脑防火墙是否允许 node.exe 访问专用网络（TCP 端口与 UDP 42858）。", COLOR_CORAL_HI);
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
        // Return to a healthy local lobby; if there is none, let Back exit
        // normally instead of trapping the user on the manual page.
        if (localUrl != null && !NodeRuntime.hasExited()) startGame(localUrl);
        else super.onBackPressed();
      } else {
        super.onBackPressed();
      }
      return;
    }
    if (loadingLayer.getVisibility() == View.VISIBLE) {
      showConnectScreen();
      return;
    }
    final String[] actions = { "继续游戏", "返回手机本机大厅", "手动连接其他服务器", "退出应用" };
    new AlertDialog.Builder(this)
        .setTitle("离开当前页面？")
        .setItems(actions, (dialog, which) -> {
          if (which == 1) {
            if (localUrl != null && !NodeRuntime.hasExited()) {
              startGame(localUrl);
            } else {
              startLocalServer();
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
