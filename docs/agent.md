# Agent 接入（MCP）

[← 返回首页](../README.md)

让 Codex、Claude Code 等 Agent 读取请求、写临时规则，并操作调试浏览器和手机网页。

## 开始接入

在侧栏 **Agent 接入** 选择 **只读** 或 **可操作**。需要下次启动自动连接时，勾选 **启动时自动接入**。

1. Codex 用户复制界面生成的命令，在 PowerShell 执行一次并新开会话。其他客户端可合并界面提供的 JSON 配置。
2. 让 Agent 调用 `wavelock_status`，核对当前环境、端口和权限。可以先让它检查某个网址会命中哪条规则。
3. 写入规则时使用最新的 `profileId` 和 `revision`。涉及证书、系统代理、删除或导出等敏感操作需要桌面确认。

`wavelock_debug_status` 和 `wavelock_frames` 可读取调试与消息转发状态。`wavelock_frame_flow`、`wavelock_compose`、`wavelock_replay`、`wavelock_breakpoint`、`wavelock_resume`、`wavelock_har_import`、`wavelock_har_export` 和 `wavelock_phone_proxy` 需要桌面确认。

开发版入口为 `out/main/mcp.js`，通过本机管道连接正在运行的工作台。移动项目后请更新客户端配置。只向可信的本机客户端开放权限。

## 可以直接复制的说法

先按上面的步骤接入，权限选 **可操作**。把例子里的域名、端口和接口换成你自己的。

| 想做什么 | 对 Agent 说 |
| --- | --- |
| 配置代理 | 用 WAVELOCK 把 `https://app.dev.test` 代理到我本机的 8080 端口，配好 HTTPS，并打开网页确认生效。 |
| 调试当前项目 | 启动当前项目，用 WAVELOCK 把 `https://app.dev.test` 指到它，在调试浏览器里打开，检查控制台报错和失败的请求，找到原因并修复。 |
| 只临时切换 | 用 WAVELOCK 的临时规则把 `https://app.dev.test` 指到本机 8080 端口，30 分钟后自动撤销，不改我保存的规则。 |
| 接口还没做好 | 在 WAVELOCK 调试浏览器里，让 `/api/user` 返回这份数据：`{"name":"测试"}`，再检查页面显示。 |
| 检查异常情况 | 在 WAVELOCK 调试浏览器里，分别模拟 `/api/user` 返回 500 和超时，看页面有没有正确提示，测完移除模拟。 |
| 代理没有生效 | 用 WAVELOCK 检查 `https://app.dev.test` 为什么没有走到本机，依次查规则、代理、HTTPS 和最近的请求。 |
| 调试 Android 手机 | 用 WAVELOCK 连接我插着数据线的手机，打开 `http://localhost:5173`，检查控制台报错和失败的请求。 |
| 分析刚才的操作 | 看一下我刚在 WAVELOCK 录制的操作，找出报错的原因。 |

以下操作会在 WAVELOCK 里弹窗，由你确认后才执行，40 秒内没有确认会自动取消：安装证书、开关系统代理和 HTTPS、首次连接手机、读取规则原文、删除规则。权限为 **只读** 时，Agent 只能查看，不能修改。

## 临时规则

`wavelock_rules_override` 把一段规则前置于当前环境，对所有经过 WAVELOCK 的客户端立即生效，优先于环境原文。默认 30 分钟后自动撤销，最长 240 分钟，最多同时 8 段。临时规则只在内存中，不改动原文和 `revision`，退出应用即消失。`wavelock_rules_overrides` 查看，`wavelock_rules_override_clear` 撤销。

## 调试浏览器

点侧栏 **调试浏览器** 会在 WAVELOCK 里打开浏览器，支持多标签页、右键菜单和开发者工具。`Ctrl+L` 定位到地址栏，按 `↓` 选择历史网址，`F5` 刷新，`F12` 打开或关闭开发者工具。可以 **分离窗口**，也可以换成本机的 Chrome 或 Edge，Cookie 和登录状态会一起带过去。Agent 用 `wavelock_browser_launch` 打开的是同一个会话，未指定 `page` 时操作用户当前看到的标签页。

默认使用 WAVELOCK 内置的浏览器。`channel` 传 `external` 时使用电脑的默认浏览器，也可以指定 `chrome`、`edge`、`brave`、`vivaldi` 或 `opera`。其他 Chromium 内核浏览器用环境变量 `WAVELOCK_BROWSER` 指定可执行文件。Firefox 和 Safari 不支持 Chromium 调试协议，不能使用；默认浏览器是它们时，改用已安装的其他浏览器。有些网站可能拒绝在内置浏览器里登录，这时请换成 Chrome 或 Edge：

