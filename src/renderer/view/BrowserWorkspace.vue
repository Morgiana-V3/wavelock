<template>
  <section class="view--browser">
    <header
      v-if="managed"
      class="chrome"
    >
      <div
        class="tab-strip"
        :class="{ 'is-titlebar': showWindowControls }"
      >
        <div
          class="tabs"
          role="tablist"
          aria-label="调试浏览器标签页"
        >
          <div
            v-for="item in managed.tabs"
            :key="item.id"
            class="tab"
            :class="{ 'is-active': item.active }"
            role="tab"
            :aria-selected="item.active"
            @click="selectTab(item.id)"
          >
            <span
              v-if="item.isLoading"
              class="loading-dot"
            />
            <Globe
              v-else
              :size="13"
              class="tab-icon"
            />
            <span class="tab-title">{{ displayTitle(item) }}</span>
            <button
              class="tab-close"
              aria-label="关闭标签页"
              @click.stop="closeTab(item.id)"
            >
              <X :size="12" />
            </button>
          </div>
          <button
            class="new-tab-btn"
            aria-label="新建标签页"
            data-tip="新建标签页"
            @click="newTab"
          >
            <Plus :size="14" />
          </button>
        </div>

        <div class="strip-actions">
          <button
            v-if="managed.engine === 'embedded' && surface === 'embedded' && managed.docked"
            class="chip-btn"
            data-tip="分离成单独的窗口，页面不会刷新"
            :disabled="isBusy"
            @click="detach"
          >
            <ExternalLink :size="13" />
            <span>分离窗口</span>
          </button>
          <button
            v-else-if="managed.engine === 'embedded' && (!managed.docked || surface === 'detached')"
            class="chip-btn is-accent"
            data-tip="收回到主窗口，页面不会刷新"
            @click="dock"
          >
            <PanelLeftClose :size="13" />
            <span>收回主窗口</span>
          </button>

          <button
            v-if="managed.engine === 'embedded'"
            class="chip-btn"
            :data-tip="'换成' + mainTip + '，并带上 Cookie 和登录状态'"
            :disabled="isBusy"
            @click="switchEngine('external')"
          >
            <ArrowUpRight :size="13" />
            <span>换成 {{ mainName }}</span>
          </button>
          <button
            v-if="managed.engine === 'embedded' && browsers.length > 1"
            class="icon-action is-narrow"
            aria-label="选择其他浏览器"
            data-tip="选择其他浏览器"
            aria-haspopup="menu"
            :disabled="isBusy"
            @click="openBrowsers"
          >
            <ChevronDown :size="13" />
          </button>
          <button
            v-else
            class="chip-btn is-accent"
            data-tip="换回内置浏览器，并带上 Cookie 和登录状态"
            :disabled="isBusy"
            @click="switchEngine('embedded')"
          >
            <ArrowDownLeft :size="13" />
            <span>换回内置</span>
          </button>

          <button
            class="icon-action is-danger"
            aria-label="关闭调试浏览器"
            data-tip="关闭调试浏览器，登录状态会保留"
            :disabled="isBusy"
            @click="closeBrowser"
          >
            <Power :size="14" />
          </button>
        </div>

        <WindowControls
          v-if="showWindowControls"
          :close-label="surface === 'detached' ? '关闭窗口并收回到主窗口' : undefined"
        />
      </div>

      <div class="nav-bar">
        <div class="nav-btns">
          <button
            class="icon-action"
            aria-label="后退"
            data-tip="后退"
            :disabled="!activeTab?.canGoBack"
            @click="sendQuick('back')"
          >
            <ArrowLeft :size="15" />
          </button>
          <button
            class="icon-action"
            aria-label="前进"
            data-tip="前进"
            :disabled="!activeTab?.canGoForward"
            @click="sendQuick('forward')"
          >
            <ArrowRight :size="15" />
          </button>
          <button
            class="icon-action"
            aria-label="刷新页面"
            data-tip="刷新 (F5)"
            @click="sendQuick('reload')"
          >
            <RotateCw
              :size="14"
              :class="{ 'is-spinning': activeTab?.isLoading }"
            />
          </button>
        </div>

        <form
          class="url-form"
          @submit.prevent="submitUrl"
        >
          <input
            id="browser-url"
            ref="urlInput"
            v-model="urlText"
            class="url-input"
            type="text"
            spellcheck="false"
            autocomplete="off"
            placeholder="输入要调试的网址，例如 http://localhost:5173"
            @focus="isEditingUrl = true"
            @blur="isEditingUrl = false"
            @keydown.down.prevent="urlHistory?.open()"
          />
          <span
            v-if="managed.proxyPort"
            class="proxy-tag"
            :data-tip="
              managed.upstreamProxy
                ? '命中规则的请求经过 WAVELOCK :' +
                  managed.proxyPort +
                  '，其余使用电脑代理 ' +
                  managed.upstreamProxy
                : '所有请求都经过 WAVELOCK :' + managed.proxyPort
            "
          >
            <span class="dot" />
            {{ managed.proxyPort }}
            <template v-if="managed.upstreamProxy">· 含电脑代理</template>
          </span>
          <button
            type="button"
            class="history-btn"
            popovertarget="browser-url-history"
            aria-label="历史网址"
            data-tip="历史网址"
          >
            <ChevronDown :size="14" />
          </button>
          <UrlHistory
            id="browser-url-history"
            ref="urlHistory"
            @choose="openHistory"
          />
        </form>

        <div class="nav-tools">
          <TraceButton source="browser" />
          <button
            v-if="managed.engine === 'embedded'"
            class="icon-action"
            :class="{ 'is-active': activeTab?.isDevToolsOpen }"
            aria-label="开发者工具"
            data-tip="开发者工具 (F12)"
            @click="sendQuick('devTools')"
          >
            <Code2 :size="15" />
          </button>
        </div>
      </div>
    </header>

    <header
      v-else-if="showWindowControls"
      class="empty-titlebar"
    >
      <h1 class="empty-title">调试浏览器</h1>
      <WindowControls />
    </header>

    <div
      v-if="showNativeSurface"
      ref="viewportRef"
      class="viewport-host"
    >
      <img
        v-if="still"
        class="still"
        :src="still.image"
        :style="{ width: still.width / ratio + 'px', height: still.height / ratio + 'px' }"
        alt=""
      />
    </div>

    <div
      v-else-if="managed && managed.engine === 'embedded' && !managed.docked && surface === 'embedded'"
      class="state-panel"
    >
      <div class="state-card">
        <ExternalLink
          :size="24"
          class="state-icon"
        />
        <h3>调试浏览器在单独的窗口中</h3>
        <p>已打开 {{ managed.pages }} 个标签页。可以一边操作网页，一边在这里查看「网络抓取」。</p>
        <div class="state-actions">
          <button
            class="btn-primary"
            @click="focusDetached"
          >
            显示窗口
          </button>
          <button
            class="btn-secondary"
            @click="dock"
          >
            收回主窗口
          </button>
        </div>
      </div>
    </div>

    <div
      v-else-if="managed && managed.engine === 'external'"
      class="state-panel"
    >
      <div class="state-card">
        <Globe
          :size="24"
          class="state-icon"
        />
        <h3>正在使用 {{ channelName }}</h3>
        <p>已打开 {{ managed.pages }} 个标签页。请求记录、模拟响应和 Agent 操作都照常可用。</p>
        <div class="state-actions">
          <button
            class="btn-primary"
            :disabled="isBusy"
            @click="run({ kind: 'managed', action: 'show' })"
          >
            显示窗口
          </button>
          <button
            class="btn-secondary"
            :disabled="isBusy"
            @click="switchEngine('embedded')"
          >
            换回内置浏览器
          </button>
        </div>
      </div>
    </div>

    <div
      v-else
      class="state-panel"
    >
      <div class="state-card">
        <Globe
          :size="26"
          class="state-icon"
        />
        <h3>调试浏览器</h3>
        <p>在这里打开网页，会自动使用当前环境的规则和 HTTPS 设置，不影响你平时用的浏览器。</p>
        <div class="state-actions">
          <button
            class="btn-primary"
            :disabled="isBusy"
            @click="launch('embedded')"
          >
            打开内置浏览器
          </button>
          <button
            class="btn-secondary"
            :disabled="isBusy"
            @click="launch('external')"
          >
            使用 {{ mainName }}
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
<script lang="ts" setup>
/** 内置调试浏览器工作区：统一提供标签管理、地址栏、零刷新分离/收回以及外置浏览器 Cookie 同步切换。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Code2,
  ExternalLink,
  Globe,
  PanelLeftClose,
  Plus,
  Power,
  RotateCw,
  X
} from 'lucide-vue-next'
import { completeUrl } from '@/module/address'
import WindowControls from '@/renderer/component/WindowControls.vue'
import type { BrowserId } from '@/module/browser'
import type { DebugResult } from '@/module/debug'
import type { Still } from '@/module/workbench'
import { workbench } from '@/renderer/store/workbench'
import { menu, openDropdown } from '@/renderer/tool/menu'
import { addHistory } from '@/renderer/tool/url-history'
import { isDevToolsKey } from '@/tool/shortcut'
import TraceButton from './TraceButton.vue'
import UrlHistory from './UrlHistory.vue'

const props = withDefaults(
  defineProps<{
    surface?: 'embedded' | 'detached'
    active?: boolean
    showWindowControls?: boolean
  }>(),
  { surface: 'embedded', active: true, showWindowControls: false }
)

const { state, run, isBusy } = workbench
const managed = computed(() => state.value?.managed ?? null)
const activeTab = computed(() => {
  const m = managed.value
  if (!m) return null
  return m.tabs.find((item) => item.active) ?? m.tabs[0] ?? null
})

const showNativeSurface = computed(() => {
  const m = managed.value
  if (!m || m.engine !== 'embedded') return false
  return props.surface === 'embedded' ? m.docked : !m.docked
})

/** 本机可以换用的浏览器，第一个是电脑的默认浏览器。默认浏览器不支持时是已安装的其他浏览器。 */
const browsers = ref<NonNullable<DebugResult['browsers']>>([])
const mainName = computed(() => browsers.value[0]?.name.replace(/^(Google|Microsoft) /, '') ?? '本机浏览器')
const channelName = computed(
  () => browsers.value.find((item) => item.id === managed.value?.channel)?.name ?? '本机浏览器'
)
const mainTip = computed(() => {
  const item = browsers.value[0]
  return (item?.isDefault ? '电脑的默认浏览器 ' : '') + (item?.name ?? '本机浏览器')
})
const loadBrowsers = async () => {
  const reply = await window.wavelock.debug({ kind: 'browsers' })
  if (reply.success && reply.data.browsers) browsers.value = reply.data.browsers
}
const openBrowsers = (event: MouseEvent) =>
  openDropdown(event.currentTarget as HTMLElement, '选择其他浏览器', [
    browsers.value.slice(1).map(({ id, name }) => ({
      label: '换成 ' + name,
      run: () => id !== 'custom' && switchEngine('external', id)
    }))
  ])
