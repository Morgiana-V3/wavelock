<template>
  <Dialog
    title="使用说明"
    @close="emit('close')"
  >
    <div class="view--guide-dialog">
      <details
        v-for="topic in topics"
        :key="topic.title"
        name="guide"
        class="topic"
      >
        <summary class="form--summary topic-title">{{ topic.title }}</summary>
        <p class="description">{{ topic.body }}</p>
      </details>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 两个工作页及其接入选项的简明操作说明。 */
import { limit } from '@/config/limit'
import Dialog from '@/renderer/component/Dialog.vue'

const emit = defineEmits<{ close: [] }>()
const topics = [
  {
    title: '让代理规则生效',
    body: '在「代理规则」添加域名并保存，再打开侧栏的「系统代理」。跟随 Windows 代理的浏览器和游戏内网页，刷新后就会生效。只接入规则里的域名和「HTTPS 范围」里的站点。停止代理或退出时恢复原设置。'
  },
  {
    title: '接入游戏内网页',
    body: '网页使用 HTTPS 时，还要打开「允许 HTTPS」。没有生效时，重新打开游戏内网页，让它重新读取代理设置。有自己网络设置的游戏，需要在游戏里填写代理。只想接入一个浏览器时，可以在侧栏「设置」里安装浏览器扩展。'
  },
  {
    title: '调试 HTTPS',
    body: '打开侧栏的「允许 HTTPS」，首次使用按提示安装根证书。默认解密已启用规则里写明的域名，不含通配符、仅限 HTTP 的规则和「忽略请求」。点它右侧的「HTTPS 范围」，可以改成手动指定站点。'
  },
  {
    title: '用 HTTPS 打开本地项目',
    body: '在「HTTPS 范围」输入 localhost:5173 这样的本地地址并应用，再点「打开项目」，就能用 HTTPS 访问。'
  },
  {
    title: '查看请求与修改响应',
    body: '在「网络请求」可以按来源、规则或网址筛选。选中一个接口，点「响应 → 修改响应」。看不到请求时，检查标题旁的「记录范围」。暂停记录不会停用规则。'
  },
  {
    title: '右键快捷操作',
    body: '右键规则可以查看它命中的请求。右键请求可以定位规则、标记或按域名筛选。按住 Ctrl 或 Shift 多选后，可以批量复制或标记。右键字段、正文或图片可以复制内容。清空记录后标记也会清除。'
  },
  {
    title: '管理调试证书',
    body: '根证书只需安装一次，所有项目共用。只解密「HTTPS 范围」里的站点。关闭「允许 HTTPS」后证书仍会保留，可以在「HTTPS 范围 → 管理证书」里移除信任或导出公开证书。'
  },
  {
    title: '编辑规则文本',
    body: '点规则页右上角的问号查看并复制规则示例。Tab 插入 4 个空格，Shift+Tab 减少缩进，Ctrl+/ 切换注释。改完按 Ctrl+S 或点「保存」生效，规则列表会同步更新。'
  },
  {
    title: '创建代理规则',
    body: '点「新建规则」。要连接指定的 IP 或端口，选「域名映射」。要改协议或目录，选「URL 转发」。要返回固定的 JSON，选「模拟响应」。也可以选「仅记录」或「忽略请求」。点「更多匹配条件」可以排除路径或设置上游代理。'
  },
  {
    title: '批量导入与检查',
    body: '在「批量导入」里粘贴两列表格、规则原文或拖入 .txt、.json 文件。同一目标可一键补齐。点「检查网址」预览匹配到的操作。只导入可信来源的规则。'
  },
  {
    title: '使用调试浏览器',
    body: '点侧栏的「调试浏览器」，会在 WAVELOCK 里打开浏览器，自动使用当前规则，登录状态会保留，不影响你平时用的浏览器。可以分离成单独的窗口，也可以换成本机的 Chrome / Edge。'
  },
  {
    title: '查看网页日志',
    body: '有些 WebView 和游戏内网页打不开开发者工具。让它经过 WAVELOCK 并命中规则，刷新后就能在「控制台」看到日志和报错。HTTPS 网页还要打开「允许 HTTPS」，并让 App 信任证书。只匹配到 * 等全局规则的网页不会抓取。不需要时可以关掉右上角的「自动抓取」。'
  },
  {
    title: '调试手机网页',
    body: '用数据线连接 Android 手机并允许 USB 调试，在「手机调试」里可以查看和操作手机画面，读取控制台和请求。点「开启 USB 代理」后，手机的请求会应用当前规则，以后插上这台手机会自动接入。没有数据线时，可以在右上角的菜单里选「Wi-Fi 代理」。'
  },
  {
    title: '录制操作给 Agent',
    body: '在「调试浏览器」或「手机调试」点「录制」，操作一遍后再点一次停止。操作、请求和报错会按时间保存，点「复制给 Agent」粘贴过去就能分析。密码不会记录。排查样式问题时可以在录制列表里打开「录制时截图」。录制只保存在这台电脑上，不需要时可以在录制列表里删除。'
  },
  {
    title: '快捷键',
    body: 'Ctrl+1 到 Ctrl+5 切换五个页面，Ctrl+F 搜索，Ctrl+Shift+L 切换亮色和暗色。在请求列表按 ↑ ↓ 切换请求。在调试浏览器里，Ctrl+L 定位到地址栏，F5 刷新，F12 打开或关闭开发者工具。'
  },
  {
    title: '数据保留',
    body:
      '仅保留最近 ' +
      limit.requests +
      ' 条请求，退出时清空。操作录制会一直保留，直到你删除。规则保存在本机，不会上传。请不要把密码或密钥写进模拟响应。'
  }
]
</script>
<style lang="less" scoped>
.view--guide-dialog {
  font-size: 13px;
  line-height: 1.8;
  color: var(--muted);

  .topic {
    & + .topic {
      border-top: var(--hairline);
    }

    .topic-title {
      width: 100%;
      padding: 11px 0;
      font: 500 14px/1.5 var(--body);
      color: var(--ink);
      gap: 12px;
    }

    .description {
      padding: 0 12px 14px 21px;
    }
  }
}
</style>
