# WAVELOCK · 锁频

Windows 桌面调试代理。写一条规则把开发域名指向本机服务，在浏览器、游戏内网页或手机上刷新，再到 **网络抓取** 查看结果。WAVELOCK 使用自己的规则引擎，无需安装 Whistle。

## 启动

已有便携版时，保留整个目录，运行 `WAVELOCK.exe`。从源码启动需要 Node.js 22.21.1 和 npm 10，支持 Windows x64 和 macOS。在 Windows 上构建系统代理组件时会调用 .NET Framework 4.x 64 位 C# 编译器。

```powershell
git clone git@github.com:Morgiana-V3/wavelock.git
cd wavelock
npm ci
npm run dev
```

`npm ci` 会下载 Electron 二进制到 `node_modules/electron/dist/`，并写入 `path.txt`。`postinstall`、`predev`、`prestart` 都会运行 `script/ensure-electron.mjs` 自动补齐缺失的二进制。若下载受网络限制，可设置 `ELECTRON_MIRROR`（如 `https://npmmirror.com/mirrors/electron/`）后重新执行 `npm run setup:electron`；详见「常见问题」中的 `Electron uninstall`。

## 把 HTTPS 开发域名接到本机

假设项目已经运行在 `http://127.0.0.1:8080`，希望用 `https://app.dev.test` 打开它。请把示例域名和端口换成自己的开发环境。

1. 在 **代理规则** 粘贴下面这行。按 `Ctrl+S` 保存，确认下方列表的开关已打开。

   ```text
   app.dev.test 127.0.0.1:8080
   ```

2. 打开侧栏 **系统代理**。WAVELOCK 启动本机代理，默认监听 `127.0.0.1:8899`，通过 Windows 自动配置脚本（PAC）接入规则中的域名。
3. 打开 **允许 HTTPS**。首次按提示为当前 Windows 用户安装调试根证书。在 **HTTPS 范围** 确认已纳入 `app.dev.test:443`。默认范围跟随当前环境中启用的具体域名。
4. 在原浏览器刷新网页。到 **网络抓取** 选中第一条文档请求，核对命中的规则、响应状态和正文。

工作台会记住「允许 HTTPS」和手动站点。运行中退出，下次打开会复查 Windows 证书信任，恢复本机代理和 HTTPS。先停止代理再退出，下次仍保持停止，打开侧栏的环境开关后会恢复 HTTPS。手动关掉「允许 HTTPS」会清除自动恢复设置。系统代理、Wi-Fi 代理和 Agent 的单次授权不会随应用启动。

**检查网址** 可以在发请求前预览匹配结果。域名映射会保留原 Host。本机开发服务只提供 HTTP 时，在规则表单中保留 **允许回退到 HTTP / WS**。

### 选择接入方式

| 目标 | 操作 |
| --- | --- |
| 浏览器、游戏内网页 | 优先使用 **系统代理**。应用需要遵循 Windows 系统代理设置。只接入规则里的域名和 HTTPS 范围里的站点。 |
| 不想影响日常浏览器 | 点侧栏 **调试浏览器**，在 WAVELOCK 里打开网页，自动使用当前规则。 |
| 只接入一个 Chrome 或 Edge 配置 | 启动代理，在浏览器开发者模式下加载已解压的 `extension/` 目录（便携版为 `浏览器扩展/`），在扩展里填写代理端口，选择 **按规则接入**。 |
| 支持手动设置代理的客户端 | 启动代理，从侧栏 **设置** 复制 HTTP 代理地址或 PAC 网址。 |
| Android 手机（数据线） | 启动代理，在 **手机调试** 点「开启 USB 代理」。之后插上这台手机会自动接入。 |
| 手机（同一 Wi-Fi） | 启动代理并打开「允许 HTTPS」，在 **手机调试** 右上角菜单选「Wi-Fi 代理」，选网卡并扫码。打开配对页后，把 PAC 地址填到手机 Wi-Fi 的自动代理中。改用手动代理时，会拒绝 HTTPS 范围外的请求。 |