watch(
  () => props.active,
  (active) => active && void loadBrowsers(),
  { immediate: true }
)

const viewportRef = ref<HTMLElement>()
const urlInput = ref<HTMLInputElement>()
const urlHistory = ref<InstanceType<typeof UrlHistory>>()
const urlText = ref('')
const isEditingUrl = ref(false)
const hasOverlay = ref(false)
const still = shallowRef<Still>()
// 截图按物理像素返回，换算成界面像素才能与网页重合。
const ratio = ref(window.devicePixelRatio)

const displayUrl = (raw: string) => (raw.startsWith('data:text/html') || raw === 'about:blank' ? '' : raw)
const displayTitle = (item: { title: string; url: string }) => {
  if (item.url.startsWith('data:text/html')) return '新标签页'
  return item.title || item.url || '新标签页'
}

watch(
  () => activeTab.value?.url,
  (next) => {
    if (!isEditingUrl.value) {
      urlText.value = next ? displayUrl(next) : ''
    }
  },
  { immediate: true }
)

const syncViewport = () => {
  const m = managed.value
  if (!m || m.engine !== 'embedded') return
  const visible = props.active && showNativeSurface.value && !hasOverlay.value
  const el = viewportRef.value
  if (!visible || !el) {
    void window.wavelock.run({ kind: 'managed', action: 'viewport', surface: props.surface, visible: false })
    return
  }
  const rect = el.getBoundingClientRect()
  if (rect.width < 20 || rect.height < 20) {
    void window.wavelock.run({ kind: 'managed', action: 'viewport', surface: props.surface, visible: false })
    return
  }
  void window.wavelock.run({
    kind: 'managed',
    action: 'viewport',
    surface: props.surface,
    visible: true,
    bounds: {
      x: Math.round(rect.left),
      y: Math.round(rect.top),
      width: Math.round(rect.width),
      height: Math.round(rect.height)
    }
  })
}

