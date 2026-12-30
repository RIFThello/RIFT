// RIFT / 裂境 uninstaller (installed by RIFT-Setup into the install folder).
//
// Removes the program folder, the desktop shortcut "RIFT 启动器.lnk", the
// Start Menu group and the HKCU uninstall registration. User accounts,
// friends and phone bindings in %LOCALAPPDATA%\RIFT\data are KEPT by default;
// tick the checkbox (or pass /PURGE) to delete them as well.
//
// Silent usage: RIFT-Uninstall.exe /S [/PURGE]

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

namespace RiftUninstall
{
    internal static class Program
    {
        internal const string Version = "__VERSION__";
        private const string RegRoot = @"Software\RIFT";
        private const string RegUninstall = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\RIFT";
        private const string LauncherExe = "RIFT.exe";

        [STAThread]
        private static int Main(string[] args)
        {
            bool silent = HasArg(args, "/S") || HasArg(args, "--silent");
            bool purge = HasArg(args, "/PURGE") || HasArg(args, "--purge");
            string installDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            string dataRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RIFT");
            bool registered = IsRegisteredInstall(installDir);

            if (!silent)
            {
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                using (UninstallForm form = new UninstallForm(installDir, registered, dataRoot))
                {
                    Application.Run(form);
                    if (!form.Confirmed) return 0;
                    purge = form.PurgeData;
                }
            }

            try
            {
                if (registered)
                {
                    RemoveShortcuts();
                    RemoveRegistry();
                }
                if (purge)
                {
                    // Remove only the per-user data root; the install folder is
                    // removed separately below (it may be anywhere on disk).
                    TryDeleteDir(dataRoot);
                }
                ScheduleDirectoryRemoval(installDir);
                return 0;
            }
            catch (Exception ex)
            {
                if (!silent)
                    MessageBox.Show("卸载失败：\n\n" + ex.Message, "RIFT / 裂境 卸载",
                        MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
        }

        private static bool HasArg(string[] args, string name)
        {
            for (int i = 0; i < args.Length; i++)
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return true;
            return false;
        }

        private static string Normalize(string dir)
        {
            string full = Path.GetFullPath(dir);
            if (full.Length > 3) full = full.TrimEnd('\\', '/');
            return full;
        }

        private static bool IsRegisteredInstall(string installDir)
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RegRoot))
                {
                    if (key == null) return false;
                    string dir = key.GetValue("InstallDir") as string;
                    if (string.IsNullOrEmpty(dir)) return false;
                    return string.Equals(Normalize(dir), Normalize(installDir), StringComparison.OrdinalIgnoreCase);
                }
            }
            catch { return false; }
        }

        private static void RemoveShortcuts()
        {
            try
            {
                string desktop = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "RIFT 启动器.lnk");
                if (File.Exists(desktop)) File.Delete(desktop);
            }
            catch { }
            try
            {
                string startFolder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "RIFT 裂境");
                if (Directory.Exists(startFolder)) Directory.Delete(startFolder, true);
            }
            catch { }
        }

        private static void RemoveRegistry()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(RegUninstall, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(RegRoot, false); } catch { }
        }

        private static void TryDeleteDir(string dir)
        {
            for (int attempt = 0; attempt < 3; attempt++)
            {
                try
                {
                    if (!Directory.Exists(dir)) return;
                    Directory.Delete(dir, true);
                    return;
                }
                catch { System.Threading.Thread.Sleep(250); }
            }
        }

        private static void ScheduleDirectoryRemoval(string dir)
        {
            if (!Directory.Exists(dir)) return;
            // The uninstaller executable lives inside dir and cannot delete
            // itself while running: let a hidden cmd wait briefly and then
            // remove the whole program folder after this process has exited.
            ProcessStartInfo psi = new ProcessStartInfo("cmd.exe",
                "/c ping 127.0.0.1 -n 4 >nul & rmdir /s /q \"" + dir + "\"");
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.WindowStyle = ProcessWindowStyle.Hidden;
            Process.Start(psi);
        }
    }

    internal sealed class UninstallForm : Form
    {
        private readonly CheckBox purgeBox;

        public bool Confirmed { get; private set; }
        public bool PurgeData { get { return purgeBox.Checked; } }

        public UninstallForm(string installDir, bool registered, string dataRoot)
        {
            Confirmed = false;
            try { this.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            Text = "卸载 RIFT / 裂境";
            Font = new Font("Microsoft YaHei UI", 9.5F, FontStyle.Regular, GraphicsUnit.Point);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(560, 330);
            BackColor = Color.FromArgb(246, 248, 251);
            AutoScaleMode = AutoScaleMode.Dpi;

            Label header = new Label();
            header.Text = "卸载 RIFT / 裂境";
            header.Font = new Font("Microsoft YaHei UI", 18F, FontStyle.Bold, GraphicsUnit.Point);
            header.ForeColor = Color.FromArgb(18, 28, 44);
            header.AutoSize = true;
            header.Location = new Point(22, 16);
            Controls.Add(header);

            Label info = new Label();
            info.AutoSize = false;
            info.Location = new Point(24, 64);
            info.Size = new Size(512, 150);
            info.ForeColor = Color.FromArgb(40, 55, 75);
            info.Text = "将删除以下程序文件夹：\n" + installDir
                + "\n\n并移除桌面 / 开始菜单快捷方式"
                + (registered ? "和卸载登记信息。" : "（未找到匹配的安装登记，只删除程序文件）。")
                + "\n\n账号、好友与手机号数据保存在：\n" + Path.Combine(dataRoot, "data");
            Controls.Add(info);

            purgeBox = new CheckBox();
            purgeBox.Text = "同时删除账号、好友、手机号数据与登录状态（不可恢复）";
            purgeBox.AutoSize = true;
            purgeBox.Location = new Point(24, 226);
            Controls.Add(purgeBox);

            Button uninstallButton = new Button();
            uninstallButton.Text = "卸载";
            uninstallButton.Location = new Point(24, 268);
            uninstallButton.Size = new Size(120, 36);
            uninstallButton.Click += delegate { Confirmed = true; Close(); };
            Controls.Add(uninstallButton);

            Button cancelButton = new Button();
            cancelButton.Text = "取消";
            cancelButton.Location = new Point(416, 268);
            cancelButton.Size = new Size(120, 36);
            cancelButton.DialogResult = DialogResult.Cancel;
            cancelButton.Click += delegate { Confirmed = false; Close(); };
            Controls.Add(cancelButton);

            AcceptButton = uninstallButton;
            CancelButton = cancelButton;
        }
    }
}
