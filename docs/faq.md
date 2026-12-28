# 常见问题

[← 返回首页](../README.md)

先按现象查下表，再看对应说明。

| 现象 | 优先检查 |
| --- | --- |
| 完全看不到请求 | 确认已启动代理、客户端已接入、规则域名正确，再检查记录范围、筛选项和暂停状态。系统代理只接入规则里的域名和 HTTPS 范围里的站点。 |
| 只有 CONNECT 200 | 隧道已建立。检查 HTTPS 开关、证书信任、来源域名与端口，重新建立连接后再查看。 |
| 出现 ECONNREFUSED | 确认目标服务已启动。示例中 8080 是项目端口，8899 是代理监听端口。 |
| Vite 拒绝访问 | 在项目的 `server.allowedHosts` 中加入实际开发域名。 |
| MCP 提示 OFFLINE | 检查工作台、Agent 接入开关和客户端配置路径。代理监听和 MCP 连接可分别运行。 |
| `error during start dev server and electron app: Error: Electron uninstall` | Electron 二进制缺失，见下方说明。 |

## Electron uninstall

`electron-vite` 启动 Electron 前直接读取 `node_modules/electron/path.txt`，找不到文件或对应的 `node_modules/electron/dist/` 可执行文件就会抛出 `Error: Electron uninstall`。常见原因是安装依赖时使用了 `--ignore-scripts`、设置了 `ELECTRON_SKIP_BINARY_DOWNLOAD=1`，或 Electron 二进制下载失败（网络受限 / 代理）。

直接修复（会优先使用 `%LOCALAPPDATA%\electron\Cache` 中已缓存的 zip，无需重新下载）：

```powershell
npm run setup:electron
npm run dev
```

如果本地没有缓存、需要从镜像下载，先设置镜像变量再运行：

```powershell
$env:ELECTRON_MIRROR = "https://npmmirror.com/mirrors/electron/"
npm run setup:electron
```

也可以彻底重装依赖（不要加 `--ignore-scripts`）：

```powershell
Remove-Item -Recurse -Force node_modules\electron
npm ci
```

手动指定已有的 Electron 可执行文件时，可设置 `ELECTRON_EXEC_PATH` 指向 `electron.exe`，`electron-vite` 会跳过 `path.txt` 检查。