退出或停止代理时，WAVELOCK 会尝试恢复原系统代理配置。手动配置的客户端和浏览器扩展需要单独断开。请只解密你有权调试的站点。不再使用时，可从 **HTTPS 范围 → 管理证书** 移除根证书。

## 规则速查

文本和列表共用一份原文。列表开关对应行首的 `#`。选中多行后，`Ctrl+/` 切换注释，`Tab` 缩进四个空格，`Shift+Tab` 减少一级缩进。

```text
app.dev.test 127.0.0.1:8080 excludeFilter://*/shared/*
app.dev.test resHeaders://(x-env=dev)
# app.dev.test resDelay://300

$api.dev.test/user statusCode://200 resType://json resBody://({"id":1}) includeFilter://m:GET
```

- 第一行将请求发往本机，跳过根目录下的 `/shared/` 路径，`/api/shared/` 仍命中。第二行仍可为该域名的响应添加 `x-env` 头。
- 第三行已停用。去掉行首的 `#` 后，响应延迟 300 毫秒。
- 最后一行仅匹配指定地址的 GET 请求，返回 JSON 测试数据。

域名映射、URL 转发、HTTP 上游代理、WebSocket、过滤条件与响应修改均可在规则页管理。单条规则在规则页的列表里开关。切换环境和启停代理在侧栏，其他页面也能直接使用。右键规则可定位原文或查看命中请求。不同项目的规则可以放在不同环境里，在侧栏切换。

同一行可组合多项操作。未知指令会保留原文并显示警告。无法判断匹配范围或过滤条件时整行停用。全局通配符和正则无法提供具体域名时，系统代理不会自动接入所有网站。

### 组合规则与资源

| 目的 | 规则示例 |
| --- | --- |
| 捕获一段路径并转发 | `^app.dev.test/users/*/info http://localhost:8080/mock/$1` |
| 修改请求 JSON 或表单 | `app.dev.test/api reqMerge://({"debug":true}) includeFilter://m:POST` |
| 按响应状态追加字段 | `app.dev.test/api resMerge://({"dev":true}) includeFilter://s:201` |
| 替换响应文本 | `app.dev.test/api resReplace://({"/item-([0-9]+)/g":"dev-$1"})` |
| 调试 HTTP/2 上游 | `app.dev.test enable://http2` |
| 通过无认证 SOCKS5 转发 | `app.dev.test socks://127.0.0.1:1080` |
| 请求前暂停 | `app.dev.test/api enable://breakRequest` |
| 使用所选目录下的静态文件 | `app.dev.test/assets/ file://./` |
| 本地文件缺失时请求原站 | `app.dev.test/assets/ xfile://./` |
| 从查询参数生成模拟响应 | `app.dev.test/api tpl://({"id":"{id}"}) resType://json` |
| 模板文件不存在时请求原站 | `app.dev.test/api xtpl://./reply.json` |
| 模拟状态码、响应头和正文 | `app.dev.test/api rawfile://{reply.http}` |
| 原始响应文件不存在时请求原站 | `app.dev.test/api xrawfile://./reply.http` |
| 设置 HTTP/1.1 响应尾部字段 | `app.dev.test/api trailers://x-request-id=mock-42` |
| 标注响应 IP，保持原路由 | `app.dev.test responseFor://192.0.2.8` |
| 按请求范围引用规则集 | `app.dev.test/api reqRules://{api.rules}` |
| 仅应用规则集中的响应操作 | `app.dev.test/api resRules://{reply.rules}` |
| 按响应类型替换正文 | `app.dev.test/page htmlBody://{page.html}`、`jsBody://{app.js}`、`cssBody://{app.css}` |
| 设置下载文件名 | `app.dev.test/export attachment://报表.csv` |
| 保持当前协议并转发 | `app.dev.test/api/ //backend.dev.test/mock/` |
| 当前路径跳过主机映射 | `app.dev.test/shared/ skip://host` |
| 替换路径和查询串中的文字 | `app.dev.test pathReplace://v1=v2` |
| 替换指定头字段的部分内容 | `app.dev.test headerReplace://res.Content-Type:html=plain` |
| 设置浏览器标识和来源 | `app.dev.test ua://DevTest referer://https://app.dev.test/` |
| 禁止缓存响应 | `app.dev.test/api cache://no-store` |

