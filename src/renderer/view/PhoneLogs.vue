<template>
  <div class="view--phone-logs">
    <div
      v-if="logs.length"
      class="tools"
    >
      <button
        class="text-btn"
        @click="isAdding = true"
      >
        添加网页
      </button>
      <button
        class="text-btn"
        @click="clear"
      >
        清空
      </button>
    </div>
    <ol
      v-if="logs.length"
      ref="list"
      class="list"
      aria-label="手机网页日志"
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
          :data-tip="item.source"
        >
          {{ item.source.split('/').pop() }}
        </span>
      </li>
    </ol>
    <div
      v-else
      class="empty"
    >
      <p>{{ step.text }}</p>
      <div class="actions">
        <button
          class="step-btn"
          :disabled="isBusy"
          @click="step.run"
        >
          {{ step.action }}
        </button>
        <button
          v-if="readable.length"
          class="step-btn"
          @click="isAdding = true"
        >
          添加网页
        </button>
      </div>
    </div>

    <PhoneLogDialog
      v-if="isAdding"
      :app="app"
      @close="close"
      @done="isAdding = false"
    />
  </div>
</template>
<script lang="ts" setup>
/** 手机 App 不开放调试时，显示代理从网页里读取的日志。没有日志时说明还差哪一步。 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import type { PageLog } from '@/module/debug'
import { getHttpsSite } from '@/module/https'
import { getLogSites } from '@/module/rule'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import PhoneLogDialog from './PhoneLogDialog.vue'

const props = defineProps<{ active: boolean; app: string; isConnected: boolean }>()
const emit = defineEmits<{ connect: []; check: [] }>()

const maxLogs = 500
const { state, rules, isBusy } = workbench
const { openSites } = useHttps()
const logs = ref<PageLog[]>([])
const list = ref<HTMLElement>()
const isAdding = ref(false)
/** 用户在这些 App 里取消过，再点控制台时不重复弹出。 */
const dismissed = new Set<string>()
let last = 0
let timer: ReturnType<typeof setTimeout> | undefined
let run = 0

const sites = computed(() => getLogSites(rules.value))
/** 会读取日志的站点。打开「读取网页日志」时，命中规则的网页也会读取。 */
const readable = computed(() =>
  sites.value.filter((item) => item.isLogged || state.value?.proxy.isWatchingPages)
)
/** 可能是 HTTPS、但还没有纳入解密范围的站点 */
const encrypted = computed(() =>
  readable.value.find(({ site }) => {
    const origin = getHttpsSite(site)
    return origin && !state.value?.https.activeSites.includes(origin)
  })
)

const step = computed(() => {
  if (!props.isConnected)
    return {
      text: '开启 USB 代理后，才能读取 ' + props.app + ' 里的网页日志。',
      action: '开启 USB 代理',
      run: () => emit('connect')
    }
  if (!readable.value.length)
    return {
      text: '当前规则里没有要读取的网页。添加网页域名后，就能在这里看到它的日志和报错。',
      action: '添加网页',
      run: () => (isAdding.value = true)
    }
  if (!state.value?.https.isEnabled || encrypted.value)
    return {
      text: state.value?.https.isEnabled
        ? encrypted.value!.site + ' 不在 HTTPS 范围里，HTTPS 网页的日志读取不到。'
        : '读取 HTTPS 网页的日志，还要打开「允许 HTTPS」。',
      action: '设置 HTTPS 范围',
      run: () => openSites(encrypted.value?.site)
    }
  return {
    text:
      '请在 ' +
      props.app +
      ' 里关闭网页再重新打开。还是没有日志时，检查 ' +
      props.app +
      ' 是否信任手机上的证书。',
    action: '检查证书',
    run: () => emit('check')
  }
})

const poll = async (token: number) => {
  const reply = await window.wavelock.debug({ kind: 'console', after: last })
  if (token !== run) return
  if (reply.success && reply.data.console) {
    const { entries, floor } = reply.data.console
    last = Math.max(last, entries.at(-1)?.seq ?? 0)
    const added = entries.filter((item) => item.isUsb)
    if (added.length || logs.value.some((item) => item.seq <= floor)) {
      const el = list.value
      const isFollowing = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 40
      logs.value = [...logs.value, ...added].filter((item) => item.seq > floor).slice(-maxLogs)
      await nextTick()
      if (isFollowing && list.value) list.value.scrollTop = list.value.scrollHeight
    }
  }
  if (token === run) timer = setTimeout(() => void poll(token), 900)
}
const stop = () => {
  run++
  clearTimeout(timer)
}
watch(
  () => props.active,
  (active) => {
    stop()
    if (active) void poll(run)
  },
  { immediate: true }
)
onBeforeUnmount(stop)

/** 只清空这里的显示，Agent 仍能读取之前的日志。 */
const clear = () => {
  logs.value = []
}
const close = () => {
  dismissed.add(props.app)
  isAdding.value = false
}
/** 点控制台时调用。还没有日志，并且有网页没写 log:// 时询问是否添加。 */
const suggest = () => {
  if (logs.value.length || dismissed.has(props.app)) return
  if (!sites.value.length || sites.value.some((item) => !item.isLogged)) isAdding.value = true
}
defineExpose({ suggest })
</script>
<style lang="less" scoped>
.view--phone-logs {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;

  .tools {
    display: flex;
    justify-content: flex-end;
    flex-shrink: 0;
    padding: 4px 12px;
    border-bottom: var(--hairline);
  }

  .text-btn {
    .action();
  }

  .list {
    flex: 1;
    min-height: 0;
    margin: 0;
    padding: 0;
    overflow: auto;
    list-style: none;
    font: 12px/20px var(--mono);
  }

  .log {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    padding: 4px 16px;
    border-bottom: var(--hairline);

    &.is-error {
      color: var(--danger);
    }

    &.is-warn {
      color: var(--warning);
    }

    &.is-open {
      color: var(--muted);
    }
  }

  .text {
    min-width: 0;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
    user-select: text;
  }

  .source {
    flex-shrink: 0;
    color: var(--muted);
  }

  .empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 48px 24px;
    font: 13px/1.6 var(--body);
    color: var(--muted);
    text-align: center;
  }

  .actions {
    display: flex;
    gap: 8px;
  }

  .step-btn {
    .secondary();
  }
}
</style>
