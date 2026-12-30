// RIFT / 裂境 installer and updater.
//
// A per-user installer (no administrator required by default): extracts the
// embedded payload (RIFT.exe launcher, runtime\node.exe, app\, webview2\,
// version.json, README.txt, RIFT-Uninstall.exe) into the install folder,
// creates desktop / Start Menu shortcuts named "RIFT 启动器" and registers
// uninstall information under HKCU. Running a newer RIFT-Setup over an
// existing installation upgrades it in place while accounts, friends, phone
// bindings (%LOCALAPPDATA%\RIFT\data) and the WebView2 login state are kept.
//
// Silent usage (for automated updates):
//   RIFT-Setup-<ver>.exe /S [/D=C:\path\to\RIFT] [/LAUNCH]
// Interactive usage: just double-click the installer.
// Exit codes: 0 success, 1 failure.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

namespace RiftSetup
{
    internal static class Program
    {
        internal const string Version = "__VERSION__";
        internal const string BuildId = "__BUILD_ID__";
        private const string ResourceName = "payload.zip";
        private const string ProductName = "RIFT / 裂境";
        private const string RegRoot = @"Software\RIFT";
        private const string RegUninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\RIFT";
        private const string UninstallerExe = "RIFT-Uninstall.exe";
        private const string LauncherExe = "RIFT.exe";
        private static readonly object logLock = new object();

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = HasArg(args, "/S") || HasArg(args, "--silent");
            bool launch = HasArg(args, "/LAUNCH") || HasArg(args, "--launch");
            // Silent installs behave like the default interactive install
            // (desktop shortcut ON) unless /NODESKTOP is given.
            bool desktopShortcut = !(HasArg(args, "/NODESKTOP") || HasArg(args, "--no-desktop"));
            string explicitDir = GetDirArg(args);
            string existingDir = ReadInstallDir();
            string targetDir = !string.IsNullOrEmpty(explicitDir)
                ? explicitDir
                : (!string.IsNullOrEmpty(existingDir) ? existingDir : DefaultInstallDir());
            try
            {
                targetDir = NormalizeDir(targetDir);
            }
            catch (Exception ex)
            {
                Log("Invalid directory: " + ex.Message);
                if (!silent)
                    MessageBox.Show("安装路径无效：\n\n" + ex.Message, ProductName + " 安装程序",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            string existingVersion = ReadInstalledVersion(targetDir);

            if (silent)
            {
                try
                {
                    Install(targetDir, true, desktopShortcut);
                    Log("SILENT INSTALL OK: " + Version + " target=" + targetDir + " previous=" + (existingVersion ?? "none"));
                    if (launch) StartLauncher(targetDir);
                    return 0;
                }
                catch (Exception ex)
                {
                    Log("SILENT INSTALL FAIL: " + ex);
                    return 1;
                }
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            using (InstallForm form = new InstallForm(targetDir, existingVersion, explicitDir != null))
            {
                Application.Run(form);
                return form.ExitCode;
            }
        }

        private static bool HasArg(string[] args, string name)
        {
            for (int i = 0; i < args.Length; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        private static string GetDirArg(string[] args)
        {
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i].StartsWith("/D=", StringComparison.OrdinalIgnoreCase)) return args[i].Substring(3).Trim('"');
                if (args[i].StartsWith("--dir=", StringComparison.OrdinalIgnoreCase)) return args[i].Substring(6).Trim('"');
                if ((string.Equals(args[i], "/D", StringComparison.OrdinalIgnoreCase) || string.Equals(args[i], "--dir", StringComparison.OrdinalIgnoreCase))
                    && i + 1 < args.Length) return args[i + 1].Trim('"');
            }
            return null;
        }

        private static string DefaultInstallDir()
        {
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "RIFT");
        }

        internal static string NormalizeDir(string dir)
        {
            if (string.IsNullOrWhiteSpace(dir)) throw new Exception("安装路径不能为空。");
            dir = dir.Trim().Trim('"');
            string full = Path.GetFullPath(dir);
            if (full.Length > 3) full = full.TrimEnd('\\', '/');
            return full;
        }