/** 最多等这么久，取不到画面也要让弹窗露出来。 */
const stillMs = 160
let overlayCount = 0
const showStill = async () => {
  const current = ++overlayCount
  const isCurrent = () => hasOverlay.value && current === overlayCount
  const place = async () => {
    const result = await window.wavelock.still(props.surface).catch(() => undefined)
    const image = result?.success ? result.data : null
    if (!image || !isCurrent()) return
    // 先解码再移开网页，中间不会闪白。
    const loader = new Image()
    loader.src = image.image
    await loader.decode().catch(() => undefined)
    if (!isCurrent()) return
    ratio.value = window.devicePixelRatio
    still.value = image
    await nextTick()
    await new Promise(requestAnimationFrame)
  }
  // 截图太慢时先移开网页，弹窗不能被盖住。截图到了再补上。
  await Promise.race([place(), new Promise((resolve) => setTimeout(resolve, stillMs))])
  if (isCurrent()) syncViewport()
}

const checkOverlays = () => {
  // 有原生模态框或右键菜单弹出时暂时移开底层 WebContentsView，避免原生视图遮挡弹窗。收尾动画播完再移回。
  const openDialog = document.querySelector('dialog[open], .component--dialog.is-leaving')
  const openMenu = document.querySelector('.component--context-menu, .view--url-history:popover-open')
  const next = Boolean(openDialog || openMenu)
  if (next !== hasOverlay.value) {
    hasOverlay.value = next
    if (next && props.active && showNativeSurface.value) return void showStill()
    syncViewport()
    if (!next) setTimeout(() => !hasOverlay.value && (still.value = undefined), 200)
  }
}

