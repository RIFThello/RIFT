// RIFT / 裂境 Windows desktop launcher.
//
// A single-file WinForms app: the embedded payload contains a portable Node.js
// runtime, the complete RIFT server/client and the WebView2 SDK assemblies.
// On first launch it extracts to %LOCALAPPDATA%\RIFT\runtime\<BuildId>, starts
// the server on a free port (LAN enabled by default), waits for /healthz and
// shows the game in a native maximized window with an embedded WebView2
// control - no external browser window is opened. Accounts/friends are
// persisted in %LOCALAPPDATA%\RIFT\data\accounts.json and are never bundled
// into the executable or overwritten on updates.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace RiftLauncher
{
    internal static class Program
    {
        internal const string BuildId = "__BUILD_ID__";
        internal const string ResourceName = "payload.zip";
        internal static readonly string BaseDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RIFT");

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibrary(string lpFileName);

        [STAThread]
        private static int Main(string[] args)
        {
            string dataDir = GetOption(args, "--data-dir");
            if (dataDir == null) dataDir = Path.Combine(BaseDir, "data");
            dataDir = Path.GetFullPath(dataDir);
            int preferredPort = 3000;
            string portArg = GetOption(args, "--port");
            int parsed;
            if (portArg != null && int.TryParse(portArg, out parsed) && parsed > 0 && parsed < 65535) preferredPort = parsed;
            bool noOpen = HasFlag(args, "--no-open");
            // LAN play is the default: bind 0.0.0.0 so friends on the same
            // network can join. --local (or --no-lan) restricts to this PC.
            bool lan = !(HasFlag(args, "--local") || HasFlag(args, "--no-lan"));
            bool useBrowser = HasFlag(args, "--browser");
            bool windowed = HasFlag(args, "--windowed");

            if (HasFlag(args, "--smoke")) return RunSmoke(dataDir, preferredPort, lan);

            bool createdNew;
            using (Mutex mutex = new Mutex(true, @"Local\RIFTLauncher", out createdNew))
            {
                if (!createdNew)
                {
                    ActivateExisting();
                    return 0;
                }
                try
                {
                    SetProcessDPIAware();
                    ServerHost host = new ServerHost(dataDir);
                    // Extract before creating any form so the WebView2 assemblies
                    // are available to the assembly resolver below.
                    host.EnsureExtracted();
                    PrepareWebView2();

                    Application.EnableVisualStyles();
                    Application.SetCompatibleTextRenderingDefault(false);
                    // --no-open keeps a small server-info window; --browser opens
                    // the old external app window. The default is the embedded
                    // native game window (no browser window at all).
                    if (noOpen || useBrowser)
                        Application.Run(new MainForm(host, dataDir, preferredPort, noOpen, lan, useBrowser, windowed));
                    else
                        Application.Run(new GameForm(host, preferredPort, lan, windowed, dataDir));
                    host.Dispose();
                    return 0;
                }
                catch (Exception ex)
                {
                    MessageBox.Show("RIFT 启动失败：\n\n" + ex.Message, "RIFT / 裂境",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }
        }

        private static void ActivateExisting()
        {
            // Bring the already-running RIFT window to the front.
            string[] titles = new string[]
            {
                "RIFT / 裂境",
                "RIFT / 裂境 · 服务器运行中",
                "RIFT / 裂境 · 本地服务器"
            };
            for (int i = 0; i < titles.Length; i++)
            {
                IntPtr handle = FindWindow(null, titles[i]);
                if (handle == IntPtr.Zero) continue;
                ShowWindow(handle, 9); // SW_RESTORE
                SetForegroundWindow(handle);
                return;
            }
        }

        private static string GetOption(string[] args, string name)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == name && i + 1 < args.Length) return args[i + 1];
                if (args[i].StartsWith(name + "=")) return args[i].Substring(name.Length + 1);
            }
            return null;
        }

        private static bool HasFlag(string[] args, string name)
        {
            for (int i = 0; i < args.Length; i++) if (args[i] == name) return true;
            return false;
        }

        /// <summary>
        /// Registers the assembly resolver for the WebView2 SDK assemblies and
        /// pre-loads the native loader, both of which live in the extracted
        /// payload (app\webview2). Without this, single-file RIFT.exe could not
        /// find the managed/native WebView2 dependencies at runtime.
        /// </summary>
        private static void PrepareWebView2()
        {
            try
            {
                string dir = Path.Combine(BaseDir, "runtime", BuildId, "app", "webview2");
                string core = Path.Combine(dir, "Microsoft.Web.WebView2.Core.dll");
                string winforms = Path.Combine(dir, "Microsoft.Web.WebView2.WinForms.dll");
                string loader = Path.Combine(dir, "WebView2Loader.dll");
                if (!File.Exists(core) || !File.Exists(winforms) || !File.Exists(loader)) return;
                LoadLibrary(loader);
                AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs e)
                {
                    string simple;
                    try { simple = new AssemblyName(e.Name).Name; } catch { return null; }
                    string file = null;
                    if (simple == "Microsoft.Web.WebView2.Core") file = core;
                    else if (simple == "Microsoft.Web.WebView2.WinForms") file = winforms;
                    if (file != null && File.Exists(file)) return Assembly.LoadFrom(file);
                    return null;
                };
            }
            catch { }
        }

        internal static string FindLanIp()
        {
            try
            {
                foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    foreach (UnicastIPAddressInformation addr in ni.GetIPProperties().UnicastAddresses)
                    {
                        if (addr.Address.AddressFamily == AddressFamily.InterNetwork
                            && !IPAddress.IsLoopback(addr.Address))
                            return addr.Address.ToString();
                    }
                }
            }
            catch { }
            return null;
        }

        internal static void TryOpen(string url)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo(url);
                psi.UseShellExecute = true;
                Process.Start(psi);
            }
            catch (Exception ex)
            {
                MessageBox.Show("无法自动打开浏览器，请手动访问：\n" + url + "\n\n" + ex.Message,
                    "RIFT / 裂境", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        /// <summary>
        /// Fallback / --browser mode: opens the game as an app-like window or
        /// in the system default browser. The default launch path uses the
        /// embedded WebView2 window instead and never calls this.
        /// </summary>
        internal static void OpenGameWindow(string url, bool useDefaultBrowser, bool windowed)
        {
            if (useDefaultBrowser)
            {
                TryOpen(url);
                return;
            }
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string[] candidates = new string[]
            {
                Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(local, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(local, @"Microsoft\Edge\Application\msedge.exe")
            };
            for (int i = 0; i < candidates.Length; i++)
            {
                string browser = candidates[i];
                if (!File.Exists(browser)) continue;
                try
                {
                    string profileDir = Path.Combine(Program.BaseDir, "browser-profile", i < 3 ? "chrome" : "edge");
                    Directory.CreateDirectory(profileDir);
                    string arguments = "--app=\"" + url + "\" --user-data-dir=\"" + profileDir
                        + "\" --no-first-run --no-default-browser-check --disable-features=Translate";
                    arguments += windowed ? " --window-size=1440,900" : " --start-maximized";
                    ProcessStartInfo psi = new ProcessStartInfo(browser, arguments);
                    psi.UseShellExecute = false;
                    Process.Start(psi);
                    return;
                }
                catch { }
            }
            // No Chromium browser found or it failed: use the system default.
            TryOpen(url);
        }

        private static int RunSmoke(string dataDir, int preferredPort, bool lan)
        {
            string resultFile = Path.Combine(dataDir, "smoke-result.txt");
            try
            {
                Directory.CreateDirectory(dataDir);
                using (ServerHost host = new ServerHost(dataDir))
                {
                    host.EnsureExtracted();
                    host.Start(preferredPort, lan);
                    bool healthOk = host.WaitForHealth(25000);
                    string page = healthOk ? host.HttpGet("/") : null;
                    bool pageOk = page != null && page.IndexOf("btn-mode-team", StringComparison.Ordinal) >= 0;
                    File.WriteAllText(resultFile,
                        (healthOk && pageOk ? "OK " : "FAIL ") + host.Url + " lan=" + (lan ? "on" : "off") + Environment.NewLine + host.TailText());
                    host.Stop();
                    return (healthOk && pageOk) ? 0 : 1;
                }
            }
            catch (Exception ex)
            {
                try { File.WriteAllText(resultFile, "FAIL " + ex.ToString()); } catch { }
                return 1;
            }
        }
    }

    internal sealed class ServerHost : IDisposable
    {
        private readonly string dataDir;
        private readonly string runtimeDir;
        private readonly string appDir;
        private readonly string nodeExe;
        private string checkUrl;
        private Process process;
        private StreamWriter logWriter;
        private readonly object logLock = new object();
        private readonly Queue<string> tail = new Queue<string>();

        public string Url { get; private set; }
        // Explicit IPv4 loopback URL used for the embedded window and health checks.
        public string LocalUrl { get { return checkUrl; } }
        public string Port { get; private set; }
        public string DataDir { get { return dataDir; } }

        public ServerHost(string dataDir)
        {
            this.dataDir = dataDir;
            runtimeDir = Path.Combine(Program.BaseDir, "runtime", Program.BuildId);
            appDir = Path.Combine(runtimeDir, "app");
            nodeExe = Path.Combine(runtimeDir, "runtime", "node.exe");
            Url = "";
            checkUrl = "";
            Port = "";
        }

        public void EnsureExtracted()
        {
            if (Directory.Exists(appDir) && File.Exists(nodeExe)
                && File.Exists(Path.Combine(appDir, "server", "index.js"))) return;

            Directory.CreateDirectory(Path.Combine(Program.BaseDir, "runtime"));
            string tempDir = Path.Combine(Program.BaseDir, "runtime", ".extract-" + Guid.NewGuid().ToString("N"));
            string tempZip = tempDir + ".zip";
            Directory.CreateDirectory(tempDir);
            try
            {
                using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream(Program.ResourceName))
                {
                    if (resource == null) throw new Exception("安装包缺少内嵌资源");
                    using (FileStream file = File.Create(tempZip)) resource.CopyTo(file);
                }
                ZipFile.ExtractToDirectory(tempZip, tempDir);
                if (!File.Exists(Path.Combine(tempDir, "runtime", "node.exe"))
                    || !File.Exists(Path.Combine(tempDir, "app", "server", "index.js")))
                    throw new Exception("内嵌运行文件不完整");
                if (Directory.Exists(runtimeDir)) Directory.Delete(runtimeDir, true);
                Directory.Move(tempDir, runtimeDir);
            }
            finally
            {
                try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
                try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
            }
        }

        private void AppendLine(string line)
        {
            if (line == null) return;
            lock (logLock)
            {
                if (tail.Count >= 40) tail.Dequeue();
                tail.Enqueue(line);
                if (logWriter != null)
                {
                    try { logWriter.WriteLine(DateTime.Now.ToString("HH:mm:ss") + " " + line); } catch { }
                }
            }
        }

        public string TailText()
        {
            lock (logLock) return string.Join(Environment.NewLine, tail.ToArray());
        }

        private static bool IsFree(int port)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(IPAddress.Any, port);
                listener.Start();
                return true;
            }
            catch { return false; }
            finally { if (listener != null) { try { listener.Stop(); } catch { } } }
        }

        private static int PickPort(int preferred)
        {
            for (int port = preferred; port < preferred + 30 && port < 65535; port++)
                if (IsFree(port)) return port;
            throw new Exception("找不到可用端口（从 " + preferred + " 开始尝试了 30 个端口）");
        }

        public void Start(int preferredPort, bool lan)
        {
            Directory.CreateDirectory(dataDir);
            string logDir = Path.Combine(Program.BaseDir, "logs");
            Directory.CreateDirectory(logDir);
            string logFile = Path.Combine(logDir, "server.log");
            try
            {
                if (File.Exists(logFile) && new FileInfo(logFile).Length > 5L * 1024 * 1024)
                {
                    string old = logFile + ".old";
                    if (File.Exists(old)) File.Delete(old);
                    File.Move(logFile, old);
                }
            }
            catch { }
            logWriter = new StreamWriter(
                new FileStream(logFile, FileMode.Append, FileAccess.Write, FileShare.ReadWrite),
                new UTF8Encoding(false));
            logWriter.AutoFlush = true;

            int port = PickPort(preferredPort);
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = nodeExe;
            psi.Arguments = "server/index.js";
            psi.WorkingDirectory = appDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.EnvironmentVariables["PORT"] = port.ToString();
            psi.EnvironmentVariables["HOST"] = lan ? "0.0.0.0" : "127.0.0.1";
            psi.EnvironmentVariables["RIFT_ACCOUNT_FILE"] = Path.Combine(dataDir, "accounts.json");
            psi.EnvironmentVariables.Remove("NODE_OPTIONS");

            process = new Process();
            process.StartInfo = psi;
            process.EnableRaisingEvents = true;
            process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data != null) AppendLine(e.Data);
            };
            process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (e.Data != null) AppendLine("ERR " + e.Data);
            };
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            Url = "http://localhost:" + port + "/";
            // The launcher's own health checks must use IPv4 explicitly: on
            // Windows, "localhost" may resolve to ::1 first while the Node
            // server listens on IPv4 only, which makes HttpWebRequest time out.
            checkUrl = "http://127.0.0.1:" + port + "/";
            Port = port.ToString();
            try { File.WriteAllText(Path.Combine(Program.BaseDir, "port.txt"), Port); } catch { }
            AppendLine("RIFT launcher started: port=" + port + " host=" + (lan ? "0.0.0.0 (LAN)" : "127.0.0.1 (local)") + " data=" + dataDir);
        }

        public bool WaitForHealth(int timeoutMs)
        {
            Stopwatch watch = Stopwatch.StartNew();
            while (watch.ElapsedMilliseconds < timeoutMs)
            {
                if (process == null || process.HasExited) return false;
                try
                {
                    string body = HttpGet("/healthz");
                    if (body != null && body.IndexOf("\"name\":\"RIFT\"", StringComparison.Ordinal) >= 0) return true;
                }
                catch { }
                Thread.Sleep(200);
            }
            return false;
        }

        public string HttpGet(string path)
        {
            try
            {
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create(checkUrl + path.TrimStart('/'));
                request.Proxy = null;
                request.Timeout = 1500;
                request.ReadWriteTimeout = 1500;
                using (WebResponse response = request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch { return null; }
        }

        public void Stop()
        {
            Process current = process;
            process = null;
            if (current != null)
            {
                try { if (!current.HasExited) { current.Kill(); current.WaitForExit(3000); } } catch { }
                try { current.Dispose(); } catch { }
            }
            lock (logLock)
            {
                if (logWriter != null)
                {
                    try { logWriter.Dispose(); } catch { }
                    logWriter = null;
                }
            }
            try
            {
                string file = Path.Combine(Program.BaseDir, "port.txt");
                if (File.Exists(file) && Port.Length > 0 && File.ReadAllText(file).Trim() == Port) File.Delete(file);
            }
            catch { }
        }

        public void Dispose() { Stop(); }
    }

    /// <summary>
    /// Default RIFT window: a native WinForms window that hosts the game in an
    /// embedded WebView2 control. Double-clicking RIFT.exe opens this window
    /// directly - there is no external browser window, no tabs and no address bar.
    /// </summary>
    internal sealed class GameForm : Form
    {
        private readonly ServerHost host;
        private readonly int preferredPort;
        private readonly bool lan;
        private readonly bool windowed;
        private readonly string dataDir;
        private Panel splash;
        private Label splashTitle;
        private Label splashStatus;
        private Label splashLan;
        private Label splashNote;
        private WebView2 webView;
        private FormBorderStyle savedBorder = FormBorderStyle.Sizable;
        private FormWindowState savedState = FormWindowState.Normal;
        private bool fullScreen;

        public GameForm(ServerHost host, int preferredPort, bool lan, bool windowed, string dataDir)
        {
            this.host = host;
            this.preferredPort = preferredPort;
            this.lan = lan;
            this.windowed = windowed;
            this.dataDir = dataDir;

            Text = "RIFT / 裂境";
            try { this.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            BackColor = Color.FromArgb(7, 9, 14);
            ForeColor = Color.FromArgb(240, 244, 250);
            StartPosition = FormStartPosition.CenterScreen;
            MinimumSize = new Size(1024, 640);
            AutoScaleMode = AutoScaleMode.Dpi;
            if (windowed)
            {
                ClientSize = new Size(1440, 900);
                StartPosition = FormStartPosition.CenterScreen;
            }
            else
            {
                WindowState = FormWindowState.Maximized;
            }

            BuildSplash();
            Shown += OnShownAsync;
            FormClosing += OnFormClosing;
        }

        private void BuildSplash()
        {
            splash = new Panel();
            splash.Dock = DockStyle.Fill;
            splash.BackColor = Color.FromArgb(7, 9, 14);

            TableLayoutPanel layout = new TableLayoutPanel();
            layout.Dock = DockStyle.Fill;
            layout.BackColor = Color.FromArgb(7, 9, 14);
            layout.ColumnCount = 1;
            layout.RowCount = 6;
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100F));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 38F));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 62F));

            splashTitle = new Label();
            splashTitle.Text = "RIFT / 裂境";
            splashTitle.ForeColor = Color.FromArgb(244, 247, 252);
            splashTitle.Font = new Font("Microsoft YaHei UI", 38F, FontStyle.Bold, GraphicsUnit.Point);
            splashTitle.AutoSize = true;
            splashTitle.Anchor = AnchorStyles.None;
            splashTitle.Margin = new Padding(0, 0, 0, 14);
            layout.Controls.Add(splashTitle, 0, 1);

            splashStatus = new Label();
            splashStatus.Text = "正在启动游戏服务器…";
            splashStatus.ForeColor = Color.FromArgb(170, 178, 190);
            splashStatus.Font = new Font("Microsoft YaHei UI", 13F, FontStyle.Regular, GraphicsUnit.Point);
            splashStatus.AutoSize = true;
            splashStatus.Anchor = AnchorStyles.None;
            splashStatus.Margin = new Padding(0, 0, 0, 18);
            layout.Controls.Add(splashStatus, 0, 2);

            splashLan = new Label();
            splashLan.Text = "";
            splashLan.ForeColor = Color.FromArgb(120, 220, 255);
            splashLan.Font = new Font("Microsoft YaHei UI", 12F, FontStyle.Regular, GraphicsUnit.Point);
            splashLan.AutoSize = true;
            splashLan.Anchor = AnchorStyles.None;
            splashLan.Margin = new Padding(0, 0, 0, 16);
            layout.Controls.Add(splashLan, 0, 3);

            splashNote = new Label();
            splashNote.Text = "内嵌游戏窗口 · 关闭窗口即停止服务器";
            splashNote.ForeColor = Color.FromArgb(110, 118, 130);
            splashNote.Font = new Font("Microsoft YaHei UI", 10F, FontStyle.Regular, GraphicsUnit.Point);
            splashNote.AutoSize = true;
            splashNote.Anchor = AnchorStyles.None;
            layout.Controls.Add(splashNote, 0, 4);

            splash.Controls.Add(layout);
            Controls.Add(splash);
        }

        private async void OnShownAsync(object sender, EventArgs e)
        {
            await StartAsync();
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            try
            {
                if (webView != null)
                {
                    webView.Dispose();
                    webView = null;
                }
            }
            catch { }
            host.Dispose();
        }

        private async Task StartAsync()
        {
            try
            {
                // Start the embedded Node server and wait for /healthz off the UI thread.
                await Task.Run(delegate
                {
                    host.Start(preferredPort, lan);
                    if (!host.WaitForHealth(25000))
                        throw new Exception("游戏服务启动超时。\n\n" + host.TailText());
                });

                string page = host.HttpGet("/");
                if (page == null || page.IndexOf("btn-mode-team", StringComparison.Ordinal) < 0)
                    throw new Exception("游戏页面没有正确返回。\n\n" + host.TailText());

                string lanText;
                if (lan)
                {
                    string ip = Program.FindLanIp();
                    lanText = ip != null
                        ? "局域网地址   http://" + ip + ":" + host.Port + "/"
                        : "未能获取局域网 IP，请用 ipconfig 查看";
                }
                else
                {
                    lanText = "仅本机模式（--local）";
                }
                splashLan.Text = lanText;
                splashStatus.Text = "正在加载游戏画面…";

                try
                {
                    await InitWebViewAsync();
                }
                catch (Exception webEx)
                {
                    // WebView2 runtime missing or failed: fall back to the
                    // Edge/Chrome app window so the game is still playable.
                    try
                    {
                        if (webView != null)
                        {
                            Controls.Remove(webView);
                            webView.Dispose();
                            webView = null;
                        }
                    }
                    catch { }
                    MessageBox.Show(this,
                        "内嵌游戏窗口初始化失败：\n" + webEx.Message
                        + "\n\n将改用 Edge/Chrome 应用窗口打开游戏。\n请确认已安装 Microsoft Edge WebView2 Runtime（Windows 10/11 通常自带）。",
                        "RIFT / 裂境", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    Program.OpenGameWindow(host.Url, false, windowed);
                    WindowState = FormWindowState.Minimized;
                    Text = "RIFT / 裂境 · 服务器运行中";
                    splashStatus.Text = "游戏已在外部应用窗口打开。关闭此窗口将停止服务。";
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "RIFT 启动失败：\n\n" + ex.Message, "RIFT / 裂境",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }

        private async Task InitWebViewAsync()
        {
            string profileDir = Path.Combine(Program.BaseDir, "webview2-profile");
            Directory.CreateDirectory(profileDir);
            CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(null, profileDir, null);

            webView = new WebView2();
            webView.Dock = DockStyle.Fill;
            webView.DefaultBackgroundColor = Color.FromArgb(7, 9, 14);
            Controls.Add(webView);
            webView.BringToFront();
            await webView.EnsureCoreWebView2Async(environment);

            CoreWebView2 core = webView.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            // No F5 / Ctrl+P / Ctrl+F browser shortcuts: this is a game window.
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            core.Settings.IsBuiltInErrorPageEnabled = true;

            core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs e)
            {
                e.Handled = true;
                string uri = e.Uri ?? "";
                if ((uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase)
                        || uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                    && uri.IndexOf("127.0.0.1", StringComparison.Ordinal) < 0
                    && uri.IndexOf("localhost", StringComparison.OrdinalIgnoreCase) < 0)
                {
                    // External links open in the system browser; the game stays in-app.
                    Program.TryOpen(uri);
                }
            };

            core.ContainsFullScreenElementChanged += delegate(object sender, object e)
            {
                bool isFullScreen = core.ContainsFullScreenElement;
                if (isFullScreen && !fullScreen)
                {
                    fullScreen = true;
                    savedBorder = FormBorderStyle;
                    savedState = WindowState;
                    FormBorderStyle = FormBorderStyle.None;
                    WindowState = FormWindowState.Maximized;
                }
                else if (!isFullScreen && fullScreen)
                {
                    fullScreen = false;
                    FormBorderStyle = savedBorder;
                    WindowState = savedState;
                }
            };

            webView.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs e)
            {
                if (e.IsSuccess)
                {
                    splash.Visible = false;
                    try { webView.Focus(); } catch { }
                }
                else
                {
                    try
                    {
                        splash.Visible = true;
                        splash.BringToFront();
                        splashStatus.Text = "游戏页面加载失败（" + e.WebErrorStatus + "），请关闭后重新打开 RIFT。";
                    }
                    catch { }
                }
            };

            core.Navigate(host.LocalUrl);
        }
    }

    /// <summary>
    /// Small server-info window used by --no-open and the --browser fallback.
    /// </summary>
    internal sealed class MainForm : Form
    {
        private readonly ServerHost host;
        private readonly int preferredPort;
        private readonly bool noOpen;
        private readonly bool lan;
        private readonly bool useBrowser;
        private readonly bool windowed;
        private readonly string dataDir;
        private Label statusLabel;
        private LinkLabel linkLabel;
        private Label infoLabel;
        private Button openButton;

        public MainForm(ServerHost host, string dataDir, int preferredPort, bool noOpen, bool lan, bool useBrowser, bool windowed)
        {
            this.dataDir = dataDir;
            this.preferredPort = preferredPort;
            this.noOpen = noOpen;
            this.lan = lan;
            this.useBrowser = useBrowser;
            this.windowed = windowed;
            this.host = host;
            Text = "RIFT / 裂境 · 本地服务器";
            try { this.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            ClientSize = new Size(680, 322);
            StartPosition = FormStartPosition.CenterScreen;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = true;
            AutoScaleMode = AutoScaleMode.Dpi;
            Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular, GraphicsUnit.Point);

            Label title = new Label();
            title.Text = "RIFT / 裂境";
            title.Font = new Font("Microsoft YaHei UI", 19F, FontStyle.Bold, GraphicsUnit.Point);
            title.AutoSize = true;
            title.Location = new Point(24, 18);
            Controls.Add(title);

            Label sub = new Label();
            sub.Text = "3D 在线枪战 · 本地服务器";
            sub.ForeColor = Color.FromArgb(110, 110, 120);
            sub.AutoSize = true;
            sub.Location = new Point(27, 63);
            Controls.Add(sub);

            statusLabel = new Label();
            statusLabel.Text = "准备启动…";
            statusLabel.AutoSize = false;
            statusLabel.Location = new Point(26, 98);
            statusLabel.Size = new Size(628, 26);
            Controls.Add(statusLabel);

            linkLabel = new LinkLabel();
            linkLabel.Text = "";
            linkLabel.AutoSize = true;
            linkLabel.Location = new Point(26, 128);
            linkLabel.Font = new Font("Segoe UI", 12F, FontStyle.Regular, GraphicsUnit.Point);
            linkLabel.Enabled = false;
            linkLabel.LinkClicked += delegate { if (host.Url.Length > 0) Program.OpenGameWindow(host.Url, useBrowser, windowed); };
            Controls.Add(linkLabel);

            openButton = new Button();
            openButton.Text = "打开游戏";
            openButton.Location = new Point(26, 165);
            openButton.Size = new Size(118, 36);
            openButton.Enabled = false;
            openButton.Click += delegate { if (host.Url.Length > 0) Program.OpenGameWindow(host.Url, useBrowser, windowed); };
            Controls.Add(openButton);

            Button exitButton = new Button();
            exitButton.Text = "停止服务并退出";
            exitButton.Location = new Point(154, 165);
            exitButton.Size = new Size(150, 36);
            exitButton.Click += delegate { Close(); };
            Controls.Add(exitButton);

            infoLabel = new Label();
            infoLabel.AutoSize = false;
            infoLabel.Location = new Point(26, 216);
            infoLabel.Size = new Size(628, 38);
            infoLabel.ForeColor = Color.FromArgb(70, 70, 80);
            infoLabel.Text = "关闭这个窗口会停止 RIFT 服务。";
            Controls.Add(infoLabel);

            Label dataLabel = new Label();
            dataLabel.AutoSize = false;
            dataLabel.Location = new Point(26, 264);
            dataLabel.Size = new Size(628, 38);
            dataLabel.ForeColor = Color.FromArgb(120, 120, 130);
            dataLabel.Text = "账号与好友数据保存在本机：\n" + Path.Combine(dataDir, "accounts.json")
                + "\n首次启动需要把运行文件解压到本机，请稍候。";
            Controls.Add(dataLabel);

            Shown += delegate { StartServer(); };
            FormClosing += delegate { host.Dispose(); };
        }

        private void StartServer()
        {
            try
            {
                statusLabel.Text = "正在准备运行文件（首次启动需要几秒）…";
                Application.DoEvents();
                host.EnsureExtracted();
                statusLabel.Text = "正在启动 RIFT 服务…";
                Application.DoEvents();
                host.Start(preferredPort, lan);
                if (!host.WaitForHealth(25000))
                    throw new Exception("游戏服务启动超时。\n\n" + host.TailText());
                string page = host.HttpGet("/");
                if (page == null || page.IndexOf("btn-mode-team", StringComparison.Ordinal) < 0)
                    throw new Exception("游戏页面没有正确返回。\n\n" + host.TailText());

                linkLabel.Text = host.Url;
                linkLabel.Enabled = true;
                openButton.Enabled = true;
                if (noOpen)
                    statusLabel.Text = "RIFT 已启动 · 服务器运行中（--no-open）。关闭此窗口会停止服务。";
                else
                    statusLabel.Text = "RIFT 已启动 · 游戏窗口正在打开（未出现请点「打开游戏」）；关闭此窗口会停止服务。";
                string lanText = "";
                if (lan)
                {
                    string ip = Program.FindLanIp();
                    lanText = ip != null
                        ? "局域网地址：http://" + ip + ":" + host.Port + "/\n（朋友需在同一局域网；若被防火墙拦截请允许 Node.js 访问网络）"
                        : "未能获取本机局域网 IP，请用 ipconfig 查看。";
                }
                else
                {
                    lanText = "当前仅限本机游玩（--local）；去掉该参数即可允许局域网加入。";
                }
                infoLabel.Text = "本机地址：" + host.Url + "\n" + lanText;
                if (!noOpen) Program.OpenGameWindow(host.Url, useBrowser, windowed);
            }
            catch (Exception ex)
            {
                statusLabel.Text = "启动失败";
                MessageBox.Show(this, "RIFT 启动失败：\n\n" + ex.Message, "RIFT / 裂境",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
                Close();
            }
        }
    }
}
