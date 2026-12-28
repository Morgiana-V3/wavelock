<template>
  <section class="view--lan-panel">
    <div class="address-row">
      <select
        v-model="address"
        class="form--select network"
        aria-label="选择网卡"
        :disabled="Boolean(lan)"
      >
        <option
          v-for="item in state?.addresses"
          :key="item.ip"
          :value="item.ip"
        >
          {{ item.name }} · {{ item.ip }}
        </option>
        <option
          v-if="!state?.addresses.length"
          value=""
        >
          没有可用的局域网网卡，请先连接 Wi-Fi 或网线
        </option>
      </select>
      <button
        class="toggle-btn"
        :class="{ 'is-primary': !lan }"
        :disabled="isBusy || (!address && !lan)"
        @click="toggle"
      >
        {{ lan ? '停止 Wi-Fi 代理' : '开始配对' }}
      </button>
    </div>

    <p
      v-if="message"
      class="message"
      role="alert"
    >
      {{ message }}
    </p>

    <p
      v-if="!lan"
      class="note"
    >
      适用于 iPhone 和不方便插线的手机。请先打开「允许 HTTPS」并选好要调试的站点，手机和电脑连接同一个
      Wi-Fi。只在可信的局域网里使用。
    </p>
    <div
      v-else-if="!lan.isPaired"
      class="pairing"
    >
      <img
        class="qr"
        :src="lan.qr"
        alt="Wi-Fi 代理配对二维码"
      />
      <strong>用手机自带的相机扫码</strong>
      <p class="note">手机会打开设置步骤。首次使用要安装证书并填写自动代理。</p>
    </div>
    <template v-else>
      <p class="status">
        <span class="dot" />
        手机已连接，按手机上的步骤完成设置。一小时后自动断开。
      </p>
      <dl class="info-list">
        <dt>自动代理地址</dt>
        <dd>
          <code>{{ pac }}</code>
          <button
            class="copy-btn"
            @click="copy(pac)"
          >
            复制
          </button>
        </dd>
        <dt>证书</dt>
        <dd v-if="!lan.checks.length">在手机上点「检查当前浏览器」后，这里显示结果</dd>
        <dd
          v-for="item in lan.checks"
          :key="item.app"
          :class="'is-' + item.status"
        >
          {{ item.app }} · {{ labels[item.status] }}
        </dd>
      </dl>
      <p class="note">请求在「网络抓取」里查看，来源显示为 Wi-Fi 手机。用完请在手机上关闭代理。</p>

      <div class="log-head">
        <strong>手机网页日志</strong>
        <span class="note">只包括命中规则的网页</span>
      </div>
      <ol
        v-if="logs.length"
        class="log-list"
      >
        <li
          v-for="item in logs"
          :key="item.seq"
          class="log"
          :class="'is-' + item.level"
        >
          <span class="text">{{ item.level === 'open' ? '打开 ' + item.text : item.text }}</span>
          <span
            v-if="item.source"
            class="source"
          >
            {{ item.source.split('/').pop() }}
          </span>
        </li>
      </ol>
      <p
        v-else
        class="empty"
      >
        还没有日志，在手机上打开命中规则的网页后会显示在这里
      </p>
    </template>
  </section>
</template>
<script lang="ts" setup>
/** iPhone 等手机通过 Wi-Fi 接入：扫码配对、查看证书检查结果和网页日志。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { DebugCommand, PageLog } from '@/module/debug'
import type { Mobile } from '@/module/workbench'
import { workbench } from '@/renderer/store/workbench'
import { copy } from '@/renderer/tool/copy'

const labels = { trusted: '已生效', untrusted: '未生效', unknown: '没有查到结果' }
const maxLogs = 200
const { state } = workbench
const lan = ref<Mobile | null>()
const address = ref(state.value?.addresses[0]?.ip ?? '')
const message = ref('')
const isBusy = ref(false)
const entries = ref<PageLog[]>([])
const logs = computed(() => entries.value.filter((item) => item.isPhone))
const pac = computed(() => (lan.value?.origin ?? '') + '/proxy.pac')
let timer: ReturnType<typeof setTimeout> | undefined
let isClosed = false

// 网卡断开或换网后，原来选中的地址可能已经不存在。
watch(
  () => state.value?.addresses ?? [],
  (items) => {
    if (!items.some((item) => item.ip === address.value)) address.value = items[0]?.ip ?? ''
  }
)

const call = async (command: DebugCommand) => {
  const result = await window.wavelock.debug(command)
  if (result.success) return result.data
  message.value = result.message
}

const refresh = async () => {
  const data = await call({ kind: 'state' })
  if (data) lan.value = data.lan
  if (!lan.value?.isPaired) return
  const result = await call({ kind: 'console', after: entries.value.at(-1)?.seq ?? 0 })
  if (!result?.console) return
  const { floor } = result.console
  entries.value = [...entries.value, ...result.console.entries]
    .filter((item) => item.seq > floor)
    .slice(-maxLogs)
}

/** 上一次读取结束后再安排下一次，避免重复追加日志。 */
const poll = async () => {
  await refresh()
  if (!isClosed) timer = setTimeout(poll, 900)
}

const toggle = async () => {
  message.value = ''
  isBusy.value = true
  try {
    await call({ kind: 'lan', address: lan.value ? undefined : address.value })
    const data = await call({ kind: 'state' })
    if (data) lan.value = data.lan
  } finally {
    isBusy.value = false
  }
}

onMounted(poll)
onBeforeUnmount(() => {
  isClosed = true
  clearTimeout(timer)
})
</script>
<style lang="less" scoped>
.view--lan-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;

  .address-row {
    display: flex;
    gap: 8px;
  }

  .network {
    flex: 1;
    min-width: 0;
  }

  .toggle-btn {
    .action();
    flex-shrink: 0;
    padding-inline: 12px;
    border: var(--border);

    &.is-primary {
      border-color: transparent;
      background: var(--primary);
      color: var(--primary-ink);

      &:hover {
        background: var(--primary-hover);
      }
    }
  }

  .note,
  .empty {
    font-size: 12px;
    line-height: 1.6;
    color: var(--muted);
  }

  .message {
    color: var(--danger);
  }

  .pairing {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
    padding: 8px 0 12px;
  }

  .qr {
    width: 210px;
  }

  .status {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--recording);
  }

  code {
    font: 12px/1.6 var(--mono);
    user-select: text;
  }

  .info-list {
    margin: 0;
    display: grid;
    grid-template-columns: 96px 1fr;
    gap: 6px 12px;
    font-size: 13px;

    dt {
      color: var(--muted);
    }

    dd {
      margin: 0;
      grid-column: 2;
      min-width: 0;
      overflow-wrap: anywhere;
    }

    .is-trusted {
      color: var(--recording);
    }

    .is-untrusted {
      color: var(--danger);
    }
  }

  .copy-btn {
    margin-left: 8px;
    color: var(--muted);

    &:hover {
      color: var(--ink);
    }
  }

  .log-head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    padding-top: 12px;
    border-top: var(--hairline);
  }

  .log-list {
    margin: 0;
    padding: 0;
    list-style: none;
    max-height: 260px;
    overflow: auto;
    border: var(--hairline);
    border-radius: 8px;
    font: 12px/1.6 var(--mono);
  }

  .log {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 5px 10px;
    border-bottom: var(--hairline);

    &:last-child {
      border-bottom: 0;
    }

    &.is-error {
      color: var(--danger);
    }

    &.is-open {
      color: var(--muted);
    }

    .text {
      min-width: 0;
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }

    .source {
      flex-shrink: 0;
      color: var(--muted);
    }
  }
}
</style>
