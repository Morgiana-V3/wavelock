/** 测试二进制不链接 WinINet。全部读写只对同目录临时文本文件生效。 */
using System;
using System.IO;
using System.Text;

namespace Wavelock {
    internal sealed class WinInet : ISettings {
        static readonly string Folder = AppDomain.CurrentDomain.BaseDirectory;
        static readonly string FilePath = Path.Combine(Folder,"test-settings.txt");
        public Settings Read() {
            string[] input = File.ReadAllText(FilePath).Replace("\r","").Split('\n');
            return new Settings(Int32.Parse(input[0]),input[1],input[2],input[3]);
        }
        public bool IsManaged() { return File.Exists(Path.Combine(Folder,"managed")); }
        public void Set(int flags,string url) {
            if (File.Exists(Path.Combine(Folder,"locked"))) throw new UnauthorizedAccessException();
            var settings=Read();
            File.WriteAllText(FilePath,String.Join("\n",new string[]{flags.ToString(),url,settings.Server,settings.Bypass}),new UTF8Encoding(false));
            if (File.Exists(Path.Combine(Folder,"interrupt")) && flags==5) throw new IOException();
        }
    }
}
