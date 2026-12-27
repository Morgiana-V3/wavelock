<template>
  <Dialog
    class="view--rule-help"
    title="规则速查"
    is-wide
    @close="emit('close')"
  >
    <p class="intro">用空格或 Tab 分隔匹配条件和操作。一行可以写多个操作。</p>
    <div class="legend">
      <span class="rule-pattern">匹配条件</span>
      <span class="rule-target">目标地址</span>
      <span class="rule-directive">指令</span>
      <span class="rule-modifier">过滤条件与行属性</span>
      <span class="is-comment"># 注释</span>
    </div>
    <div
      v-for="item in examples"
      :key="item.title"
      class="example"
    >
      <div class="body">
        <div class="summary">
          <strong>{{ item.title }}</strong>
          <span>{{ item.note }}</span>
        </div>
        <code>{{ item.code }}</code>
      </div>
      <button
        type="button"
        class="copy-btn"
        :aria-label="'复制' + item.title + '示例'"
        data-tip="复制示例"
        @click="copy(item.code, '已复制规则')"
      >
        <Copy :size="15" />
      </button>
    </div>
    <p class="note">同一请求可命中多行。多条普通域名映射按顺序取第一条。行首加 # 停用，行尾加 # 写备注。</p>
    <div class="shortcuts">
      <span>
        <kbd>Tab</kbd>
        缩进 4 个空格
      </span>
      <span>
        <kbd>Shift + Tab</kbd>
        减少缩进
      </span>
      <span>
        <kbd>Ctrl + /</kbd>
        切换注释
      </span>
      <span>
        <kbd>Ctrl + S</kbd>
        立即保存
      </span>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 工具栏问号打开的规则示例，只复制原文，不改动当前环境。 */
import { Copy } from 'lucide-vue-next'
import Dialog from '@/renderer/component/Dialog.vue'
import { copy } from '@/renderer/tool/copy'