普通目录转发保留剩余路径和查询串。使用 `^` 通配符或正则捕获时，目标仅拼入显式引用的捕获组。末尾的 `*` 只匹配一段路径，`**` 可以跨目录，`***` 也包含查询串。匹配多个方法可以并列写 `includeFilter://m:GET includeFilter://m:POST`。

需要在建连失败时尝试原线路，可以使用 `xhost`、`xproxy`、`xhttps-proxy` 或 `xsocks`。普通规则不会自动绕过失败的代理。证书校验失败、上游明确拒绝 CONNECT 或已收到业务响应时不会重试。

裸 IP 映射保留原域名的 Host 与 TLS 校验名称。`app.dev.test/shared 192.0.2.17/shared` 会继承请求协议，将 Host 和证书校验目标改为 IP，并保留后续路径与查询串。

原站请求、上述 IP 路径映射、本机 WSS 热更新和直连本机的 URL 改写会传递 `Authorization` 与 `Cookie`。例如 `app.dev.test/api http://localhost:36012/local` 会将登录字段发给本地服务。请只映射到可信服务。本机直连要求改写域名和实际连接地址均为 `localhost`、`127.0.0.1` 或 `[::1]`，且不经过上游代理。普通外部跨站 URL 改写和上游 CONNECT 握手不携带这些字段。

`enable://proxyHost` 允许主机映射和上游代理一起生效，上游地址需单独配置。`* proxy://127.0.0.1:12639 lineProps://proxyHostOnly` 只代理命中主机映射的请求。要让本机开发服务直连，可在这行追加 `excludeFilter://host=<local>`。普通 `excludeFilter://127.0.0.1` 检查网址中的主机，无法排除由域名映射到本机的服务。

在 **规则资源** 保存内容后使用 `file://{name}`，用 `@{name}` 引用规则集。列表编辑对应资源内的行，优先级取引用位置。导入的文件保存为快照。静态目录由用户在本次会话选择，只选可以供调试页面访问的资源目录。

`reqRules` 和 `resRules` 支持一层内嵌规则集，可同时引用多组。外层条件和内部规则都匹配时才会生效。`resRules` 会跳过修改目标地址、请求头或上传内容的操作。HTML 中的 `cssBody` 和 `jsBody` 会分别包上 style 和 script 标签。

在「规则资源」中选择「模板响应」可使用 `{id}`、`{{id}}` 读取查询参数。缺失时保留占位符，同名参数会生成 JSON 数组。替换按原文进行，不自动转义 HTML 或 JSON。模板与原始响应支持内嵌文本和已选目录中的本地文件，暂不拉取远程文件。

下面是 `reply.http` 的内容。状态行和响应头下方要留一个空行。二进制正文请直接引用资源目录里的文件。

```http
HTTP/1.1 409 Conflict
Content-Type: application/json
X-Request-Id: mock-42

{"message":"资源已存在"}
```

在「规则资源」选定本地目录后，也可以使用 `trailers://./tail.txt`、`htmlBody://./page.html`、`cssBody://./theme.css` 和 `jsBody://./app.js`。正文文件只在响应类型匹配时读取。

「请求详情 → 响应」单独列出尾部字段。HAR 使用 `_trailers` 扩展字段保留尾部字段的值。`responseFor` 支持逗号分隔的 IP，通过 `x-whistle-response-for` 传递，仅在显式配置该规则时写入。

`reqScript://{name}`、`resScript://{name}` 和 `plugin://{name}` 在 QuickJS 内执行，脚本可读取 `url`、`method`、`phase` 和响应阶段的 `statusCode`。例如 `if (phase === "res") rules.push("resHeaders://(x-env=dev)")`。仅接受当前阶段的改写指令。脚本环境没有 Node 或远程模块加载权限。

### 请求、跳转与标记

```txt
app.test/api auth://{devAuth} forwardedFor://192.0.2.10
app.test/old locationHref://replace:../new
app.test/api style://color=@176640&bgColor=@e8f5ec&fontStyle=italic
```

