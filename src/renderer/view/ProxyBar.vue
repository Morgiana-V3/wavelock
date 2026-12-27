<template>
  <section
    v-if="state"
    class="view--proxy-bar"
    aria-label="工作台全局控制"
  >
    <h1 class="title">
      {{ tab === 'rules' ? '代理规则' : tab === 'network' ? '网络请求' : '控制台' }}
    </h1>

    <template v-if="tab === 'network'">
      <button
        class="scope-pill"
        aria-label="记录范围"
        :data-tip="recordTip"
        @click="emit('openNetworkDialog', 'record')"
      >
        <ListFilter :size="14" />
        <span class="scope-label">{{ recordScope }}</span>
        <ChevronDown :size="12" />
      </button>
      <button
        v-if="state.responseEdits.length"
        class="edit-pill"
        aria-label="本次字段修改"
        data-tip="查看或恢复已修改的响应字段"
        @click="emit('openNetworkDialog', 'edits')"
      >
        <FilePenLine :size="14" />
        已改 {{ state.responseEdits.length }} 项
      </button>
    </template>

    <div class="tools">
      <button
        v-if="state.proxy.extension"
        class="connect-btn is-connected"
        aria-label="扩展连接状态"
        :data-tip="connectionTip"
        :disabled="isBusy"
        @click="isSettingsOpen = true"
      >
        <Cable :size="14" />
        <span class="label">{{ connectionLabel }}</span>
      </button>

      <button
        v-if="tab === 'network' && (state.proxy.isRunning || state.isPaused)"
        class="pause-btn"
        :class="{ 'is-paused': state.isPaused }"
        :disabled="isBusy"
        :data-tip="state.isPaused ? '继续记录新请求' : '只暂停记录，代理和规则继续生效'"
        @click="run({ kind: 'pause' })"
      >
        <component
          :is="state.isPaused ? Play : Pause"
          :size="12"
          fill="currentColor"
        />
        <span class="btn-text">{{ state.isPaused ? '继续记录' : '暂停记录' }}</span>
      </button>

      <button
        v-if="tab === 'console'"
        class="watch-btn"
        role="switch"
        aria-label="自动抓取"
        :aria-checked="state.proxy.isWatchingPages"
        :disabled="isBusy"
        :data-tip="watchTip"
        @click="watching.flip"
      >
        自动抓取
        <span
          class="track"
          :class="{ 'is-on': watching.isOn.value, 'is-moving': watching.isMoving.value }"
        />
      </button>
    </div>
  </section>
</template>
<script lang="ts" setup>
/** 规则页、网络页和控制台的标题栏：记录范围、扩展连接、暂停记录和自动抓取。代理启停在侧栏，地址在代理设置。 */
import { computed } from 'vue'
import { Cable, ChevronDown, FilePenLine, ListFilter, Pause, Play } from 'lucide-vue-next'
import { useSwitch } from '@/renderer/hook/use-switch'
import { workbench } from '@/renderer/store/workbench'

const emit = defineEmits<{ openNetworkDialog: [kind: 'record' | 'edits'] }>()
const { state, tab, run, isBusy, isSettingsOpen } = workbench

const watching = useSwitch(
  () => Boolean(state.value?.proxy.isWatchingPages),
  () => {
    const { proxy } = state.value ?? {}
    if (!proxy) return
    const { port, isRecordingAll, isWatchingPages } = proxy
    return run({ kind: 'configure', port, isRecordingAll, isWatchingPages: !isWatchingPages })
  }
)
const watchTip = computed(() =>
  state.value?.proxy.isWatchingPages
    ? '在命中规则的网页里插入一小段脚本来读取日志。\n只匹配到 * 等全局规则的网页不会处理'
    : '已关闭，只抓取规则里写了 log:// 的网页'
)

const recordScope = computed(() => {
  if (state.value?.proxy.isRecordingAll) return '记录全部请求'
  return '只记录相关请求'
})
const recordTip = computed(() =>
  state.value?.proxy.isRecordingAll
    ? '记录所有经过 WAVELOCK 的请求，点击更改'
    : '只记录命中规则的请求，以及已解密的 HTTPS 站点，点击更改'
)
const connectionLabel = computed(() => {
  if (state.value?.proxy.system) return '系统代理'
  const mode = state.value?.proxy.extension
  if (mode === 'https') return '仅 HTTPS'
  return mode ? '扩展已连接' : '接入方式'
})
const connectionTip = computed(() => {
  if (state.value?.proxy.system) return '系统代理已开启，规则里的域名会经过 WAVELOCK。点击查看其他接入方式'
  const extension = state.value?.proxy.extension
  if (extension === 'https') return '浏览器扩展只接入「HTTPS 范围」里的站点'
  if (extension) return '浏览器扩展已连接，规则和 HTTPS 站点会自动同步'
  return '可以打开侧栏的「系统代理」，或点击查看浏览器扩展、PAC 和手动设置'
})
</script>
<style lang="less" scoped>
.view--proxy-bar {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 4px;

  .title {
    flex-shrink: 0;
    margin-right: 10px;
    .page-title();
  }

  .tools,
  .scope-pill,
  .edit-pill {
    display: flex;
    align-items: center;
    -webkit-app-region: no-drag;
  }

  .scope-pill {
    .tool();
    font-weight: 400;
  }

  .edit-pill {
    .tool();
    color: var(--warning);
  }

  .tools {
    gap: 4px;
    margin-left: auto;
  }

  .connect-btn {
    .tool();
  }

  .connect-btn.is-connected svg {
    color: var(--recording);
  }

  .pause-btn {
    .tool();
    color: var(--text);

    &.is-paused {
      background: var(--warning-soft);
      color: var(--warning);
    }
  }

  .watch-btn {
    .tool();
    gap: 8px;
    color: var(--text);
  }

  .track {
    .switch-track();
  }

  @media (max-width: 1100px) {
    .connect-btn .label {
      display: none;
    }
  }

  @media (max-width: 985px) {
    .scope-pill .scope-label,
    .pause-btn .btn-text {
      display: none;
    }
  }
}
</style>
