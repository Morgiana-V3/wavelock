# 从源码启动与开发

[← 返回首页](../README.md)

面向要自己构建或修改 WAVELOCK 的开发者。

## 从源码启动

已有 Windows 便携版时，保留整个目录，运行 `WAVELOCK.exe`。macOS 运行 `WAVELOCK.app`，注意事项见 [macOS](setup.md#macos)。从源码启动需要 Node.js 22.21.1 和 npm 10，支持 Windows x64 和 macOS。在 Windows 上构建系统代理组件时会调用 .NET Framework 4.x 64 位 C# 编译器。

```powershell
git clone git@github.com:Morgiana-V3/wavelock.git
cd wavelock
npm ci
npm run dev
```

`npm ci` 会下载 Electron 二进制到 `node_modules/electron/dist/`，并写入 `path.txt`。`postinstall`、`predev`、`prestart` 都会运行 `script/ensure-electron.mjs` 自动补齐缺失的二进制。若下载受网络限制，可设置 `ELECTRON_MIRROR`（如 `https://npmmirror.com/mirrors/electron/`）后重新执行 `npm run setup:electron`；详见 [Electron uninstall](faq.md#electron-uninstall)。

## 目录与验证命令

主进程和代理引擎位于 `src/main/`，共享规则逻辑位于 `src/module/rule/`，Vue 界面位于 `src/renderer/`。桌面桥接和 MCP 入口分别位于 `src/preload/` 和 `src/mcp/`。

按改动范围选择命令。桌面验收脚本使用构建后的文件。

| 命令 | 用途 |
| --- | --- |
| `npm run typecheck` | 检查 TypeScript 和 Vue 类型 |
| `npm run test:rules` / `npm run test:mcp` | 分别验证规则和 MCP |
| `npm run test:parity` | 核对路由、认证、跳转、响应以及目录和落盘内容。可选设置 `WAVELOCK_WHISTLE_REF` 为独立安装 Whistle 2.9.85 的目录（包含 `node_modules`），在单独进程里重新核对基准 |
| `npm run build` / `npm start` | 构建到 `out/`，再启动预览 |
| `npm run test:editor` / `npm run test:system` | 分别验证规则编辑和系统代理 |
| `npm run test:desktop` | 用隔离的用户目录走一遍主要流程：规则、导入、端口冲突、记录与筛选、导出、环境、浏览器扩展、HTTPS 和重启恢复 |
| `npm run test:managed-desktop` | 用本机 Chrome 或 Edge 验证临时规则、调试浏览器、页面操作和模拟响应 |
| `npm run test:phone-desktop` | 用已连接的 Android 手机验证手机工具，会新开并关闭一个测试标签页 |
| `npm run test:phone-screen` | 用已连接的 Android 手机验证整机画面的帧率、触摸延迟和拖动，会新开并关闭一个测试标签页 |
| `npm run test:phone-console` | 用已连接的 Android 手机验证开发者工具和选择元素，会新开并关闭一个测试标签页 |
| `npm run test:browser-desktop` | 验证调试浏览器的开发者工具停靠、快捷键、右键菜单，以及弹窗打开时的画面 |
| `npm run test:console` | 验证读取网页日志，包括带 CSP 的远程网页、对象内容和读取开关 |
| `npm run test:trace` | 验证调试浏览器和手机网页的操作录制，手机用模拟的 ADB 代替，需要安装 Chrome |
| `npm run test:phone-network` | 用模拟的 ADB 验证手机自动接入和「网络抓取」标签，不需要手机 |
| `npm run package:win` | 生成 `release/WAVELOCK-<版本号>/` 便携目录 |
| `npm run package:mac` | 在 macOS 上生成 `release/WAVELOCK-<版本号>-mac-<芯片>/`，包含 `WAVELOCK.app` 和 dmg，芯片类型跟随当前电脑。默认使用临时签名，有 Apple 开发者证书时用 `WAVELOCK_SIGN_IDENTITY` 指定 |

依赖、构建输出、调试截图、日志、证书和本机配置不进入版本库。