- `auth` 使用 HTTP Basic。可直接写 `auth://dev:demo`，或将 `dev:demo` 保存为名为 `devAuth` 的规则资源。与 2.9.85 的实际行为一致，单独用户名不会自动补冒号，查询串和内嵌 JSON 也会整体编码。使用 `auth://./dev.json` 可以读取资源目录中的 `username`、`password` 字段。请勿把真实口令提交到仓库，也不要把认证文件放在 `file` 映射公开的路径。
- `forwardedFor` 设置 `X-Forwarded-For`，填入 IP 或用反引号包住 `${clientIp}` 使用来访地址。
- `locationHref` 返回一段浏览器跳转代码。相对路径按当前请求地址解析，`replace:` 会替换当前历史记录。需要 HTTP 302 时用 `redirect`。
- `style` 标记网络列表中命中的请求。十六进制颜色以 `@` 开头，也可以用颜色名。

### 保存报文

在 **规则资源** 选择本次使用的报文保存目录。输出目录与资源目录不能互相包含，切换环境后需重新选择。

```txt
app.test/submit reqWrite://./request.json reqWriteRaw://./request.http
app.test/submit resWrite://./reply.json resWriteRaw://./reply.http
```

`Write` 保存正文，`WriteRaw` 还保存起始行和头部。GET 等无请求体的方法和 204 等无响应体的状态只生成对应的 Raw 文件。文件名会拼接匹配条件之后的路径。比如 `app.test/api/ resWrite://./reply/` 命中 `/api/user/info.json`，201 响应会保存到 `reply/user/info.json.201`。200 响应不加状态码。若要固定文件名，可用 `$app.test/submit` 精确匹配。

- **选择文本目录** 会保存解码后的正文和报文头，保留完整字段。单份最多 24 MiB，收集中的副本合计最多 48 MiB，跳过多段表单。
- **选择原文目录** 会将解压后的正文流式写入磁盘，保留原始编码、查询和报文头的原始值。Raw 文件呈现代理处理后的 HTTP 报文，不能还原 TLS 密文或 HTTP 分块边界。

默认保留重名文件。与 2.9.85 一样，`enable://forceReqWrite` 同时允许覆盖请求和响应文件。写入仅限选定目录，拒绝目录越界和可执行文件名。

### 网页日志和元素检查

```txt
app.test 127.0.0.1:8080 log://demo weinre://demo
```

