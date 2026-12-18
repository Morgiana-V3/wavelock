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
    body: '在「代理规则」添加域名，打开侧栏「系统代理」。浏览器或游戏内网页跟随 Windows 代理时，刷新即可。只有启用规则的域名会接入。停止代理或退出时恢复原设置。'
  },
  {
    title: '接入游戏内网页',
    body: '使用 HTTPS 的网页还要打开「允许 HTTPS」。可重开游戏内网页，让它重新读取代理设置。自带网络配置的游戏需要在应用内选择代理。只需单个浏览器时，可在「接入方式」选扩展。'
  },
  {
    title: '调试 HTTPS',
    body: '打开侧栏「允许 HTTPS」，首次使用按提示安装根证书。默认跟随已启用规则的具体来源，忽略通配符、HTTP 专用规则和忽略规则。在「HTTPS 范围」可切换为手动指定站点。'
  },
  {
    title: '用 HTTPS 打开本地项目',
    body: '在「HTTPS 范围」输入 localhost:5173 等本地地址并应用。点击「打开项目」访问 HTTPS 入口，无需扩展。'
  },
  {
    title: '查看请求与修改响应',
    body: '在「网络请求」按来源、规则或网址筛选。选中接口，点击「响应 → 修改响应」。暂停记录不会停用规则。'
  },
  {
    title: '右键快捷操作',
    body: '右键规则可查看命中请求，右键请求可定位规则、标记或按域名筛选。Ctrl 或 Shift 多选后可以批量复制或标记，右键表头可排序。右键字段、正文或图片可复制对应内容。标记随本次记录保留。'
  },
  {
    title: '管理调试证书',
    body: '侧栏「允许 HTTPS」控制本机代理。当前 Windows 用户只需安装一次根证书，所有项目共用。仅解密已选站点，关闭后保留证书。在「HTTPS 范围 → 管理证书」可移除信任或导出公有证书。'
  },
  {
    title: '编辑规则文本',
    body: '点规则页右上角的问号查看并复制规则示例。Tab 插入 4 个空格，Shift+Tab 减少缩进，Ctrl+/ 切换注释。修改自动保存，列表按行同步。'
  },
  {
    title: '创建代理规则',
    body: '点「新建规则」。连接指定 IP 或端口用「域名映射」。本地开发服务支持自动回退到 HTTP / WS。点「更多匹配条件」可排除路径或设置上游代理。改协议或目录用「URL 转发」，模拟 JSON 用「模拟响应」。也可选「仅记录」或「忽略请求」。'
  },
  {
    title: '批量导入与检查',
    body: '在「批量导入」里粘贴两列表格、规则原文或拖入 .txt、.json 文件。同一目标可一键补齐。点「检查网址」预览匹配到的操作。只导入可信来源的规则。'
  },
  {
    title: '独立窗口与手机调试',
    body: '在「网络请求」点「独立窗口」，可打开网址或本地示例。点击「手机调试」可共享本机测试网页。结束独立调试会关闭共享，本机代理继续运行。'
  },
  {
    title: '快捷键',
    body: 'Ctrl + F 搜索当前页面。在独立窗口或「网络请求」按 F12 或 Ctrl + Shift + I 打开网页开发者工具。网络页按 F5 刷新独立窗口。'
  },
  {
    title: '数据保留',
    body:
      '仅保留最近 ' +
      limit.requests +
      ' 条请求，退出应用时清空。结束独立调试会移除本次窗口和手机记录。规则和最近站点保存在本机。不要把密钥保存进 Mock。'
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
