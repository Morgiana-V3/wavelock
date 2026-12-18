/** 在当前 Windows 用户的默认连接上读取和切换 PAC，手动代理地址与例外列表始终只读。 */
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32;

namespace Wavelock {
    internal sealed class WinInet : ISettings {
        const int PerConnection = 75, SettingsChanged = 39, Refresh = 37;
        const int Flags = 1, Server = 2, Bypass = 3, Url = 4, UserFlags = 10;

        // 仅编译为 x64，联合体含指针和 FILETIME，按 8 字节对齐。
        [StructLayout(LayoutKind.Explicit, Size = 16)]
        struct Option {
            [FieldOffset(0)] public int Id;
            [FieldOffset(8)] public int Value;
            [FieldOffset(8)] public IntPtr Text;
        }
        [StructLayout(LayoutKind.Sequential)]
        struct Options {
            public int Size;
            public IntPtr Connection;
            public int Count;
            public int Error;
            public IntPtr Data;
        }

        [DllImport("wininet.dll", EntryPoint="InternetQueryOptionW", SetLastError=true)]
        static extern bool Query(IntPtr internet, int key, ref Options options, ref int size);
        [DllImport("wininet.dll", EntryPoint="InternetSetOptionW", SetLastError=true)]
        static extern bool Apply(IntPtr internet, int key, ref Options options, int size);
        [DllImport("wininet.dll", EntryPoint="InternetSetOptionW", SetLastError=true)]
        static extern bool Notify(IntPtr internet, int key, IntPtr buffer, int size);
        [DllImport("kernel32.dll")]
        static extern IntPtr GlobalFree(IntPtr address);

        static Options List(Option[] items, GCHandle memory) {
            return new Options {
                Size = Marshal.SizeOf(typeof(Options)), Connection = IntPtr.Zero,
                Count = items.Length, Data = memory.AddrOfPinnedObject()
            };
        }

        static string GetText(Option item) {
            return Marshal.PtrToStringUni(item.Text) ?? "";
        }

        public Settings Read() {
            var items = new Option[] {
                new Option { Id = UserFlags }, new Option { Id = Url },
                new Option { Id = Server }, new Option { Id = Bypass }
            };
            var memory = GCHandle.Alloc(items, GCHandleType.Pinned);
            try {
                var list = List(items, memory);
                int length = list.Size;
                if (!Query(IntPtr.Zero, PerConnection, ref list, ref length))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                return new Settings(items[0].Value, GetText(items[1]), GetText(items[2]), GetText(items[3]));
            } finally {
                for (int i = 1; i < items.Length; i++)
                    if (items[i].Text != IntPtr.Zero) GlobalFree(items[i].Text);
                memory.Free();
            }
        }

        static bool Locked(RegistryKey hive, string key, string name, int value) {
            using (var entry = hive.OpenSubKey(key))
                return entry != null && Object.Equals(entry.GetValue(name), value);
        }

        public bool IsManaged() {
            const string policy = @"Software\Policies\Microsoft\Windows\CurrentVersion\Internet Settings";
            const string panel = @"Software\Policies\Microsoft\Internet Explorer\Control Panel";
            return Locked(Registry.LocalMachine, policy, "ProxySettingsPerUser", 0) ||
                   Locked(Registry.CurrentUser, panel, "Proxy", 1) ||
                   Locked(Registry.LocalMachine, panel, "Proxy", 1) ||
                   Locked(Registry.CurrentUser, panel, "Autoconfig", 1) ||
                   Locked(Registry.LocalMachine, panel, "Autoconfig", 1);
        }

        public void Set(int flags, string url) {
            if (IsManaged()) throw new InvalidOperationException("MANAGED");
            var items = new Option[] {
                new Option { Id = Flags, Value = flags },
                new Option { Id = Url, Text = Marshal.StringToHGlobalUni(url) }
            };
            var memory = GCHandle.Alloc(items, GCHandleType.Pinned);
            try {
                var list = List(items, memory);
                if (!Apply(IntPtr.Zero, PerConnection, ref list, list.Size))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                Notify(IntPtr.Zero, SettingsChanged, IntPtr.Zero, 0);
                Notify(IntPtr.Zero, Refresh, IntPtr.Zero, 0);
            } finally {
                Marshal.FreeHGlobal(items[1].Text);
                memory.Free();
            }
        }
    }
}