- 资料目录位于应用数据的 `managed-browser/profiles/<profile>`，与日常浏览器隔离，登录态在关闭后保留，便于复测。`wavelock_browser_profiles` 列出，`wavelock_browser_profile_clear` 经确认后删除。
- 默认使用当前代理规则：代理未运行时按已保存端口自动启动，`localhost` 等本机地址也走规则，不需要安装浏览器扩展。`bypass` 列出直连的主机，例如 `*.example.com`。`useProxy: false` 时直连，只做页面调试。
- 使用本机浏览器时，通过调试管道（`--remote-debugging-pipe`）控制，不开放调试端口。启动参数不含自动化标记。
- 页面请求以 **调试浏览器** 来源记录，包括直连、浏览器缓存、CORS 失败和模拟响应，`source: 'managed'` 可筛选。请求头值、Cookie 和正文完整记录。

页面操作：`page_snapshot` 返回无障碍树，交互元素带 `ref`；`page_click`、`page_fill`、`page_press` 按 `ref`、CSS 选择器或可见文字定位，点击前检查遮挡；`page_wait` 等待元素、文字、地址、加载或网络空闲；`requests_wait` 等待指定请求完成；`page_navigate`、`page_tabs`、`page_viewport`、`page_dialog` 控制页面；`page_screenshot` 保存截图并可内联返回；`page_console` 读取控制台输出和异常；`page_cookies` 返回 Cookie 的名称、域、路径、属性和值。`page_eval` 能读取登录态，每次需要桌面确认。

`wavelock_mock_set` 只作用于调试浏览器，在请求发出前拦截，可返回指定状态码和 JSON 或文本，模拟延迟、断网、连接重置、超时，并限定方法、命中次数和有效期，自动应答跨域预检。需要对所有客户端生效时改用临时规则，例如 `api.test/v1/user statusCode://500`。

一个典型流程：

1. 需要时 `wavelock_rules_override` 把线上域名临时转到本地项目。
2. 用户点击侧栏 **调试浏览器**，或 Agent 调用 `wavelock_browser_launch`（可传 `url`、`profile`、`bypass`）。首次需要登录时由用户在窗口中完成。
3. `wavelock_page_snapshot` 取得 `ref`，`page_fill`、`page_click` 操作，`requests_wait` 等待提交接口，`request_detail` 核对请求和响应。
4. 用 `mock_set` 模拟失败或延迟，复查界面处理，`page_console` 查看报错。
5. 结束后 `wavelock_browser_close`、`wavelock_rules_override_clear`。

## 操作录制

自己操作一遍，把整个过程交给 Agent 分析。在 **调试浏览器** 或 **手机调试** 点「录制」，操作完再点一次停止，然后点「复制给 Agent」粘贴过去。手机要先打开一个能调试的网页，等右侧控制台接入后才能录制。

- 会录下点击、输入、按键、滚动、滑动、拖动、页面跳转、对话框、网络请求和控制台日志。同时只能录一份，最长 30 分钟。
- 默认不截图。排查样式错乱、白屏等画面问题时，在录制列表右上角打开「录制时截图」，从下次录制开始生效。Agent 自己录时传 `shots: true`。
- 网页自己取消的请求和被浏览器拦下的统计打点不算报错。没有文字的按钮会附上类名、图标名和附近的文字，输入框的占位文字单独记录，不当作名称。
- Agent 用 `wavelock_trace_read` 按时间读取，用 `wavelock_trace_detail` 展开请求正文，用 `wavelock_trace_list` 查看以前的录制。允许操作时也能用 `wavelock_trace_start` 和 `wavelock_trace_stop` 自己录。
- 每份录制是应用数据 `recordings/` 下的一个文件夹：`timeline.json` 是时间线，`bodies/` 是请求和响应，开启截图时还有 `shots/`。没有接入 MCP 的 Agent 可以直接读文件夹。录制会一直保留，直到你在录制列表里删除。
- 密码框只记录填写过，不记录内容，请求里名称像密码的字段也会隐藏。Cookie 不会录下。请求里的令牌等登录凭据留在本机的录制里，导出时默认去掉，网址里的设备标识和长串随机参数也会隐藏。网页正文、截图和其他输入内容会原样保留，分享前请检查。
- `after` 表示 3 秒内的上一步操作，只按时间推断。成功的脚本、样式和图片请求只有摘要，没有正文。独立进程的跨站 iframe 和手机整机画面里的操作录不到。

## 读取自己浏览器的控制台