        private static void ValidateInstallDir(string full)
        {
            string root = Path.GetPathRoot(full);
            if (root != null && string.Equals(full.TrimEnd('\\'), root.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase))
                throw new Exception("不能把 RIFT 安装到磁盘根目录。");
            string win = Environment.GetFolderPath(Environment.SpecialFolder.Windows).TrimEnd('\\');
            if (string.Equals(full, win, StringComparison.OrdinalIgnoreCase) || full.StartsWith(win + "\\", StringComparison.OrdinalIgnoreCase))
                throw new Exception("不能安装到 Windows 系统目录。");
            string progFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles).TrimEnd('\\');
            string progFiles86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86).TrimEnd('\\');
            if (full.StartsWith(progFiles + "\\", StringComparison.OrdinalIgnoreCase)
                || full.StartsWith(progFiles86 + "\\", StringComparison.OrdinalIgnoreCase))
                throw new Exception("此安装包按当前用户安装，请勿选择 Program Files；请使用默认目录或其他可写目录。");
            string dataRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RIFT").TrimEnd('\\');
            if (string.Equals(full, dataRoot, StringComparison.OrdinalIgnoreCase) || full.StartsWith(dataRoot + "\\", StringComparison.OrdinalIgnoreCase))
                throw new Exception("安装目录不能位于 %LOCALAPPDATA%\\RIFT 内（该目录保存账号数据、日志和浏览器配置）。");
        }

        private static string ReadInstallDir()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegRoot))
                {
                    if (key != null)
                    {
                        string dir = key.GetValue("InstallDir") as string;
                        if (!string.IsNullOrEmpty(dir)) return dir;
                    }
                }
            }
            catch { }
            return null;
        }

        internal static string ReadInstalledVersion(string dir)
        {
            try
            {
                string file = Path.Combine(dir, "version.json");
                if (File.Exists(file))
                {
                    string text = File.ReadAllText(file, Encoding.UTF8);
                    Match match = Regex.Match(text, "\"version\"\\s*:\\s*\"([^\"]+)\"");
                    if (match.Success) return match.Groups[1].Value;
                }
            }
            catch { }
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegRoot))
                {
                    if (key != null)
                    {
                        string regDir = key.GetValue("InstallDir") as string;
                        string regVer = key.GetValue("Version") as string;
                        if (regVer != null && regDir != null
                            && string.Equals(NormalizeDir(regDir), NormalizeDir(dir), StringComparison.OrdinalIgnoreCase))
                            return regVer;
                    }
                }
            }
            catch { }
            return null;
        }

        internal static void Log(string message)
        {
            try
            {
                string dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RIFT", "logs");
                Directory.CreateDirectory(dir);
                lock (logLock)
                {
                    File.AppendAllText(Path.Combine(dir, "setup.log"),
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " [setup " + Version + "] " + message + Environment.NewLine,
                        new UTF8Encoding(false));
                }
            }
            catch { }
        }

        private static List<Process> FindRunning(string targetDir)
        {
            List<Process> result = new List<Process>();
            string exe;
            try { exe = Path.Combine(targetDir, LauncherExe); } catch { return result; }
            foreach (Process p in Process.GetProcessesByName("RIFT"))
            {
                try
                {
                    string path = p.MainModule.FileName;
                    if (string.Equals(Path.GetFullPath(path), exe, StringComparison.OrdinalIgnoreCase)) result.Add(p);
                }
                catch { }
            }
            return result;
        }

        private static void StopRunning(string targetDir, bool silent)
        {
            while (true)
            {
                List<Process> running = FindRunning(targetDir);
                if (running.Count == 0) return;
                if (!silent)
                {
                    DialogResult result = MessageBox.Show(
                        "RIFT 正在运行。\n\n请先关闭 RIFT 游戏窗口，然后点击“重试”继续安装 / 更新。\n点击“取消”将中止安装。",
                        ProductName + " 安装程序", MessageBoxButtons.RetryCancel, MessageBoxIcon.Information);
                    if (result != DialogResult.Retry) throw new Exception("安装已取消：RIFT 正在运行。");
                    continue;
                }
                foreach (Process p in running)
                {
                    try { if (!p.HasExited) p.CloseMainWindow(); } catch { }
                }
                Stopwatch watch = Stopwatch.StartNew();
                while (watch.ElapsedMilliseconds < 6000)
                {
                    if (FindRunning(targetDir).Count == 0) { Thread.Sleep(500); return; }
                    Thread.Sleep(200);
                }
                foreach (Process p in FindRunning(targetDir))
                {
                    try { if (!p.HasExited) p.Kill(); } catch { }
                }
                Thread.Sleep(800);
                if (FindRunning(targetDir).Count == 0) return;
                throw new Exception("无法关闭正在运行的 RIFT，请手动关闭后重试。");
            }
        }

        private static void TryDeleteDir(string dir)
        {
            for (int attempt = 0; attempt < 4; attempt++)
            {
                try
                {
                    if (!Directory.Exists(dir)) return;
                    Directory.Delete(dir, true);
                    return;
                }
                catch { Thread.Sleep(250); }
            }
        }

        /// <summary>
        /// Installs or upgrades RIFT into targetDir. The old program folder is
        /// moved aside, the new files are moved in, then shortcuts/registry are
        /// updated. User account data lives outside the install folder and is
        /// never touched by this method.
        /// </summary>
        internal static void Install(string targetDir, bool silent, bool desktopShortcut)
        {
            targetDir = NormalizeDir(targetDir);
            ValidateInstallDir(targetDir);
            StopRunning(targetDir, silent);

            string parent = Path.GetDirectoryName(targetDir);
            if (string.IsNullOrEmpty(parent)) throw new Exception("无效的安装目录。");
            Directory.CreateDirectory(parent);

            string id = Guid.NewGuid().ToString("N").Substring(0, 8);
            string staging = targetDir + ".new-" + id;
            string backup = targetDir + ".old-" + id;
            string tempZip = Path.Combine(Path.GetTempPath(), "RIFT-Setup-" + id + ".zip");
            bool movedOld = false;
            try
            {
                Directory.CreateDirectory(staging);
                using (Stream resource = Assembly.GetExecutingAssembly().GetManifestResourceStream(ResourceName))
                {
                    if (resource == null) throw new Exception("安装包缺少内嵌程序数据。");
                    using (FileStream file = File.Create(tempZip)) resource.CopyTo(file);
                }
                ZipFile.ExtractToDirectory(tempZip, staging);
                foreach (string needed in new string[] { LauncherExe, UninstallerExe, @"runtime\node.exe", @"app\server\index.js", @"app\public\index.html", "version.json" })
                {
                    if (!File.Exists(Path.Combine(staging, needed)))
                        throw new Exception("安装包内容不完整，缺少 " + needed + "。");
                }

                if (Directory.Exists(targetDir))
                {
                    Directory.Move(targetDir, backup);
                    movedOld = true;
                }
                try
                {
                    Directory.Move(staging, targetDir);
                }
                catch
                {
                    if (movedOld && Directory.Exists(backup) && !Directory.Exists(targetDir))
                    {
                        try { Directory.Move(backup, targetDir); movedOld = false; } catch { }
                    }
                    throw;
                }

                CreateShortcuts(targetDir, desktopShortcut);
                WriteRegistry(targetDir);
                Log("Installed " + Version + " (" + BuildId + ") to " + targetDir + " (desktopShortcut=" + desktopShortcut + ")");
            }
            finally
            {
                try { if (File.Exists(tempZip)) File.Delete(tempZip); } catch { }
                if (Directory.Exists(staging)) TryDeleteDir(staging);
                if (movedOld && Directory.Exists(backup) && Directory.Exists(targetDir)) TryDeleteDir(backup);
            }
        }

        private static void CreateShortcuts(string targetDir, bool desktopShortcut)
        {
            string exe = Path.Combine(targetDir, LauncherExe);
            string uninstaller = Path.Combine(targetDir, UninstallerExe);
            string startFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "RIFT 裂境");
            Directory.CreateDirectory(startFolder);
            CreateShortcut(Path.Combine(startFolder, "RIFT 启动器.lnk"), exe, targetDir, "RIFT / 裂境 启动器", exe + ",0");
            CreateShortcut(Path.Combine(startFolder, "卸载 RIFT.lnk"), uninstaller, targetDir, "卸载 RIFT / 裂境", exe + ",0");
            if (desktopShortcut)
            {
                string desktop = Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                CreateShortcut(Path.Combine(desktop, "RIFT 启动器.lnk"), exe, targetDir, "RIFT / 裂境 启动器", exe + ",0");
            }
        }

        private static void CreateShortcut(string lnkPath, string target, string workingDir, string description, string iconLocation)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) throw new Exception("无法创建快捷方式：系统缺少 WScript.Shell。");
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic shortcut = shell.CreateShortcut(lnkPath);
            shortcut.TargetPath = target;
            shortcut.WorkingDirectory = workingDir;
            shortcut.Description = description;
            shortcut.IconLocation = iconLocation;
            shortcut.WindowStyle = 1;
            shortcut.Save();
        }

        private static long GetDirSize(string dir)
        {
            long total = 0;
            try
            {
                foreach (string file in Directory.GetFiles(dir, "*", SearchOption.AllDirectories))
                {
                    try { total += new FileInfo(file).Length; } catch { }
                }
            }
            catch { }
            return total;
        }

        private static void WriteRegistry(string targetDir)
        {
            string exe = Path.Combine(targetDir, LauncherExe);
            string uninstaller = Path.Combine(targetDir, UninstallerExe);
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RegRoot))
            {
                key.SetValue("InstallDir", targetDir, RegistryValueKind.String);
                key.SetValue("Version", Version, RegistryValueKind.String);
                key.SetValue("BuildId", BuildId, RegistryValueKind.String);
                key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"), RegistryValueKind.String);
            }
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(RegUninstall))
            {
                key.SetValue("DisplayName", ProductName, RegistryValueKind.String);
                key.SetValue("DisplayVersion", Version, RegistryValueKind.String);
                key.SetValue("Publisher", "RIFT", RegistryValueKind.String);
                key.SetValue("InstallLocation", targetDir, RegistryValueKind.String);
                key.SetValue("DisplayIcon", exe + ",0", RegistryValueKind.String);
                key.SetValue("UninstallString", "\"" + uninstaller + "\"", RegistryValueKind.String);
                key.SetValue("QuietUninstallString", "\"" + uninstaller + "\" /S", RegistryValueKind.String);
                key.SetValue("InstallDate", DateTime.Now.ToString("yyyyMMdd"), RegistryValueKind.String);
                key.SetValue("EstimatedSize", (int)Math.Min(int.MaxValue, GetDirSize(targetDir) / 1024), RegistryValueKind.DWord);
                key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
            }
        }

        internal static void StartLauncher(string targetDir)
        {
            string exe = Path.Combine(targetDir, LauncherExe);
            if (!File.Exists(exe)) throw new Exception("找不到启动器：" + exe);
            ProcessStartInfo psi = new ProcessStartInfo(exe);
            psi.WorkingDirectory = targetDir;
            psi.UseShellExecute = true;
            Process.Start(psi);
        }
    }

    internal sealed class InstallForm : Form
    {
        private readonly TextBox dirBox;
        private readonly Button browseButton;
        private readonly CheckBox desktopBox;
        private readonly CheckBox launchBox;
        private readonly Button installButton;
        private readonly Button closeButton;
        private readonly ProgressBar progress;
        private readonly Label statusLabel;
        private readonly Label infoLabel;
        private readonly bool existingInstall;
        private readonly bool allowBrowse;
        private bool installing;

        public int ExitCode { get; private set; }

        public InstallForm(string targetDir, string existingVersion, bool explicitDir)
        {
            existingInstall = !string.IsNullOrEmpty(existingVersion);
            allowBrowse = !existingInstall || explicitDir;
            ExitCode = 0;
            try { this.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            Text = "RIFT / 裂境 安装程序 " + Program.Version;
            Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular, GraphicsUnit.Point);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(640, 430);
            BackColor = Color.FromArgb(246, 248, 251);
            AutoScaleMode = AutoScaleMode.Dpi;

            Label header = new Label();
            header.Text = "RIFT / 裂境 安装程序";
            header.Font = new Font("Microsoft YaHei UI", 20F, FontStyle.Bold, GraphicsUnit.Point);
            header.ForeColor = Color.FromArgb(18, 28, 44);
            header.AutoSize = true;
            header.Location = new Point(24, 18);
            Controls.Add(header);

            Label sub = new Label();
            sub.Text = "版本 " + Program.Version + " · Windows x64 桌面版 · 支持覆盖升级，保留账号数据";
            sub.ForeColor = Color.FromArgb(95, 105, 120);
            sub.AutoSize = true;
            sub.Location = new Point(27, 62);
            Controls.Add(sub);

            infoLabel = new Label();
            infoLabel.AutoSize = false;
            infoLabel.Location = new Point(26, 98);
            infoLabel.Size = new Size(588, 42);
            infoLabel.ForeColor = Color.FromArgb(40, 55, 75);
            if (existingInstall)
                infoLabel.Text = "检测到已安装版本 " + existingVersion + "，将升级到 " + Program.Version + "。\n账号、好友与手机号数据会保留。";
            else
                infoLabel.Text = "将此版本安装到下面的目录。\n如果目录中已有 RIFT，将替换程序文件（账号数据不受影响）。";
            Controls.Add(infoLabel);

            Label dirLabel = new Label();
            dirLabel.Text = "安装位置";
            dirLabel.AutoSize = true;
            dirLabel.Location = new Point(26, 152);
            Controls.Add(dirLabel);

            dirBox = new TextBox();
            dirBox.Location = new Point(26, 174);
            dirBox.Size = new Size(504, 26);
            dirBox.Text = targetDir;
            dirBox.ReadOnly = !allowBrowse;
            Controls.Add(dirBox);

            browseButton = new Button();
            browseButton.Text = "浏览…";
            browseButton.Location = new Point(538, 172);
            browseButton.Size = new Size(76, 28);
            browseButton.Enabled = allowBrowse;
            browseButton.Click += delegate
            {
                using (FolderBrowserDialog dialog = new FolderBrowserDialog())
                {
                    dialog.Description = "选择 RIFT 安装目录";
                    dialog.ShowNewFolderButton = true;
                    if (Directory.Exists(dirBox.Text)) dialog.SelectedPath = dirBox.Text;
                    if (dialog.ShowDialog(this) == DialogResult.OK && dialog.SelectedPath.Length > 0)
                        dirBox.Text = dialog.SelectedPath;
                }
            };
            Controls.Add(browseButton);

            desktopBox = new CheckBox();
            desktopBox.Text = "创建桌面快捷方式「RIFT 启动器」";
            desktopBox.AutoSize = true;
            desktopBox.Checked = true;
            desktopBox.Location = new Point(26, 210);
            Controls.Add(desktopBox);

            launchBox = new CheckBox();
            launchBox.Text = "安装完成后启动 RIFT";
            launchBox.AutoSize = true;
            launchBox.Checked = true;
            launchBox.Location = new Point(26, 236);
            Controls.Add(launchBox);

            Label note = new Label();
            note.AutoSize = false;
            note.Location = new Point(26, 266);
            note.Size = new Size(588, 34);
            note.ForeColor = Color.FromArgb(120, 130, 145);
            note.Text = "账号、好友与手机号数据保存在 %LOCALAPPDATA%\\RIFT\\data，升级或重新安装不会删除。\n静默安装：RIFT-Setup-" + Program.Version + ".exe /S [/D=安装目录] [/LAUNCH]";
            Controls.Add(note);

            progress = new ProgressBar();
            progress.Location = new Point(26, 306);
            progress.Size = new Size(588, 16);
            progress.Minimum = 0;
            progress.Maximum = 100;
            progress.Style = ProgressBarStyle.Continuous;
            Controls.Add(progress);

            statusLabel = new Label();
            statusLabel.Text = "准备就绪";
            statusLabel.AutoSize = false;
            statusLabel.Location = new Point(26, 330);
            statusLabel.Size = new Size(588, 22);
            statusLabel.ForeColor = Color.FromArgb(90, 100, 115);
            Controls.Add(statusLabel);

            installButton = new Button();
            installButton.Text = existingInstall ? "升级 / 重新安装" : "安装";
            installButton.Location = new Point(26, 368);
            installButton.Size = new Size(160, 40);
            installButton.BackColor = Color.FromArgb(28, 110, 220);
            installButton.ForeColor = Color.White;
            installButton.FlatStyle = FlatStyle.Flat;
            installButton.FlatAppearance.BorderSize = 0;
            installButton.Click += OnInstallClick;
            Controls.Add(installButton);

            closeButton = new Button();
            closeButton.Text = "取消";
            closeButton.Location = new Point(520, 368);
            closeButton.Size = new Size(94, 40);
            closeButton.Click += delegate { if (!installing) Close(); };
            Controls.Add(closeButton);

            AcceptButton = installButton;
            CancelButton = closeButton;
            FormClosing += delegate(object s, FormClosingEventArgs e) { if (installing) e.Cancel = true; };
        }

        private void SetBusy(bool busy)
        {
            dirBox.Enabled = !busy && allowBrowse;
            browseButton.Enabled = !busy && allowBrowse;
            desktopBox.Enabled = !busy;
            launchBox.Enabled = !busy;
            installButton.Enabled = !busy;
            closeButton.Enabled = !busy;
            UseWaitCursor = busy;
        }

        private void OnInstallClick(object sender, EventArgs e)
        {
            if (installing) return;
            string targetDir;
            try
            {
                targetDir = Program.NormalizeDir(dirBox.Text);
            }
            catch (Exception ex)
            {
                MessageBox.Show(this, "安装路径无效：\n\n" + ex.Message, "RIFT / 裂境 安装程序",
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            dirBox.Text = targetDir;
            installing = true;
            SetBusy(true);
            progress.Value = 10;
            statusLabel.Text = existingInstall ? "正在升级…" : "正在安装…";
            Application.DoEvents();
            try
            {
                Program.Install(targetDir, false, desktopBox.Checked);
                progress.Value = 100;
                statusLabel.Text = "安装完成";
                installing = false;
                SetBusy(false);
                MessageBox.Show(this, "安装完成！\n\nRIFT " + Program.Version + "\n位置：" + targetDir
                    + (desktopBox.Checked ? "\n桌面快捷方式：RIFT 启动器" : ""),
                    "RIFT / 裂境 安装程序", MessageBoxButtons.OK, MessageBoxIcon.Information);
                if (launchBox.Checked)
                {
                    try { Program.StartLauncher(targetDir); }
                    catch (Exception ex)
                    {
                        MessageBox.Show(this, "无法启动 RIFT：\n\n" + ex.Message, "RIFT / 裂境 安装程序",
                            MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    }
                }
                Close();
            }
            catch (Exception ex)
            {
                installing = false;
                progress.Value = 0;
                statusLabel.Text = "安装失败";
                SetBusy(false);
                MessageBox.Show(this, "安装失败：\n\n" + ex.Message, "RIFT / 裂境 安装程序",
                    MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }
}
