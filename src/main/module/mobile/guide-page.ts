/** 手机扫码后看到的接入步骤。iPhone 只有 Safari 能安装证书，其他 App 里要先提示换浏览器。 */
type Options = { agent: string; origin: string; app: string }

const style = `body{max-width:560px;margin:0 auto;padding:24px 20px 48px;font:16px/1.7 system-ui,sans-serif;color:#1d1d1f}
h1{margin:0 0 4px;font-size:22px}h2{margin:28px 0 6px;font-size:17px}p{margin:6px 0;color:#5c5c63}
.btn{display:block;width:100%;box-sizing:border-box;margin:10px 0;padding:12px;border:0;border-radius:10px;background:#1d1d1f;color:#fff;font:600 16px/1.4 system-ui;text-align:center;text-decoration:none}
.warn{padding:10px 14px;border-radius:10px;background:#fff3d6;color:#6b4a00}
code{display:block;padding:10px 12px;border-radius:10px;background:#f2f2f4;font:14px/1.6 ui-monospace,monospace;color:#1d1d1f;overflow-wrap:anywhere;-webkit-user-select:all;user-select:all}`

const createGuide = ({ agent, origin, app }: Options) => {
  // iPad 默认使用电脑版 UA，只能和 Mac 一起判断。
  const isApple = /iPhone|iPad|Macintosh/.test(agent)
  const pac = origin + '/proxy.pac'
  const needsSafari = isApple && app !== 'Safari'
  const install = isApple
    ? `<p>点下面的按钮，在弹窗里选「允许」。</p>
<a class="btn" href="/ca.cer">下载证书</a>
<p>打开「设置」，点顶部的「已下载描述文件」，再点「安装」。</p>
<h2>2. 打开证书信任</h2>
<p>进入「设置 → 通用 → 关于本机 → 证书信任设置」，打开 WAVELOCK Dev 右侧的开关。只安装不打开，网页仍会提示不安全。</p>`
    : `<p>下载后，在手机设置里搜索「CA 证书」，选这个文件安装。</p>
<a class="btn" href="/ca.cer">下载证书</a>`
  const proxy = isApple
    ? '进入「设置 → 无线局域网」，点当前 Wi-Fi 右侧的 ⓘ，再选「配置代理 → 自动」，在 URL 里填写：'
    : '进入当前 Wi-Fi 的高级设置，把代理改为「自动」，填写：'
  const next = isApple ? 3 : 2
  return `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>WAVELOCK</title><style>${style}</style>
<h1>已连接 WAVELOCK</h1><p>按下面的步骤设置一次，就能在电脑上查看这台手机的请求。</p>
${needsSafari ? `<p class="warn">iPhone 只有 Safari 能安装证书。请复制这个地址，用 Safari 打开：</p><code>${origin}/</code>` : ''}
<h2>1. 安装证书</h2>${install}
<h2>${next}. 设置代理</h2><p>${proxy}</p><code>${pac}</code>
<h2>${next + 1}. 检查证书</h2>
<a class="btn" href="/check">检查当前浏览器</a>
<p>检查微信或其他 App：把下面的地址发到 App 里再点开。</p><code>${origin}/check</code>
<h2>用完以后</h2><p>把 Wi-Fi 的代理改回「关闭」，并删除 WAVELOCK Dev 证书。</p></html>`
}

export { createGuide }