const emit = defineEmits<{ close: [] }>()
const examples = [
  {
    title: '域名映射',
    note: '保留原域名，连接本机 8080 端口',
    code: 'app.test 127.0.0.1:8080'
  },
  {
    title: '目录转发',
    note: '将 /api/user 转发到 /mock/user',
    code: 'app.test/api/ http://localhost:8080/mock/'
  },
  {
    title: '排除路径',
    note: '/shared/ 下的请求跳过这条映射',
    code: 'app.test 127.0.0.1:8080 excludeFilter://*/shared/*'
  },
  {
    title: '模拟响应',
    note: '$ 精确匹配路径，只对 GET 返回 200 和 JSON',
    code: '$app.test/user statusCode://200 resType://json resBody://({"id":1}) includeFilter://m:GET'
  },
  {
    title: 'WebSocket',
    note: '把加密连接转到本机 WS 服务，需开启 HTTPS',
    code: 'wss://app.test ws://127.0.0.1:8080'
  },
  {
    title: '按路径转发',
    note: '单星号捕获一段，双星号可跨目录，三星号包含查询串',
    code: '^app.test/user/*/info http://localhost:8080/mock/$1'
  },
  {
    title: '跳过映射',
    note: '访问 /shared/ 时跳过 host，其他操作继续生效',
    code: 'app.test/shared/ skip://host'
  },
  {
    title: '按响应状态修改',
    note: '仅为 201 的 JSON 响应添加字段',
    code: 'app.test/api resMerge://({"dev":true}) includeFilter://s:201'
  },
  {
    title: '网页日志和元素检查',
    note: '命中规则的网页会自动出现在「控制台」。关闭自动抓取后，用 log 指定网页。weinre 只用于本机网页，在「网络工具 → 元素检查」查看',
    code: 'app.test 127.0.0.1:8080 log://demo weinre://demo'
  },
  {
    title: '保存和标记',
    note: '在规则资源选择文本或原文目录。Raw 同时保存起始行和头部',
    code: 'app.test/api reqWrite://./request.txt resWriteRaw://./reply.http style://color=@176640'
  },
  {
    title: '数据管道',
    note: '在规则资源里创建名为 demo 的数据管道，可读取全局和当前请求的插件变量',
    code: '%demo=dev\napp.test %demo=preview pipe://demo'
  },
  {
    title: 'Node 插件',
    note: '在规则资源加载可信的 whistle.demo 插件目录后，按名称调用管道',
    code: 'app.test/api pipe://demo(preview)'
  },
  {
    title: '本地文件',
    note: '先在规则资源选择目录，再按文件路径读取',
    code: 'app.test/assets/ file://./'
  },
  {
    title: '请求断点',
    note: '在「网络工具 → 断点」修改或放行',
    code: 'app.test/api enable://breakRequest'
  },
  {
    title: '模板响应',
    note: '访问 /api?id=42 时，用 42 替换 {id}。xtpl 在文件不存在时请求原站',
    code: 'app.test/api tpl://({"id":"{id}"}) resType://json'
  },
  {
    title: '原始响应',
    note: '在规则资源导入包含状态行、响应头、空行和正文的文件。xrawfile 在文件不存在时请求原站',
    code: 'app.test/api rawfile://{reply.http}'
  },
  {
    title: '响应尾部字段',
    note: '在 HTTP/1.1 分块响应结束时发送，可在请求详情的响应页查看',
    code: 'app.test/api trailers://x-request-id=mock-42'
  },
  {
    title: '响应标注 IP',
    note: '在概览里显示指定的 IP，实际转发目标保持不变',
    code: 'app.test responseFor://192.0.2.8'
  },
  {
    title: '引用规则集',
    note: '在规则资源保存一组规则，reqRules 处理请求，resRules 只处理响应',
    code: 'app.test/api reqRules://{api.rules} resRules://{reply.rules}'
  },
  {
    title: '按类型替换正文',
    note: '仅替换 HTML，下载文件名设为 preview.html',
    code: 'app.test/page htmlBody://(<h1>Preview</h1>) attachment://preview.html'
  },
  {
    title: '弱网模拟',
    note: '上传 128 kbit/s，下载 512 kbit/s，响应延迟 300 毫秒',
    code: 'app.test reqSpeed://128 resSpeed://512 resDelay://300'
  },
  {
    title: '暂停 WebSocket 接收',
    note: '右键状态为 101 的请求打开「消息帧」，可以继续转发或放行一条',
    code: 'wss://app.test enable://pauseReceive'
  },
  {
    title: '上游 PAC',
    note: '在规则资源中导入 route.pac，根据目标网址选择上游',
    code: 'app.test pac://{route.pac}'
  },
  {
    title: '上游代理',
    note: '让域名映射和上游代理同时生效',
    code: 'app.test 192.0.2.10 proxy://127.0.0.1:7890 enable://proxyHost'
  }
]
</script>
<style lang="less" scoped>
.view--rule-help {
  .rule-colors();
  font: 13px/1.6 var(--body);
  color: var(--ink);
  .intro,
  .note,
  .summary span,
  .shortcuts {
    color: var(--muted);
  }
  .legend,
  .shortcuts,
  .summary {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 5px 14px;
  }
  .legend {
    margin: 10px 0 6px;
    padding: 9px 12px;
    border-radius: 6px;
    background: var(--soft);
  }
  .example {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 10px 0;
    border-bottom: var(--hairline);
  }
  .body {
    flex: 1;
    min-width: 0;
  }
  .summary {
    gap: 2px 10px;
    strong {
      font-weight: 600;
    }
    span {
      font-size: 12px;
    }
  }
  code {
    display: block;
    margin-top: 3px;
    font: 12px/1.55 var(--mono);
    overflow-wrap: anywhere;
  }
  .copy-btn {
    .icon-btn();
  }
  .note {
    margin-top: 12px;
  }
  .shortcuts {
    justify-content: space-between;
    margin-top: 12px;
    font-size: 12px;
    span {
      white-space: nowrap;
    }
    kbd {
      display: inline-block;
      margin-right: 6px;
      padding: 1px 6px;
      border: var(--border);
      border-radius: 4px;
      background: var(--rail);
      color: var(--text);
      font: 11px/17px var(--mono);
    }
  }
}
</style>