let resizeObserver: ResizeObserver | undefined
let overlayObserver: MutationObserver | undefined

const bindResize = () => {
  resizeObserver?.disconnect()
  if (viewportRef.value) {
    resizeObserver = new ResizeObserver(() => syncViewport())
    resizeObserver.observe(viewportRef.value)
  }
}

watch(
  [() => props.active, showNativeSurface, viewportRef],
  async () => {
    await nextTick()
    bindResize()
    syncViewport()
  },
  { immediate: true }
)

/** 焦点在工具栏或侧栏时的快捷键。焦点在网页里时由主进程处理同样的按键。 */
const handleKeyDown = (event: KeyboardEvent) => {
  if (!props.active || !managed.value || event.repeat || event.isComposing) return
  if (menu.value || document.querySelector('dialog[open]')) return
  const { key, ctrlKey: control, shiftKey: shift, altKey: alt, metaKey: meta } = event
  if (control && !shift && !alt && !meta && key.toLowerCase() === 'l') {
    event.preventDefault()
    urlInput.value?.focus()
    urlInput.value?.select()
  } else if (key === 'F5' && !control && !shift && !alt) {
    event.preventDefault()
    sendQuick('reload')
  } else if (managed.value.engine === 'embedded' && isDevToolsKey({ key, control, shift, alt, meta })) {
    event.preventDefault()
    sendQuick('devTools')
  }
}

onMounted(() => {
  document.addEventListener('keydown', handleKeyDown)
  window.addEventListener('resize', syncViewport)
  overlayObserver = new MutationObserver(() => checkOverlays())
  overlayObserver.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['open']
  })
  checkOverlays()
  syncViewport()
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', handleKeyDown)
  window.removeEventListener('resize', syncViewport)
  resizeObserver?.disconnect()
  overlayObserver?.disconnect()
  void window.wavelock.run({ kind: 'managed', action: 'viewport', surface: props.surface, visible: false })
})

