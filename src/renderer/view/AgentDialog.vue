<template>
  <Dialog
    class="view--agent-dialog"
    title="Agent 接入"
    hint="让 Codex、Claude Code 等 Agent 通过 MCP 使用 WAVELOCK。只在你信任的客户端里使用这份配置。选择「关闭」会同时取消启动时自动接入。"
    @close="emit('close')"
  >
    <section class="access">
      <div class="heading">
        <span>Agent 权限</span>
        <div
          class="segments"
          aria-label="Agent 权限"
        >
          <button
            v-for="item in modes"
            :key="item.key"
            class="item"
            :aria-pressed="info.mode === item.key"
            :disabled="changing"
            @click="emit('change', item.key)"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <div class="tip">{{ info.warning || message }}</div>
      <label
        v-if="info.mode !== 'off'"
        class="remember"
      >
        <input
          class="form--checkbox"
          type="checkbox"
          :checked="info.remember"
          :disabled="changing"
          @change="emit('change', info.mode, !info.remember)"
        />
        启动时自动接入
      </label>
    </section>
    <section class="client">
      <div class="heading">
        <span>客户端配置</span>
        <div
          class="segments"
          aria-label="配置格式"
        >
          <button
            v-for="item in formats"
            :key="item.key"
            class="item"
            :aria-pressed="format === item.key"
            @click="format = item.key"
          >
            {{ item.label }}
          </button>
        </div>
      </div>
      <pre class="code">{{ content }}</pre>
      <div class="bottom">
        <span class="tip">{{ instruction }}</span>
        <button
          class="copy-btn"
          @click="copy(content)"
        >
          <Copy :size="14" />
          {{ format === 'codex' ? '复制命令' : '复制配置' }}
        </button>
      </div>
    </section>
    <div
      v-if="info.last"
      class="activity"
      aria-live="polite"
    >
      <component
        :is="info.last.success ? Check : CircleAlert"
        :size="14"
      />
      <span>{{ info.last.title }} · {{ info.last.success ? '已完成' : '未执行' }}</span>
      <time>{{ new Date(info.last.at).toLocaleTimeString('zh-CN', { hour12: false }) }}</time>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 选择授权级别并复制客户端配置，无需输入或展示认证密钥。 */
import { computed, ref } from 'vue'
import { Check, CircleAlert, Copy } from 'lucide-vue-next'
import type { AccessMode, AgentState } from '@/module/mcp'
import Dialog from '@/renderer/component/Dialog.vue'
import { copy } from '@/renderer/tool/copy'
import { clientConfig } from '@/renderer/tool/mcp'

const props = defineProps<{ info: AgentState; changing: boolean }>()
const emit = defineEmits<{ close: []; change: [mode: AccessMode, remember?: boolean] }>()
const modes = [
  { key: 'off', label: '关闭' },
  { key: 'read', label: '只读' },
  { key: 'write', label: '可操作' }
] as const
const formats = [
  { key: 'codex', label: 'Codex' },
  { key: 'toml', label: 'TOML' },
  { key: 'json', label: 'JSON' }
] as const
const format = ref<(typeof formats)[number]['key']>('codex')
const content = computed(() => clientConfig(props.info.config)[format.value])
const instruction = computed(
  () =>
    ({
      codex: '在 PowerShell 运行这条命令，然后新开一个 Codex 会话。',
      toml: '添加到 Codex 的 config.toml。',
      json: '添加到客户端的 MCP 配置里。'
    })[format.value]
)
const message = computed(() => {
  const { mode, counts } = props.info
  if (mode === 'off') return '已关闭。选择「只读」或「可操作」后，配置过的客户端就能连接。'
  if (mode === 'read') return counts.read + '  个查询工具，可以查看规则和完整请求。读取规则原文需要你确认。'
  return counts.total + '  个工具，可以编辑规则和操作 WAVELOCK。敏感操作需要你确认。'
})
</script>
<style lang="less" scoped>
.view--agent-dialog {
  .heading,
  .bottom,
  .activity {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
  }
  .heading {
    font: 500 14px/1.5 var(--body);
  }
  .segments {
    display: flex;
    background: var(--soft);
    border-radius: 6px;
    padding: 3px;
    gap: 1px;
    .segment-mark(6px);
    .item {
      .action();
      position: relative;
      min-height: 26px;
      border-radius: 6px;
      padding: 3px 11px;
      color: var(--muted);
      &[aria-pressed='true'] {
        .segment-active();
      }
    }
  }
  .access {
    padding: 5px 0 18px;
    .remember {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-top: 12px;
      font: 13px/20px var(--body);
      cursor: pointer;
    }
    .tip {
      margin-top: 10px;
    }
  }
  .client {
    padding-top: 16px;
    border-top: var(--hairline);
  }
  .tip,
  .activity {
    font: 12px/1.65 var(--body);
    color: var(--muted);
  }
  .code {
    background: var(--soft);
    margin: 12px 0;
    padding: 12px;
    border-radius: 8px;
    font: 12px/1.65 var(--mono);
    color: var(--ink);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    max-height: min(26vh, 195px);
    overflow: auto;
  }
  .copy-btn {
    .primary();
  }
  .activity {
    border-top: var(--hairline);
    padding-top: 12px;
    margin-top: 16px;
    gap: 6px;
    time {
      margin-left: auto;
      font-variant-numeric: tabular-nums;
    }
  }
}
</style>