`wavelock_site_console` 读取经过 WAVELOCK 的网页日志和报错，来自你平时使用的浏览器、WebView 或游戏内网页，不需要调试浏览器。

1. 用规则匹配网页，例如 `app.dev.test 127.0.0.1:5173` 或 `h5.example.com log://agent`。Agent 可以用 `wavelock_rules_override` 临时写入。
2. 启动代理并让浏览器走本机代理，打开或刷新网页。

浏览器访问 `localhost` 默认不走代理，必须使用开发域名。iframe 会单独列出，默认返回最近打开的主页面。

- 默认读取命中规则的网页，包括远程网页。只匹配到 `*` 等全局规则的网页不读取，在规则后加 `includeFilter://` 限定网站后会读取。
- 读取方式是在网页开头插入一小段脚本。网页带内容安全策略（CSP）时，只额外放行这段脚本和它的回传地址，其他限制不变。网页会以 `no-store` 返回，避免浏览器缓存改动后的内容。
- 不想改动网页时，在 **代理设置** 关闭「读取网页日志」，此时只读取规则里写了 `log://` 的网页。
- 记录 `console` 的常用方法、未捕获的异常、Promise 错误和加载失败的资源。最近 2000 条保存在内存里，对象只记录打印当时的内容，过大时省略一部分。日志可能含有敏感信息，分享前请检查。
- 看不到日志时，先在 **网络抓取** 里确认网页的请求已被记录并解密。Worker 里的日志、由 Service Worker 缓存直接返回的网页，以及不信任用户证书的 App 无法读取。
- 调试浏览器自带开发者工具，不会重复读取。在规则里写 `log://` 可以强制读取。

## USB 手机

Agent 可以直接操作通过 USB 连接的 Android 手机上的网页。手机需要开启 USB 调试并保持解锁，电脑需要安装 ADB（Windows 用 `winget install Google.PlatformTools`，macOS 用 `brew install --cask android-platform-tools`）。支持手机 Chrome 和已开启调试的 App 内网页（WebView）。

1. `wavelock_phone_devices` 列出手机，`wavelock_phone_connect` 请求访问。每台手机首次访问需要在桌面确认，同次接入内不再询问。允许后 Agent 能看到这台手机浏览器的全部标签页。断开手机、切换权限或退出应用会收回授权。
2. `phone_navigate` 用 `newTab` 打开测试页并自动接入，也可以用 `phone_pages` 和 `phone_attach` 接入已有网页。网址可以直接写电脑上的开发地址，例如 `http://localhost:5173`，端口会自动映射到手机，不需要同一 Wi-Fi，也不用让项目监听局域网。页面还要访问本机其他端口（如接口服务 3000）时，用 `ports: [3000]` 一并映射。断开手机或关闭接入后映射自动清理。
3. `phone_snapshot` 取得 `ref`，`phone_tap` 发送真实触摸，`phone_fill` 填写表单，`phone_swipe` 滚动页面或拖动滑块，`phone_console` 读取日志和异常，`phone_screenshot` 截图。
4. 网络请求以 **USB 手机** 来源记录，用 `requests`、`requests_wait` 和 `request_detail` 查看，`source: 'usb'` 可筛选。接入前的请求不会补录，可以刷新页面重新记录。
5. `phone_mock_set` 模拟接口响应，用法与 `mock_set` 相同，`phone_mock_list` 和 `phone_mock_clear` 查看和移除。先接入网页再设置，刷新或跳转后继续生效，断开手机或收回授权时清除。

| 场景 | 参数 |
| --- | --- |
| 接口报错一次后恢复 | `{ url: '/api/user', status: 500, json: { error: 'db down' }, times: 1 }` |
| 真实接口变慢 | `{ url: '/api/user', delayMs: 3000 }`，等待后仍返回真实数据 |
| 单个接口连接失败 | `{ url: '/api/user', failure: 'connectionReset' }` |
| 整页断网 | `{ url: '*', failure: 'internetDisconnected' }`，`navigator.onLine` 和 `offline` 事件一起变化 |

模拟只影响接入的网页，不改手机网络。Service Worker 接管的请求、WebSocket 消息和独立进程的跨站 iframe 不在模拟范围内。

这些工具不会改手机上的代理设置。需要让手机流量走代理规则时，在 **手机调试** 界面点一次「开启 USB 代理」。之后本机代理运行期间插上这台手机会自动接入，停止代理或拔线后断开。手动断开后不再自动接入。界面右侧的 **网络抓取** 标签按时间显示手机请求，并标出每次点击、滑动引出了哪些请求。手机和界面共用一个网页调试会话，Agent 接入其他网页时界面会跟着切换。