const sendQuick = (action: 'back' | 'forward' | 'reload' | 'devTools') => {
  void window.wavelock.run({ kind: 'managed', action })
}
const selectTab = (tabId: string) => {
  void window.wavelock.run({ kind: 'managed', action: 'selectTab', tabId })
}
const closeTab = (tabId: string) => {
  void window.wavelock.run({ kind: 'managed', action: 'closeTab', tabId })
}
const newTab = () => {
  void run({ kind: 'managed', action: 'newTab' })
}
const submitUrl = async () => {
  const value = urlText.value.trim()
  if (!value) return
  isEditingUrl.value = false
  urlInput.value?.blur()
  const url = completeUrl(value)
  if (/^https?:/i.test(url)) addHistory('browser', url)
  await run({ kind: 'managed', action: 'navigate', url })
}
const openHistory = (url: string) => {
  urlText.value = url
  void submitUrl()
}
const detach = async () => {
  await run({ kind: 'managed', action: 'detach' })
}
const dock = () => {
  void window.wavelock.run({ kind: 'managed', action: 'dock' })
}
const focusDetached = () => {
  void run({ kind: 'managed', action: 'show' })
}
const switchEngine = async (engine: 'embedded' | 'external', channel?: BrowserId) => {
  await run({ kind: 'managed', action: 'switchEngine', engine, channel })
}
const launch = async (engine: 'embedded' | 'external') => {
  await run({ kind: 'managed', action: 'open', engine })
}
const closeBrowser = async () => {
  await run({ kind: 'managed', action: 'close' })
}
</script>
<style lang="less" scoped>
.view--browser {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--paper);

  .chrome {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    border-bottom: var(--hairline);
  }

  .tab-strip {
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--title-bar);
    padding: 0 10px 0 8px;

    &.is-titlebar {
      padding-right: 0;
      -webkit-app-region: drag;
    }
  }

  .empty-titlebar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    height: var(--title-bar);
    padding-left: 16px;
    border-bottom: var(--hairline);
    -webkit-app-region: drag;
    user-select: none;

    .empty-title {
      .page-title();
    }
  }

  .tabs {
    display: flex;
    align-items: center;
    gap: 3px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    &::-webkit-scrollbar {
      display: none;
    }
  }

  .tab {
    -webkit-app-region: no-drag;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-width: 110px;
    max-width: 210px;
    height: 30px;
    padding: 0 8px 0 10px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
    user-select: none;
    transition:
      background var(--speed),
      color var(--speed);

    &:hover {
      background: var(--hover);
      color: var(--ink);
    }

    &.is-active {
      background: var(--selected);
      color: var(--ink);
      font-weight: 500;
    }
  }

  .tab-icon {
    flex-shrink: 0;
    color: var(--subtle);
  }

  .loading-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--accent);
    animation: pulse 1s ease-in-out infinite;
  }

  .tab-title {
    flex: 1;
    min-width: 0;
    .ellipsis();
  }

  .tab-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    border: none;
    border-radius: 4px;
    background: transparent;
    color: var(--subtle);
    cursor: pointer;
    flex-shrink: 0;
    &:hover {
      background: var(--soft);
      color: var(--ink);
    }
  }

  .new-tab-btn {
    .icon-btn();
    -webkit-app-region: no-drag;
  }

  .strip-actions {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
    -webkit-app-region: no-drag;
  }

  .chip-btn {
    .tool();

    &.is-accent {
      color: var(--accent-ink);
    }
  }

  .nav-bar {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 38px;
    padding: 0 8px 8px;
  }

  .nav-btns,
  .nav-tools {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    flex-shrink: 0;
  }

  .icon-action {
    .icon-btn();

    &.is-active {
      background: var(--accent-soft);
      color: var(--accent-ink);
    }

    &.is-narrow {
      width: 20px;
      margin-left: -4px;
    }

    &.is-danger:hover:enabled {
      background: var(--alert);
      color: var(--danger);
    }

    &:disabled {
      opacity: 0.35;
      cursor: default;
    }
  }

  .is-spinning {
    animation: spin 0.9s linear infinite;
  }

  .url-form {
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 3px 0 11px;
    .quiet-field();
    anchor-name: --browser-url-field;
  }

  .url-input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: none;
    outline: none;
    background: transparent;
    color: var(--ink);
    font: 400 12px/1 var(--mono);

    &::placeholder {
      font-family: var(--body);
      color: var(--subtle);
    }
  }

  .history-btn {
    display: grid;
    place-items: center;
    flex-shrink: 0;
    width: 24px;
    height: 22px;
    border-radius: 5px;
    color: var(--muted);

    &:hover,
    &:has(+ [popover]:popover-open) {
      background: var(--hover);
      color: var(--ink);
    }
  }

  .proxy-tag {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 2px 6px;
    font: 11px/1.2 var(--mono);
    color: var(--muted);
    white-space: nowrap;
    flex-shrink: 0;

    .dot {
      width: 5px;
      height: 5px;
      border-radius: 50%;
      background: var(--recording);
    }
  }

  .viewport-host {
    flex: 1;
    min-height: 0;
    overflow: hidden;
    background: var(--paper);

    .still {
      max-width: none;
    }
  }

  .state-panel {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    min-height: 0;
    padding: 24px;
  }

  .state-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    max-width: 460px;

    .state-icon {
      color: var(--subtle);
      margin-bottom: 12px;
    }

    h3 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
      color: var(--ink);
    }

    p {
      margin: 8px 0 0;
      font-size: 13px;
      line-height: 1.6;
      color: var(--muted);
    }
  }

  .state-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 10px;
    margin-top: 18px;
  }

  .btn-primary {
    .primary();
    min-height: 34px;
    padding-inline: 16px;
  }

  .btn-secondary {
    .secondary();
    min-height: 34px;
    padding-inline: 14px;
  }
}

@keyframes spin {
  from {
    transform: rotate(0deg);
  }
  to {
    transform: rotate(360deg);
  }
}

@keyframes pulse {
  0%,
  100% {
    opacity: 0.4;
  }
  50% {
    opacity: 1;
  }
}
</style>
