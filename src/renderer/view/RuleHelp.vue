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
    border-radius: 8px;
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
    user-select: all;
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
      border-radius: 5px;
      background: var(--rail);
      color: var(--text);
      font: 11px/17px var(--mono);
    }
  }
}
</style>