命中规则的网页日志默认可以由 Agent 读取，见 [读取自己浏览器的控制台](#读取自己浏览器的控制台)。在 **代理设置** 关闭「读取网页日志」后，用 `log` 指定要读取的网页。`weinre` 用于元素检查，打开 **网络工具 → 元素检查** 可以点选元素，查看尺寸与样式。点 **打开 Weinre** 可以使用独立的 Weinre 2 客户端。客户端与页面分别使用独立通道，仅在 Weinre 窗口打开期间连接。

`weinre` 只支持映射到本机服务和本地模拟的网页，带 CSP 响应头的网页不处理，最多展示 300 个元素。

### 插件变量与管道

在规则资源创建名为 `format` 的数据管道，把以下规则写入编辑器。

```txt
%format.env=dev
app.test/api %format=local pipe://format(preview)
```

```js
if (phase === 'res' && typeof body === 'string') {
  return body.replace('origin', pipeValue)
}
return null
```

同名脚本可以通过 `globalPluginVars` 读取全局字符串数组，通过 `pluginVars` 读取命中行上的数组。管道参数为 `pipeValue`。HTTP 文本阶段 `req` 和 `res` 接收正文字符串 `body`，返回新字符串或 `null` 原样通过。WebSocket 和隧道阶段 `wsSend`、`wsReceive`、`tunnelSend`、`tunnelReceive` 接收 `bytes`，返回字节数组或 `null`。每块最多 16 KiB，块边界与消息帧边界可能不同。这些是 QuickJS 脚本的参数。

#### 本地 Node 插件

在 **规则资源 → 加载本地插件** 选择包含 `package.json` 且已安装依赖的插件目录。包名形如 `whistle.demo`。插件在独立线程内以当前用户的系统权限运行，只加载可信的本地包。规则文本本身不能安装或启动外部模块。卸载、切换环境或退出应用会终止插件。

```txt
%demo.env=dev
app.test/api %demo=local pipe://demo(preview)
app.test/api whistle.demo://staging
api.test sniCallback://demo(dev)
```

- `rulesServer`、`reqRulesServer`、`resRulesServer` 可以返回当前阶段的请求或响应改写规则。支持纯文本以及含 `rules` 和 `values` 的 JSON。`req.originalReq` 包含规则参数、插件变量、原始地址及请求头。
- HTTP 支持 `reqRead`、`reqWrite`、`resRead`、`resWrite` 的 `request` 回调。WebSocket 与隧道支持 `wsReqRead`、`tunnelReqRead` 等对应的四个 `connect` 回调。WebSocket 插件处理解帧后的文本和二进制消息。
- `sniCallback` 可以返回 PEM 证书与私钥。当前插件接口没有实现 Whistle 的插件管理页、远程安装、完整存储接口或所有辅助 API。

### TLS 与站点证书

```txt
api.test tlsOptions://minVersion=TLSv1.2&maxVersion=TLSv1.3
api.test sniCallback://choose(dev)
```

`tlsOptions` 设置上游连接。支持 TLS 1.2 和 1.3、密码套件、`servername`、CA、客户端证书与私钥或 PFX，保留服务端证书和原主机名校验。文件路径相对于已选定的资源目录，不从远端下载配置。

`sniCallback` 用于 HTTPS 范围里的站点。在规则资源创建名为 `choose` 的站点证书脚本，读取 `servername` 和 `sniValue`，返回 `{cert:"site.crt",key:"site.key"}` 或 `null` 使用当前调试证书。证书需匹配站点、私钥及有效期。

## 手机调试

用数据线连接 Android 手机并允许 USB 调试。左边是手机整机画面，可以直接点击和滑动。右边是当前网页的开发者工具和手机的请求。

- 手机上打开网页或切换 App 时，**控制台** 会自动接入正在显示的网页，日志、元素、样式和源代码都在里面。
- 点开发者工具左上角的选择按钮，再把鼠标移到手机画面的网页上，会标出对应元素的名称、尺寸和边距，点击后在元素面板里选中。
- App 要开放网页调试才能接入。微信先用它扫「开启微信调试」里的二维码，再重新打开网页。QQ、夸克等没有开放，只能看画面和经过代理的请求。切到这些 App 时，之前接入的网页会保留。
- 地址栏右侧的下拉按钮列出手机上打开的网页和在这里打开过的网址，点选即可切换或重新打开。
- 在网址栏旁边选择浏览器，会用它打开网址并接入调试。微信不能由电脑直接打开网址，点网址栏右侧的二维码图标，用微信扫码打开。
- 要看到 HTTPS 请求，先打开 **允许 HTTPS**，再在手机操作菜单点「推送证书到手机」，按弹窗里的步骤推送并在手机上安装，Android 11 起系统不允许由电脑代装。装好后点「检查证书」，查看网址栏里选中的浏览器是否生效，每个浏览器要分别检查。微信等 App 可以把检测地址发进去点开，每个 App 的结果分开显示。

### iPhone 和 Wi-Fi 手机

iPhone 不支持 ADB，通过 Wi-Fi 接入，可以查看请求、规则效果和网页日志，不能显示手机画面或使用开发者工具。

1. 打开 **允许 HTTPS** 并选好站点，手机和电脑连接同一个 Wi-Fi。
2. 在 **手机调试 → 更多 → Wi-Fi 代理（iPhone）** 选择电脑正在用的网卡，点「开始配对」，用手机相机扫码。
3. 按手机上的步骤安装证书、打开证书信任、填写自动代理地址，再点「检查当前浏览器」。iPhone 只有 Safari 能安装证书。
4. 证书检查结果和命中规则的网页日志显示在弹窗里，请求在 **网络抓取** 里查看。

自动代理地址使用固定端口 8898，端口被占用时会改变。

### macOS

- 用 `brew install --cask android-platform-tools` 安装 ADB。
- 安装证书时系统会要求输入登录密码，证书只对当前用户的 HTTPS 生效。
- 系统代理会设置全部已启用的网络服务，关闭或退出时恢复。需要管理员账号。已有自动配置脚本或只设了 SOCKS 时不会接管。

## 网络抓取

- 选择请求查看概览、请求头、响应头和正文。文本会尝试按 JSON 格式化，图片可预览原始尺寸。
- 标题旁的 **记录范围** 决定记录哪些请求。「只记录相关请求」包括命中规则的请求和已解密的 HTTPS 站点，调试浏览器的请求始终记录。「记录全部请求」包括所有经过 WAVELOCK 的请求。系统代理没有接入的网站不经过 WAVELOCK，两种方式都不会记录。
- 右键请求可筛选域名、定位规则或创建规则。`Ctrl` 点选、`Shift` 连选后可批量复制地址。**暂停记录** 期间已启用的规则继续生效。
- 保留最近 500 条记录。单份正文预览上限为 32 MiB，超过 64 KiB 的预览加密暂存，缓存总预算为 512 MiB。JSON 字段修改单独限制为 64 KiB。导出或分享前请检查敏感信息。

点侧栏 **网络工具**，或 **网络抓取** 工具栏里的同名按钮，可以构造请求、查看 WebSocket 消息帧、检查元素、设置断点、导入或导出 HAR 1.2。右键请求可编辑并重放。重放使用已记录的请求内容。断点 60 秒后自动放行。HAR 包含可用的文本和栅格图片，导入只添加历史记录，超过 500 条时较早记录会被淘汰。

Wi-Fi 代理只在所选的局域网网卡监听，只允许首台扫码手机的 IP 访问，点「停止 Wi-Fi 代理」、停止本机代理或退出应用后关闭。请只在可信网络内使用。手机需要单独信任根证书，用完后移除证书，并关闭手机上的代理设置。忽略系统代理或固定证书的应用可能无法调试。

### 上游选择与弱网模拟

在规则资源导入 `route.pac`，使用 `app.test pac://{route.pac}`。也可在已选资源目录放置文件，使用 `pac://./route.pac`。上游 PAC 接收改写后的网址和主机名，显式代理优先。与主机映射组合时加 `enable://proxyHost`。支持 `DIRECT`、单个 `PROXY`、`HTTP`、`HTTPS`、`SOCKS` 或 `SOCKS5`，代理后可追加 `; DIRECT`。脚本限 512 KiB，在隔离环境中运行，支持域名、通配符和 IPv4 网段判断，暂不联网下载脚本或查询 DNS。

`app.test reqSpeed://128 resSpeed://512 resDelay://300` 将 HTTP 上传和下载分别限制在 128 和 512 kbit/s，并延迟响应 300 毫秒。

右键活动的 101 请求打开「消息帧」。发送和接收可分别暂停、放行一条、恢复或忽略。`enable://pauseSend|pauseReceive` 仅对有记录的连接暂停，清空或淘汰记录会恢复转发。`enable://ignoreSend` 和 `enable://ignoreReceive` 会在握手时关闭压缩协商。已经压缩的连接不支持中途忽略。暂停刷新只冻结列表。

在「网络抓取」选择 **WS**，点开 101 请求的 **消息帧**。可按方向、类型或内容筛选，选择一条展开 JSON、原文或十六进制。每条连接保留最近 200 条消息，清空消息不会断开连接。

在活动连接中选择服务端或客户端，输入文本、JSON、Hex 或 Ping，按 `Ctrl+Enter` 发送。手动消息独立于暂停和忽略设置。「编辑重发」只填入草稿。截断的消息不能直接重发。文本预览最多 8192 个字符，二进制预览最多 8192 字节，单次发送上限为 256 KiB，Ping 上限为 125 字节。

## Agent 接入（MCP）

在侧栏 **Agent 接入** 选择 **只读** 或 **可操作**。需要下次启动自动连接时，勾选 **启动时自动接入**。

1. Codex 用户复制界面生成的命令，在 PowerShell 执行一次并新开会话。其他客户端可合并界面提供的 JSON 配置。
2. 让 Agent 调用 `wavelock_status`，核对当前环境、端口和权限。可以先让它检查某个网址会命中哪条规则。
3. 写入规则时使用最新的 `profileId` 和 `revision`。涉及证书、系统代理、删除或导出等敏感操作需要桌面确认。

`wavelock_debug_status` 和 `wavelock_frames` 可读取调试与消息转发状态。`wavelock_frame_flow`、`wavelock_compose`、`wavelock_replay`、`wavelock_breakpoint`、`wavelock_resume`、`wavelock_har_import`、`wavelock_har_export` 和 `wavelock_phone_proxy` 需要桌面确认。

开发版入口为 `out/main/mcp.js`，通过本机管道连接正在运行的工作台。移动项目后请更新客户端配置。只向可信的本机客户端开放权限。

### 临时规则

`wavelock_rules_override` 把一段规则前置于当前环境，对所有经过 WAVELOCK 的客户端立即生效，优先于环境原文。默认 30 分钟后自动撤销，最长 240 分钟，最多同时 8 段。临时规则只在内存中，不改动原文和 `revision`，退出应用即消失。`wavelock_rules_overrides` 查看，`wavelock_rules_override_clear` 撤销。

### 调试浏览器

点侧栏 **调试浏览器** 会在 WAVELOCK 里打开浏览器，支持多标签页、右键菜单和开发者工具。`Ctrl+L` 定位到地址栏，`F5` 刷新，`F12` 打开或关闭开发者工具。可以 **分离窗口**，也可以换成本机的 Chrome 或 Edge，Cookie 和登录状态会一起带过去。Agent 用 `wavelock_browser_launch` 打开的是同一个会话，未指定 `page` 时操作用户当前看到的标签页。

默认使用 WAVELOCK 内置的浏览器。`channel` 传 `chrome` 或 `edge` 时使用本机安装的浏览器，也可以用环境变量 `WAVELOCK_BROWSER` 指定其他 Chromium 内核浏览器。有些网站可能拒绝在内置浏览器里登录，这时请换成 Chrome 或 Edge：

- 资料目录位于应用数据的 `managed-browser/profiles/<profile>`，与日常浏览器隔离，登录态在关闭后保留，便于复测。`wavelock_browser_profiles` 列出，`wavelock_browser_profile_clear` 经确认后删除。
- 默认使用当前代理规则：代理未运行时按已保存端口自动启动，`localhost` 等本机地址也走规则，不需要安装浏览器扩展。`bypass` 列出直连的主机，例如 `*.example.com`。`useProxy: false` 时直连，只做页面调试。
- 使用 Chrome 或 Edge 时，通过调试管道（`--remote-debugging-pipe`）控制，不开放调试端口。启动参数不含自动化标记。
- 页面请求以 **调试浏览器** 来源记录，包括直连、浏览器缓存、CORS 失败和模拟响应，`source: 'managed'` 可筛选。请求头值、Cookie 和正文完整记录。

页面操作：`page_snapshot` 返回无障碍树，交互元素带 `ref`；`page_click`、`page_fill`、`page_press` 按 `ref`、CSS 选择器或可见文字定位，点击前检查遮挡；`page_wait` 等待元素、文字、地址、加载或网络空闲；`requests_wait` 等待指定请求完成；`page_navigate`、`page_tabs`、`page_viewport`、`page_dialog` 控制页面；`page_screenshot` 保存截图并可内联返回；`page_console` 读取控制台输出和异常；`page_cookies` 返回 Cookie 的名称、域、路径、属性和值。`page_eval` 能读取登录态，每次需要桌面确认。

`wavelock_mock_set` 只作用于调试浏览器，在请求发出前拦截，可返回指定状态码和 JSON 或文本，模拟延迟、断网、连接重置、超时，并限定方法、命中次数和有效期，自动应答跨域预检。需要对所有客户端生效时改用临时规则，例如 `api.test/v1/user statusCode://500`。

一个典型流程：

1. 需要时 `wavelock_rules_override` 把线上域名临时转到本地项目。
2. 用户点击侧栏 **调试浏览器**，或 Agent 调用 `wavelock_browser_launch`（可传 `url`、`profile`、`bypass`）。首次需要登录时由用户在窗口中完成。
3. `wavelock_page_snapshot` 取得 `ref`，`page_fill`、`page_click` 操作，`requests_wait` 等待提交接口，`request_detail` 核对请求和响应。
4. 用 `mock_set` 模拟失败或延迟，复查界面处理，`page_console` 查看报错。
5. 结束后 `wavelock_browser_close`、`wavelock_rules_override_clear`。

### 操作录制

自己操作一遍，把整个过程交给 Agent 分析。在 **调试浏览器** 或 **手机调试** 点「录制」，操作完再点一次停止，然后点「复制给 Agent」粘贴过去。手机要先在「网页画面」里选中一个网页。

- 会录下点击、输入、按键、滚动、滑动、拖动、页面跳转、对话框、网络请求和控制台日志。同时只能录一份，最长 30 分钟。
- 默认不截图。排查样式错乱、白屏等画面问题时，在录制列表右上角打开「录制时截图」，从下次录制开始生效。Agent 自己录时传 `shots: true`。
- 网页自己取消的请求和被浏览器拦下的统计打点不算报错。没有文字的按钮会附上类名、图标名和附近的文字，输入框的占位文字单独记录，不当作名称。
- Agent 用 `wavelock_trace_read` 按时间读取，用 `wavelock_trace_detail` 展开请求正文，用 `wavelock_trace_list` 查看以前的录制。允许操作时也能用 `wavelock_trace_start` 和 `wavelock_trace_stop` 自己录。
- 每份录制是应用数据 `recordings/` 下的一个文件夹：`timeline.json` 是时间线，`bodies/` 是请求和响应，开启截图时还有 `shots/`。没有接入 MCP 的 Agent 可以直接读文件夹。录制会一直保留，直到你在录制列表里删除。
- 密码框只记录填写过，不记录内容，请求里名称像密码的字段也会隐藏。Cookie 不会录下。请求里的令牌等登录凭据留在本机的录制里，导出时默认去掉，网址里的设备标识和长串随机参数也会隐藏。网页正文、截图和其他输入内容会原样保留，分享前请检查。
- `after` 表示 3 秒内的上一步操作，只按时间推断。成功的脚本、样式和图片请求只有摘要，没有正文。独立进程的跨站 iframe 和手机整机画面里的操作录不到。

### 读取自己浏览器的控制台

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

### USB 手机

Agent 可以直接操作通过 USB 连接的 Android 手机上的网页。手机需要开启 USB 调试并保持解锁，电脑需要安装 ADB（`winget install Google.PlatformTools`）。支持手机 Chrome 和已开启调试的 App 内网页（WebView）。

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

## 常见问题

| 现象 | 优先检查 |
| --- | --- |
| 完全看不到请求 | 确认已启动代理、客户端已接入、规则域名正确，再检查记录范围、筛选项和暂停状态。系统代理只接入规则里的域名和 HTTPS 范围里的站点。 |
| 只有 CONNECT 200 | 隧道已建立。检查 HTTPS 开关、证书信任、来源域名与端口，重新建立连接后再查看。 |
| 出现 ECONNREFUSED | 确认目标服务已启动。示例中 8080 是项目端口，8899 是代理监听端口。 |
| Vite 拒绝访问 | 在项目的 `server.allowedHosts` 中加入实际开发域名。 |
| MCP 提示 OFFLINE | 检查工作台、Agent 接入开关和客户端配置路径。代理监听和 MCP 连接可分别运行。 |
| `error during start dev server and electron app: Error: Electron uninstall` | Electron 二进制缺失，见下方说明。 |

### Electron uninstall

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

## 开发与验证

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
| `npm run test:phone-network` | 用模拟的 ADB 验证手机自动接入和「网络」标签，不需要手机 |
| `npm run package:win` | 生成 `release/WAVELOCK-<版本号>/` 便携目录 |
| `npm run package:mac` | 在 macOS 上生成 `release/WAVELOCK-<版本号>-mac-<芯片>/`，包含 `WAVELOCK.app` 和 dmg，芯片类型跟随当前电脑。默认使用临时签名，有 Apple 开发者证书时用 `WAVELOCK_SIGN_IDENTITY` 指定 |

依赖、构建输出、调试截图、日志、证书和本机配置不进入版本库。
