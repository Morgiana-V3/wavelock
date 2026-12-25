/** 代理切换的临时所有权。桌面端退出或管道异常断开时恢复，外部改过的设置不再接管。 */
using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace Wavelock {
    internal sealed class Settings {
        public readonly int Flags;
        public readonly string Url, Server, Bypass;
        public Settings(int flags, string url, string server, string bypass) {
            Flags = flags;
            Url = url;
            Server = server;
            Bypass = bypass;
        }
        public bool SameAs(Settings next) {
            return Flags == next.Flags && Url == next.Url && Server == next.Server && Bypass == next.Bypass;
        }
    }

    internal interface ISettings {
        Settings Read();
        bool IsManaged();
        void Set(int flags, string url);
    }

    internal sealed class Guard {
        const int Manual = 2, Automatic = 4, Active = 1 | Automatic;
        const string FileName = "system-proxy-v1.dat";
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("WAVELOCK.SystemProxy.1");
        readonly ISettings api;
        readonly string path;
        Settings previous;
        string prefix, current;

        public Guard(ISettings api, string directory) {
            this.api = api;
            path = Path.Combine(directory, FileName);
        }

        // 备份中可能有内部网络配置。先加密并写入磁盘，再调用 WinINet。
        void Save() {
            byte[] data;
            using (var buffer = new MemoryStream()) {
                using (var writer = new BinaryWriter(buffer, Encoding.UTF8, true)) {
                    writer.Write(prefix);
                    writer.Write(previous.Flags);
                    writer.Write(previous.Url);
                }
                data = ProtectedData.Protect(buffer.ToArray(), Entropy, DataProtectionScope.CurrentUser);
            }
            using (var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                file.Write(data, 0, data.Length);
                file.Flush(true);
            }
        }

        public string Recover() {
            if (!File.Exists(path)) return "IDLE";
            if (new FileInfo(path).Length > 262144) throw new InvalidDataException();
            var data = ProtectedData.Unprotect(File.ReadAllBytes(path), Entropy, DataProtectionScope.CurrentUser);
            using (var reader = new BinaryReader(new MemoryStream(data))) {
                prefix = reader.ReadString();
                previous = new Settings(reader.ReadInt32(), reader.ReadString(), "", "");
            }
            if (!Regex.IsMatch(prefix, @"^http://127\.0\.0\.1:\d{1,5}/system/[0-9a-f]{32}/$"))
                throw new InvalidDataException();
            return Restore();
        }

        string Restore() {
            if (prefix == null) return "IDLE";
            var state = api.Read();
            bool owns = state.Url.StartsWith(prefix, StringComparison.Ordinal) &&
                Regex.IsMatch(state.Url.Substring(prefix.Length), @"^[0-9]{1,10}\.pac$");
            if (owns) {
                // 其他软件可能刚启用手动代理，同时保留了旧的 PAC 地址。只撤下自己的地址。
                int flags = state.Flags == Active ? previous.Flags : state.Flags & ~Automatic;
                if (flags == 0) flags = 1;
                api.Set(flags, previous.Url);
                var verified = api.Read();
                if (verified.Flags != flags || verified.Url != previous.Url)
                    throw new InvalidOperationException("RESTORE");
            }
            File.Delete(path);
            prefix = current = null;
            return owns ? "RESTORED" : "CHANGED";
        }

        bool StillOwns() {
            var state = api.Read();
            return state.Flags == Active && current == state.Url &&
                previous.Server == state.Server && previous.Bypass == state.Bypass;
        }

        static string Encode(string text) {
            return text.Length == 0 ? "-" : Convert.ToBase64String(Encoding.UTF8.GetBytes(text));
        }

        public string Prepare() {
            if (api.IsManaged()) return "MANAGED";
            previous = api.Read();
            if ((previous.Flags & Automatic) != 0) return "EXISTING_PAC";
            if ((previous.Flags & ~15) != 0) return "UNSUPPORTED";
            return "READY " + previous.Flags + " " +
                Encode((previous.Flags & Manual) != 0 ? previous.Server : "") + " " +
                Encode((previous.Flags & Manual) != 0 ? previous.Bypass : "");
        }

        string Apply(string revision) {
            current = prefix + revision + ".pac";
            api.Set(Active, current);
            if (!StillOwns()) {
                Restore();
                return "CHANGED";
            }
            return "ACTIVE";
        }

        string Run(string command) {
            if (command == "stop") return Restore();
            if (prefix == null) {
                var start = Regex.Match(command, @"^start ([0-9]{4,5}) ([0-9a-f]{32})$");
                if (!start.Success) return "INVALID";
                int port = Int32.Parse(start.Groups[1].Value);
                if (port < 1024 || port > 65535) return "INVALID";
                if (!previous.SameAs(api.Read())) return "CHANGED";
                prefix = "http://127.0.0.1:" + port + "/system/" + start.Groups[2].Value + "/";
                try { Save(); } catch { prefix = null; throw; }
                if (!previous.SameAs(api.Read())) {
                    Restore();
                    return "CHANGED";
                }
                return Apply("1");
            }
            if (!StillOwns()) {
                Restore();
                return "CHANGED";
            }
            if (command == "check") return "ACTIVE";
            var refresh = Regex.Match(command, @"^refresh ([1-9][0-9]{0,9})$");
            return refresh.Success ? Apply(refresh.Groups[1].Value) : "INVALID";
        }

        public void Listen() {
            string response = Prepare();
            Console.WriteLine(response);
            if (!response.StartsWith("READY ", StringComparison.Ordinal)) return;
            try {
                string command;
                while ((command = Console.ReadLine()) != null) {
                    try {
                        response = Run(command);
                    } catch {
                        // 恢复暂时失败时保留进程，允许用户重试停止。
                        if (command != "stop") throw;
                        Console.WriteLine("RESTORE_FAILED");
                        continue;
                    }
                    Console.WriteLine(response);
                    if (response != "ACTIVE") break;
                }
            } finally {
                if (prefix != null) Restore();
            }
        }
    }

    internal static class Program {
        static int Main(string[] args) {
            try {
                // 只读取本机监听表，不连接开发服务，也不触碰系统代理设置。
                if (args.Length == 1 && args[0] == "listeners") {
                    var network = System.Net.NetworkInformation.IPGlobalProperties.GetIPGlobalProperties();
                    foreach (var endpoint in network.GetActiveTcpListeners()) {
                        var address = endpoint.Address;
                        if (address.Equals(System.Net.IPAddress.Loopback) || address.Equals(System.Net.IPAddress.Any))
                            Console.WriteLine("4:" + endpoint.Port);
                        if (address.Equals(System.Net.IPAddress.IPv6Any))
                            Console.WriteLine("dual:" + endpoint.Port);
                        if (address.Equals(System.Net.IPAddress.IPv6Loopback))
                            Console.WriteLine("6:" + endpoint.Port);
                    }
                    return 0;
                }
                var api = new WinInet();
                if (args.Length == 1 && args[0] == "inspect") {
                    var state = api.Read();
                    Console.WriteLine("FLAGS " + state.Flags + " " + (api.IsManaged() ? "MANAGED" : "OK"));
                    return 0;
                }
                if (args.Length != 2 || (args[0] != "watch" && args[0] != "recover")) return 2;
                using (var mutex = new Mutex(false, @"Local\WAVELOCK.SystemProxy." +
                    System.Security.Principal.WindowsIdentity.GetCurrent().User.Value)) {
                    try {
                        if (!mutex.WaitOne(3000)) {
                            Console.WriteLine("BUSY");
                            return 3;
                        }
                    } catch (AbandonedMutexException) {}
                    try {
                        var guard = new Guard(api, args[1]);
                        var recovery = guard.Recover();
                        if (args[0] == "recover") Console.WriteLine(recovery);
                        else guard.Listen();
                    } finally {
                        mutex.ReleaseMutex();
                    }
                }
                return 0;
            } catch {
                Console.WriteLine("FAILED");
                return 1;
            }
        }
    }
}
