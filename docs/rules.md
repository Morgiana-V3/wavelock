# 规则手册

[← 返回首页](../README.md)

规则的写法、组合方式和进阶用法。刚开始用的话，看完「基本写法」就够了。

## 基本写法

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

## 组合规则与资源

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

## 请求、跳转与标记

```txt
app.test/api auth://{devAuth} forwardedFor://192.0.2.10
app.test/old locationHref://replace:../new
app.test/api style://color=@176640&bgColor=@e8f5ec&fontStyle=italic
```

- `auth` 使用 HTTP Basic。可直接写 `auth://dev:demo`，或将 `dev:demo` 保存为名为 `devAuth` 的规则资源。与 2.9.85 的实际行为一致，单独用户名不会自动补冒号，查询串和内嵌 JSON 也会整体编码。使用 `auth://./dev.json` 可以读取资源目录中的 `username`、`password` 字段。请勿把真实口令提交到仓库，也不要把认证文件放在 `file` 映射公开的路径。
- `forwardedFor` 设置 `X-Forwarded-For`，填入 IP 或用反引号包住 `${clientIp}` 使用来访地址。
- `locationHref` 返回一段浏览器跳转代码。相对路径按当前请求地址解析，`replace:` 会替换当前历史记录。需要 HTTP 302 时用 `redirect`。
- `style` 标记网络列表中命中的请求。十六进制颜色以 `@` 开头，也可以用颜色名。

## 保存报文

在 **规则资源** 选择本次使用的报文保存目录。输出目录与资源目录不能互相包含，切换环境后需重新选择。

```txt
app.test/submit reqWrite://./request.json reqWriteRaw://./request.http
app.test/submit resWrite://./reply.json resWriteRaw://./reply.http
```

`Write` 保存正文，`WriteRaw` 还保存起始行和头部。GET 等无请求体的方法和 204 等无响应体的状态只生成对应的 Raw 文件。文件名会拼接匹配条件之后的路径。比如 `app.test/api/ resWrite://./reply/` 命中 `/api/user/info.json`，201 响应会保存到 `reply/user/info.json.201`。200 响应不加状态码。若要固定文件名，可用 `$app.test/submit` 精确匹配。

- **选择文本目录** 会保存解码后的正文和报文头，保留完整字段。单份最多 24 MiB，收集中的副本合计最多 48 MiB，跳过多段表单。
- **选择原文目录** 会将解压后的正文流式写入磁盘，保留原始编码、查询和报文头的原始值。Raw 文件呈现代理处理后的 HTTP 报文，不能还原 TLS 密文或 HTTP 分块边界。

默认保留重名文件。与 2.9.85 一样，`enable://forceReqWrite` 同时允许覆盖请求和响应文件。写入仅限选定目录，拒绝目录越界和可执行文件名。

## 网页日志和元素检查

```txt
app.test 127.0.0.1:8080 log://demo weinre://demo
```

命中规则的网页日志默认可以由 Agent 读取，见 [读取自己浏览器的控制台](agent.md#读取自己浏览器的控制台)。在 **代理设置** 关闭「读取网页日志」后，用 `log` 指定要读取的网页。`weinre` 用于元素检查，打开 **网络工具 → 元素检查** 可以点选元素，查看尺寸与样式。点 **打开 Weinre** 可以使用独立的 Weinre 2 客户端。客户端与页面分别使用独立通道，仅在 Weinre 窗口打开期间连接。

`weinre` 只支持映射到本机服务和本地模拟的网页，带 CSP 响应头的网页不处理，最多展示 300 个元素。

## 插件变量与管道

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

### 本地 Node 插件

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

## TLS 与站点证书

```txt
api.test tlsOptions://minVersion=TLSv1.2&maxVersion=TLSv1.3
api.test sniCallback://choose(dev)
```

`tlsOptions` 设置上游连接。支持 TLS 1.2 和 1.3、密码套件、`servername`、CA、客户端证书与私钥或 PFX，保留服务端证书和原主机名校验。文件路径相对于已选定的资源目录，不从远端下载配置。

`sniCallback` 用于 HTTPS 范围里的站点。在规则资源创建名为 `choose` 的站点证书脚本，读取 `servername` 和 `sniValue`，返回 `{cert:"site.crt",key:"site.key"}` 或 `null` 使用当前调试证书。证书需匹配站点、私钥及有效期。
