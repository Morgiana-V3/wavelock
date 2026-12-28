// 界面测试用的假 adb。同目录的 devices.txt 是当前插着的手机，收到的命令写入 log.txt。
// 有 devtools.txt 时，手机上的 Chrome 由电脑上监听该端口的浏览器代替。
// front.txt 是查询前台 App 时的回复，触摸和按键命令写入 input.txt。
using System;
using System.IO;
using System.Text;
using System.Threading;

static class Adb
{
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;

    static string Read(string name)
    {
        for (int i = 0; ; i++)
        {
            try { return File.ReadAllText(Path.Combine(Root, name)); }
            catch (IOException) { if (i > 20) throw; Thread.Sleep(10); }
        }
    }

    static int Main(string[] args)
    {
        var line = string.Join(" ", args);
        for (int i = 0; i < 50; i++)
        {
            try { File.AppendAllText(Path.Combine(Root, "log.txt"), line.Replace("\n", " ") + "\n"); break; }
            catch (IOException) { Thread.Sleep(10); }
        }
        var output = Console.OpenStandardOutput();
        Action<string> write = text => { var data = Encoding.UTF8.GetBytes(text); output.Write(data, 0, data.Length); output.Flush(); };
        if (line == "track-devices")
        {
            string last = null;
            while (true)
            {
                var now = Read("devices.txt");
                if (now != last) write(Encoding.UTF8.GetByteCount(now).ToString("x4") + now);
                last = now;
                Thread.Sleep(50);
            }
        }
        if (line.StartsWith("devices")) write("List of devices attached\n" + Read("devices.txt"));
        else if (line.Contains("ro.product.marketname")) write("测试手机\n");
        else if (line.Contains("/proc/net/unix") && File.Exists(Path.Combine(Root, "devtools.txt"))) write("0: 1 @chrome_devtools_remote\n");
        else if (line.Contains(" forward tcp:0 ")) write(Read("devtools.txt").Trim() + "\n");
        else if (line.Contains("screencap")) { var png = File.ReadAllBytes(Path.Combine(Root, "screen.png")); output.Write(png, 0, png.Length); }
        else if (line.Contains("screenrecord")) return 1;
        else if (line.EndsWith(" shell"))
        {
            string command;
            while ((command = Console.ReadLine()) != null)
            {
                if (command.StartsWith("input ")) File.AppendAllText(Path.Combine(Root, "input.txt"), command + "\n");
                if (command.Contains("ResumedActivity") && File.Exists(Path.Combine(Root, "front.txt"))) write(Read("front.txt"));
                if (command.Contains("dumpsys window")) write("mDisplayId=0\n cur=540x1170\n");
                write(command.Substring(command.LastIndexOf("echo ") + 5) + "\n");
            }
        }
        return 0;
    }
}
