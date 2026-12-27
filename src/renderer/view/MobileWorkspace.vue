<template>
  <section class="view--mobile-workspace">
    <header class="top-bar">
      <h1 class="title">手机调试</h1>
      <div class="bar-left">
        <div
          v-if="usb?.devices.length"
          class="device-picker"
        >
          <Smartphone
            :size="14"
            class="device-icon"
          />
          <select
            v-model="selectedSerial"
            class="device-select form--select"
            aria-label="选择 USB 手机设备"
          >
            <option
              class="option"
              v-for="item in usb.devices"
              :key="item.serial"
              :value="item.serial"
            >
              {{ item.model }}{{ item.state === 'device' ? '' : ' · ' + stateLabel(item.state) }}
            </option>
          </select>
        </div>
      </div>

      <TraceButton
        v-if="readyDevice"
        class="trace"
        source="phone"
        :is-disabled="inspectState.mode !== 'cdp'"
      />
      <div class="proxy-group">
        <template v-if="readyDevice">
          <button
            v-if="usb?.active"
            class="proxy-main is-live"
            :disabled="busy"
            :data-tip="
              '手机的请求正在经过 WAVELOCK :' +
              usb.active.proxyPort +
              (usb.active.upstreamProxy ? '，其余请求使用电脑代理  ' + usb.active.upstreamProxy : '') +
              '\n点击断开，之后不再自动接入'
            "
            @click="disconnectProxy"
          >
            <span class="live-dot" />
            USB 代理 :{{ usb.active.proxyPort }}
          </button>
          <button
            v-else
            class="proxy-main"
            :disabled="busy"
            :data-tip="
              usb?.pcProxy
                ? '让手机的请求经过 WAVELOCK，其余使用电脑代理  ' +
                  usb.pcProxy +
                  '\n开启一次后，这台手机插上就会自动接入'
                : '让手机的请求经过 WAVELOCK\n开启一次后，这台手机插上就会自动接入'
            "
            @click="quickConnectProxy"
          >
            <Usb :size="14" />
            开启 USB 代理
          </button>
        </template>
        <button
          ref="proxyMore"
          class="proxy-more"
          aria-label="更多手机操作"
          aria-haspopup="menu"
          :aria-expanded="isMenuOpen"
          @click="showProxyMenu"
        >
          <template v-if="!readyDevice">更多</template>
          <ChevronDown :size="14" />
        </button>
      </div>
      <WindowControls />
    </header>

    <div
      v-if="usb && !usb.adbAvailable"
      class="empty-center"
    >
      <div class="guide-card">
        <TriangleAlert
          :size="24"
          class="warn-icon"
        />
        <h3>未检测到 ADB（Android 调试桥）</h3>
        <p>查看手机画面、控制台和请求，都需要先在电脑上安装 Android Platform Tools。</p>
        <div class="cmd-row">
          <code>winget install Google.PlatformTools</code>
          <button
            class="chip-btn"
            @click="copyCmd"
          >
            <Copy :size="12" />
            复制
          </button>
        </div>
        <div class="guide-actions">
          <button
            class="btn-secondary"
            @click="pickAdb"
          >
            选择 adb.exe
          </button>
          <button
            class="btn-primary"
            @click="refreshUsb"
          >
            重新检测
          </button>
        </div>
      </div>
    </div>

    <div
      v-else-if="!readyDevice"
      class="empty-center"
    >
      <div class="guide-card">
        <Smartphone
          :size="26"
          class="accent-icon"
        />
        <h3>{{ unauthorizedDevice ? '请在手机屏幕确认授权' : '请用 USB 数据线连接 Android 手机' }}</h3>
        <p v-if="unauthorizedDevice">
          已检测到设备（{{ unauthorizedDevice.serial }}），请解锁手机并在弹出的「允许 USB
          调试」对话框中点击允许。
        </p>
        <p v-else>在手机「开发者选项」中开启「USB 调试」后连接电脑，就能查看手机画面、控制台和网络请求。</p>
        <div class="guide-actions">
          <button
            class="btn-primary"
            :disabled="loadingUsb"
            @click="refreshUsb"
          >
            刷新设备
          </button>
          <button
            class="btn-secondary"
            @click="emit('openDialog', 'lan')"
          >
            改用 Wi-Fi 代理
          </button>
        </div>
      </div>
    </div>

    <div
      v-else
      class="split-body"
    >
      <section
        class="preview-pane"
        :style="{ width: previewWidth + 'px' }"
      >
        <div class="pane-head">
          <div
            class="mode-switch"
            role="tablist"
          >
            <button
              class="mode-btn"
              :class="{ 'is-active': viewMode === 'cdp' }"
              @click="switchMode('cdp')"
            >
              网页画面
            </button>
            <button
              class="mode-btn"
              :class="{ 'is-active': viewMode === 'screen' }"
              @click="switchMode('screen')"
            >
              整机画面
            </button>
          </div>

          <div
            v-if="viewMode === 'cdp'"
            class="target-row"
          >
            <select
              v-model="selectedTargetKey"
              class="target-select form--select"
              aria-label="选择手机网页标签页"
              @change="attachSelectedTarget"
            >
              <option
                class="option"
                v-if="!targets.length"
                value=""
              >
                手机上没有打开网页
              </option>
              <option
                class="option"
                v-for="item in targets"
                :key="targetKey(item)"
                :value="targetKey(item)"
              >
                {{ item.title || item.url }}
              </option>
            </select>
            <button
              class="icon-btn-sm"
              aria-label="刷新手机网页列表"
              data-tip="刷新手机上的网页"
              :disabled="loadingTargets"
              @click="refreshTargets(true)"
            >
              <RefreshCw
                :size="13"
                :class="{ 'is-spinning': loadingTargets }"
              />
            </button>
          </div>

          <div
            v-else
            class="screen-meta"
          >
            点击或拖动画面可操作手机
          </div>
        </div>

        <form
          class="phone-url-bar"
          @submit.prevent="openUrlOnPhone"
        >
          <button
            type="button"
            class="icon-btn-sm"
            aria-label="返回"
            data-tip="返回上一步"
            @click="sendPhoneKey('back')"
          >
            <ArrowLeft :size="14" />
          </button>
          <button
            type="button"
            class="icon-btn-sm"
            aria-label="刷新网页"
            data-tip="刷新手机当前网页"
            :disabled="inspectState.mode !== 'cdp'"
            @click="reloadPhonePage"
          >
            <RotateCw :size="13" />
          </button>
          <input
            v-model="phoneUrl"
            class="url-input"
            type="text"
            spellcheck="false"
            placeholder="输入网址，在手机上打开"
          />
          <button
            type="button"
            class="icon-btn-sm"
            aria-label="回到桌面"
            data-tip="回到手机桌面"
            @click="sendPhoneKey('home')"
          >
            <Home :size="13" />
          </button>
        </form>

        <div class="stage">
          <canvas
            v-show="isLive"
            ref="videoCanvas"
            class="phone-frame"
            :style="{ '--ratio': frameRatio }"
            role="img"
            aria-label="手机实时画面"
            @pointerdown="touch.onDown"
            @pointermove="touch.onMove"
            @pointerup="touch.onUp"
            @pointercancel="touch.onCancel"
            @wheel.prevent="touch.onWheel"
          />
          <img
            v-if="frameSrc && !isLive"
            :src="frameSrc"
            class="phone-frame"
            :style="{ '--ratio': frameRatio }"
            draggable="false"
            alt="手机实时预览画面"
            @pointerdown="touch.onDown"
            @pointermove="touch.onMove"
            @pointerup="touch.onUp"
            @pointercancel="touch.onCancel"
            @wheel.prevent="touch.onWheel"
          />

          <div
            v-else-if="!isLive"
            class="stage-empty"
          >
            <Smartphone
              :size="28"
              class="stage-icon"
            />
            <p v-if="viewMode === 'cdp'">
              {{
                targets.length
                  ? '正在连接手机画面…'
                  : '手机上没有可以调试的网页。可以在上方输入网址，用手机 Chrome 打开，或切换到「整机画面」。'
              }}
            </p>
            <p v-else>正在读取手机屏幕画面…</p>
            <div class="stage-actions">
              <button
                v-if="viewMode === 'cdp'"
                class="chip-btn"
                @click="refreshTargets(true)"
              >
                重新查找网页
              </button>
              <button
                v-if="viewMode === 'cdp'"
                class="chip-btn is-primary"
                @click="switchMode('screen')"
              >
                切换到整机画面
              </button>
            </div>
          </div>
        </div>
      </section>

      <div
        class="resizer"
        @pointerdown="startResize"
      />

      <section class="console-pane">
        <header class="console-head">
          <div
            class="pane-tabs"
            role="tablist"
            aria-label="手机调试信息"
          >
            <button
              v-for="item in paneTabs"
              :key="item.key"
              class="pane-tab"
              role="tab"
              :aria-selected="paneTab === item.key"
              @click="paneTab = item.key"
            >
              {{ item.label }}
              <span
                v-if="item.count"
                class="pill-count"
              >
                {{ item.count }}
              </span>
            </button>
          </div>

          <div
            v-if="paneTab === 'network'"
            class="level-filters"
          >
            <button
              v-for="item in netKinds"
              :key="item.key"
              class="filter-pill"
              :class="{ 'is-active': netKind === item.key }"
              @click="netKind = item.key"
            >
              {{ item.label }}
              <span
                v-if="item.key === 'error' && phoneNetwork?.errors"
                class="pill-count"
              >
                {{ phoneNetwork.errors }}
              </span>
            </button>
          </div>
          <div
            v-else
            class="level-filters"
          >
            <button
              v-for="item in levelOptions"
              :key="item.key"
              class="filter-pill"
              :class="{ 'is-active': levelFilter === item.key }"
              @click="levelFilter = item.key"
            >
              {{ item.label }}
              <span
                v-if="item.count"
                class="pill-count"
              >
                {{ item.count }}
              </span>
            </button>
          </div>

          <div class="console-tools">
            <input
              v-if="paneTab === 'network'"
              v-model="netQuery"
              class="search-input"
              type="search"
              placeholder="筛选请求…"
            />
            <input
              v-else
              v-model="consoleQuery"
              class="search-input"
              type="search"
              placeholder="筛选日志…"
            />
            <label
              v-if="paneTab === 'network' && viewMode === 'cdp'"
              class="net-toggle"
              data-tip="直接从手机网页记录请求，不装证书也能看到 HTTPS 内容"
            >
              <input
                class="form--checkbox"
                type="checkbox"
                :checked="inspectState.captureNetwork"
                @change="toggleCaptureNet"
              />
              <span>记录网页请求</span>
            </label>
            <button
              v-if="paneTab === 'network'"
              class="icon-btn-sm"
              aria-label="清空手机请求"
              data-tip="清空这里的列表，「网络请求」里的记录会保留"
              @click="phoneNetwork?.clear()"
            >
              <Trash2 :size="14" />
            </button>
            <button
              v-else
              class="icon-btn-sm"
              aria-label="清空控制台"
              data-tip="清空控制台日志"
              @click="clearConsole"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </header>

        <PhoneNetwork
          v-show="paneTab === 'network'"
          ref="phoneNetwork"
          :active="active && paneTab === 'network'"
          :actions="actions"
          :kind="netKind"
          :term="netQuery"
          :is-connected="Boolean(usb?.active)"
          @connect="quickConnectProxy"
          @create="(rule) => emit('create', rule)"
          @open="(id) => emit('openRequest', id)"
        />
        <div
          v-show="paneTab === 'console'"
          ref="consoleListRef"
          class="console-list"
        >
          <div
            v-if="!filteredLogs.length"
            class="console-empty"
          >
            <template v-if="inspectState.mode === 'cdp'">
              已连接，页面的日志、警告和异常会显示在这里。
            </template>
            <template v-else>
              {{
                viewMode === 'screen'
                  ? '整机画面没有控制台。切换到「网页画面」可以查看网页日志。'
                  : '在左侧选择手机上的网页后，这里会显示它的日志和报错。'
              }}
            </template>
          </div>

          <div
            v-for="item in filteredLogs"
            :key="item.seq"
            class="log-row"
            :data-copy="item.text"
            :class="'is-' + item.level"
          >
            <span class="log-mark">{{ levelMark(item.level) }}</span>
            <span
              v-if="item.parts"
              class="log-text"
            >
              <template
                v-for="(part, index) in item.parts"
                :key="index + ':' + (part.id ?? '')"
              >
                <span
                  v-if="index && !(part.isJoined && item.parts[index - 1].isJoined)"
                  v-text="' '"
                />
                <ObjectTree
                  v-if="part.id"
                  :value="part"
                  :load="loadObject"
                />
                <span
                  v-else
                  v-text="part.text"
                />
              </template>
            </span>
            <span
              v-else
              class="log-text"
              v-text="item.text"
            />
            <span class="log-meta">
              <span
                v-if="item.url"
                class="log-source"
              >
                {{ shortSource(item.url) }}
              </span>
              <span class="log-time">{{ formatTime(item.at) }}</span>
            </span>
          </div>
        </div>

        <form
          v-show="paneTab === 'console'"
          class="console-input-bar"
          @submit.prevent="runEval"
        >
          <ChevronRight
            :size="15"
            class="prompt-icon"
          />
          <input
            v-model="evalText"
            class="eval-input"
            type="text"
            spellcheck="false"
            :disabled="inspectState.mode !== 'cdp'"
            :placeholder="
              inspectState.mode === 'cdp'
                ? '在手机网页执行 JS，例如 document.title'
                : '连接手机网页后可执行 JS'
            "
            @keydown.up.prevent="historyStep(-1)"
            @keydown.down.prevent="historyStep(1)"
          />
        </form>
      </section>
    </div>
  </section>
</template>
<script lang="ts" setup>
/** 手机调试全屏工作区：左半区为手机实时同步预览与触控反控，右半区为实时控制台打印与 JS 交互执行。 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  Home,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  TriangleAlert,
  Usb,
  Wifi
} from 'lucide-vue-next'
import type {
  UsbConsoleEntryInfo,
  UsbInspectEventInfo,
  UsbInspectStateInfo,
  UsbInspectTargetInfo,
  UsbStatusInfo
} from '@/module/debug'
import TraceButton from './TraceButton.vue'
import PhoneNetwork from './PhoneNetwork.vue'
import type { PhoneAction } from '@/renderer/tool/phone-traffic'
import type { Rule } from '@/module/rule'
import { workbench } from '@/renderer/store/workbench'
import ObjectTree, { type LoadObject } from '@/renderer/component/ObjectTree.vue'
import { toast } from '@/renderer/component/Toast'
import { usePhoneTouch } from '@/renderer/hook/use-phone-touch'
import { usePhoneVideo } from '@/renderer/hook/use-phone-video'
import { menu, openDropdown } from '@/renderer/tool/menu'
import WindowControls from '@/renderer/component/WindowControls.vue'

const props = defineProps<{ active: boolean }>()
const emit = defineEmits<{
  openDialog: [kind: 'usb' | 'lan']
  create: [rule: Rule]
  openRequest: [id: string]
}>()

const usb = ref<UsbStatusInfo | null>(null)
const selectedSerial = ref('')
const loadingUsb = ref(false)
const proxyMore = ref<HTMLElement>()
const isMenuOpen = computed(() => Boolean(menu.value && menu.value.anchor === proxyMore.value))
const loadingTargets = ref(false)
const busy = ref(false)

const viewMode = ref<'cdp' | 'screen'>('cdp')
const targets = ref<UsbInspectTargetInfo[]>([])
const selectedTargetKey = ref('')
const phoneUrl = ref('')
const frameSrc = ref('')
const videoCanvas = ref<HTMLCanvasElement>()
/** 当前宽度下出现过的最大画面高度。键盘弹出时画面会变矮，按它计算缩放可以避免预览忽大忽小。 */
const fullFrame = { width: 0, height: 0 }
const frameRatio = ref(390 / 844)
const keepScale = (width: number, height: number) => {
  if (!width || !height) return
  if (Math.abs(width - fullFrame.width) > 2) fullFrame.height = 0
  fullFrame.width = width
  fullFrame.height = Math.max(fullFrame.height, height)
  frameRatio.value = fullFrame.width / fullFrame.height
}
const consoleListRef = ref<HTMLElement>()

const inspectState = ref<UsbInspectStateInfo>({
  mode: 'off',
  serial: null,
  socket: null,
  targetId: null,
  title: '',
  url: '',
  captureNetwork: true,
  width: 390,
  height: 844
})

const logs = ref<UsbConsoleEntryInfo[]>([])
const levelFilter = ref<'all' | 'log' | 'warning' | 'error'>('all')
const consoleQuery = ref('')
const evalText = ref('')
const evalHistory = ref<string[]>([])
const historyIndex = ref(-1)
const previewWidth = ref(390)

const paneTab = ref<'console' | 'network'>('console')
const phoneNetwork = ref<InstanceType<typeof PhoneNetwork>>()
const netKinds = [
  { key: 'all', label: '全部' },
  { key: 'api', label: '接口' },
  { key: 'error', label: '错误' }
] as const
const netKind = ref<(typeof netKinds)[number]['key']>('all')
const netQuery = ref('')
const paneTabs = computed(() => [
  { key: 'console' as const, label: '控制台', count: 0 },
  { key: 'network' as const, label: '网络', count: phoneNetwork.value?.total ?? 0 }
])
// 整机画面没有控制台内容，直接显示请求。
watch(viewMode, (mode) => {
  if (mode === 'screen') paneTab.value = 'network'
})

/** 在手机画面上做过的操作，与请求按时间排在一起。 */
const actions = ref<PhoneAction[]>([])
let actionId = 0
const addAction = (label: string, at = Date.now()) => {
  actions.value = [...actions.value.slice(-199), { id: ++actionId, label, at }]
}

const targetKey = (item: UsbInspectTargetInfo) => item.socket + '::' + item.id

const readyDevice = computed(() => {
  const list = usb.value?.devices ?? []
  return (
    list.find((d) => d.serial === selectedSerial.value && d.state === 'device') ??
    list.find((d) => d.state === 'device') ??
    null
  )
})
const unauthorizedDevice = computed(
  () => (usb.value?.devices ?? []).find((d) => d.state === 'unauthorized') ?? null
)

const levelOptions = computed(() => {
  const warns = logs.value.filter((l) => l.level === 'warning').length
  const errors = logs.value.filter((l) => l.level === 'error').length
  return [
    { key: 'all' as const, label: '全部', count: 0 },
    { key: 'log' as const, label: '日志', count: 0 },
    { key: 'warning' as const, label: '警告', count: warns },
    { key: 'error' as const, label: '错误', count: errors }
  ]
})

const filteredLogs = computed(() => {
  const q = consoleQuery.value.trim().toLowerCase()
  return logs.value.filter((item) => {
    if (levelFilter.value === 'log' && !['log', 'info', 'debug', 'command', 'result'].includes(item.level)) {
      return false
    }
    if (levelFilter.value === 'warning' && item.level !== 'warning') return false
    if (levelFilter.value === 'error' && item.level !== 'error') return false
    if (q && !item.text.toLowerCase().includes(q) && !(item.url ?? '').toLowerCase().includes(q)) return false
    return true
  })
})

const stateLabel = (s: string) =>
  s === 'device' ? '已授权' : s === 'unauthorized' ? '待手机确认' : s === 'offline' ? '离线' : s

const levelMark = (level: UsbConsoleEntryInfo['level']) => {
  if (level === 'command') return '›'
  if (level === 'result') return '‹'
  if (level === 'error') return '✕'
  if (level === 'warning') return '!'
  return '·'
}

const shortSource = (url: string) => {
  try {
    const idx = url.lastIndexOf('/')
    const name = idx >= 0 ? url.slice(idx + 1) : url
    // 网站首页没有文件名，与 Chrome 一样写成 (index)。
    return !name || name.startsWith(':') ? '(index)' + name : name
  } catch {
    return url
  }
}

const formatTime = (at: number) =>
  new Date(at).toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit'
  })

const scrollConsoleBottom = async () => {
  await nextTick()
  const el = consoleListRef.value
  if (el) el.scrollTop = el.scrollHeight
}

/** 正在往上翻看日志或展开的对象时，不被新日志拉回底部。 */
const isAtBottom = () => {
  const el = consoleListRef.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24
}

const loadObject: LoadObject = async ({ id, range, getter }) => {
  // 响应式对象不能直接传给主进程，范围需要复制一份。
  const res = await window.wavelock.debug({ kind: 'usbProps', id, getter, range: range && { ...range } })
  if (!res.success) return { message: res.message }
  return { props: res.data.usbProps, value: res.data.usbValue }
}

const refreshUsb = async () => {
  loadingUsb.value = true
  try {
    const res = await window.wavelock.debug({ kind: 'usbStatus' })
    if (res.success && res.data.usb) {
      usb.value = res.data.usb
      const devices = res.data.usb.devices
      if (!selectedSerial.value || !devices.some((d) => d.serial === selectedSerial.value)) {
        selectedSerial.value =
          res.data.usb.active?.serial ??
          devices.find((d) => d.state === 'device')?.serial ??
          devices[0]?.serial ??
          ''
      }
    }
  } finally {
    loadingUsb.value = false
  }
}

const refreshTargets = async (autoAttach = false) => {
  const dev = readyDevice.value
  if (!dev || loadingTargets.value) return
  loadingTargets.value = true
  try {
    const res = await window.wavelock.debug({ kind: 'usbTargets', serial: dev.serial })
    if (res.success && res.data.usbTargets) {
      targets.value = res.data.usbTargets
      const currentKey =
        inspectState.value.socket && inspectState.value.targetId
          ? inspectState.value.socket + '::' + inspectState.value.targetId
          : ''
      if (currentKey && targets.value.some((t) => targetKey(t) === currentKey)) {
        selectedTargetKey.value = currentKey
      } else if (targets.value.length) {
        selectedTargetKey.value = targetKey(targets.value[0])
        if (autoAttach && viewMode.value === 'cdp') {
          await attachSelectedTarget()
        }
      } else {
        selectedTargetKey.value = ''
      }
    }
  } finally {
    loadingTargets.value = false
  }
}

const attachSelectedTarget = async () => {
  const dev = readyDevice.value
  const item = targets.value.find((t) => targetKey(t) === selectedTargetKey.value)
  if (!dev || !item) return
  frameSrc.value = ''
  const res = await window.wavelock.debug({
    kind: 'usbAttach',
    serial: dev.serial,
    socket: item.socket,
    targetId: item.id,
    captureNetwork: inspectState.value.captureNetwork
  })
  if (!res.success) {
    toast(res.message)
    return
  }
  if (res.data.usbInspect) {
    inspectState.value = res.data.usbInspect
    phoneUrl.value = res.data.usbInspect.url
  }
  if (res.data.usbLogs) {
    logs.value = res.data.usbLogs
    void scrollConsoleBottom()
  }
}

const switchMode = async (mode: 'cdp' | 'screen') => {
  viewMode.value = mode
  const dev = readyDevice.value
  if (!dev) return
  frameSrc.value = ''
  touch.stop()
  if (mode === 'screen') {
    const res = await window.wavelock.debug({ kind: 'usbScreen', serial: dev.serial })
    if (!res.success) toast(res.message)
    else if (res.data.usbInspect) inspectState.value = res.data.usbInspect
  } else {
    await window.wavelock.debug({ kind: 'usbDetach' })
    await refreshTargets(true)
  }
}

const quickConnectProxy = async () => {
  const dev = readyDevice.value
  if (!dev) return
  busy.value = true
  try {
    const res = await window.wavelock.debug({
      kind: 'usbConnect',
      serial: dev.serial,
      syncPcProxy: true,
      syncSystemProxy: false
    })
    if (res.success && res.data.usb) {
      usb.value = res.data.usb
      toast(
        res.data.usb.active?.upstreamProxy
          ? '已开启 USB 代理，其余请求使用电脑代理。以后插上这台手机会自动接入'
          : '已开启 USB 代理，以后插上这台手机会自动接入'
      )
    } else if (!res.success) {
      toast(res.message)
    }
  } finally {
    busy.value = false
  }
}

const disconnectProxy = async () => {
  busy.value = true
  try {
    const res = await window.wavelock.debug({ kind: 'usbDisconnect' })
    if (res.success && res.data.usb) {
      usb.value = res.data.usb
      toast('已断开 USB 代理并恢复手机网络，不再自动接入')
    }
  } finally {
    busy.value = false
  }
}

const pushCert = async () => {
  const dev = readyDevice.value
  if (!dev) return
  busy.value = true
  try {
    const res = await window.wavelock.debug({ kind: 'usbCert', serial: dev.serial })
    if (res.success) toast(res.data.usbMessage || '证书已推送到手机')
    else toast(res.message)
  } finally {
    busy.value = false
  }
}

const rescanDevices = async () => {
  await refreshUsb()
  const count = usb.value?.devices.length ?? 0
  toast(count ? '已刷新，发现 ' + count + ' 台手机' : '已刷新，未发现手机')
}

/** 不常用的手机代理操作收在主按钮旁边，没有可用手机时仍能打开选项和 Wi-Fi 代理。 */
const showProxyMenu = () => {
  if (!proxyMore.value) return
  openDropdown(proxyMore.value, '手机操作', [
    [
      { label: 'USB 代理选项', icon: SlidersHorizontal, run: () => emit('openDialog', 'usb') },
      {
        label: '推送证书到手机',
        icon: ShieldCheck,
        disabled: !readyDevice.value || busy.value,
        run: pushCert
      },
      { label: 'Wi-Fi 代理', icon: Wifi, run: () => emit('openDialog', 'lan') }
    ],
    [{ label: '刷新设备', icon: RefreshCw, disabled: busy.value || loadingUsb.value, run: rescanDevices }]
  ])
}

const pickAdb = async () => {
  const res = await window.wavelock.debug({ kind: 'usbAdb' })
  if (res.success && res.data.usb) usb.value = res.data.usb
  else if (!res.success) toast(res.message)
}

const copyCmd = async () => {
  await navigator.clipboard.writeText('winget install Google.PlatformTools').catch(() => undefined)
  toast('已复制安装命令')
}

const openUrlOnPhone = async () => {
  const dev = readyDevice.value
  if (!dev || !phoneUrl.value.trim()) return
  addAction('打开网址')
  const res = await window.wavelock.debug({ kind: 'usbNavigate', serial: dev.serial, url: phoneUrl.value })
  if (!res.success) {
    toast(res.message)
    return
  }
  if (inspectState.value.mode !== 'cdp') {
    viewMode.value = 'cdp'
    setTimeout(() => void refreshTargets(true), 1200)
  }
}

const reloadPhonePage = () => {
  addAction('刷新网页')
  void window.wavelock.debug({ kind: 'usbReload' })
}

const sendPhoneKey = (key: 'back' | 'home') => {
  const dev = readyDevice.value
  if (!dev) return
  addAction(key === 'back' ? '返回' : '回到桌面')
  void window.wavelock.debug({ kind: 'usbInput', serial: dev.serial, inputKind: key })
}

const toggleCaptureNet = async (event: Event) => {
  const enabled = (event.target as HTMLInputElement).checked
  const res = await window.wavelock.debug({ kind: 'usbCaptureNet', enabled })
  if (res.success && res.data.usbInspect) inspectState.value = res.data.usbInspect
}

const clearConsole = () => {
  void window.wavelock.debug({ kind: 'usbConsoleClear' })
}

const runEval = async () => {
  const code = evalText.value.trim()
  if (!code) return
  evalHistory.value.push(code)
  historyIndex.value = evalHistory.value.length
  evalText.value = ''
  const res = await window.wavelock.debug({ kind: 'usbEval', expression: code })
  if (!res.success) toast(res.message)
  else void scrollConsoleBottom()
}

const historyStep = (delta: number) => {
  if (!evalHistory.value.length) return
  const next = Math.max(0, Math.min(evalHistory.value.length, historyIndex.value + delta))
  historyIndex.value = next
  evalText.value = evalHistory.value[next] ?? ''
}

const {
  isLive,
  push: pushVideo,
  stop: stopVideo
} = usePhoneVideo({
  canvas: videoCanvas,
  onSize: keepScale,
  onLost: () => {
    const serial = inspectState.value.serial
    if (serial && inspectState.value.mode === 'screen')
      void window.wavelock.debug({ kind: 'usbScreen', serial })
  }
})

let inputError = ''
const touch = usePhoneTouch({
  size: () => inspectState.value,
  hasWheel: () => inspectState.value.mode === 'cdp',
  onAction: addAction,
  send: (input) => {
    const { serial, mode } = inspectState.value
    if (!serial || mode === 'off') return
    void window.wavelock.debug({ kind: 'usbInput', serial, ...input }).then((res) => {
      const message = res.success ? '' : res.message
      // 拖动时会连续发送，同一个错误只提示一次。
      if (message && message !== inputError) toast(message)
      if (message || input.inputKind === 'up') inputError = message
    })
  }
})

const startResize = (event: PointerEvent) => {
  const startX = event.clientX
  const initial = previewWidth.value
  const onMove = (e: PointerEvent) => {
    previewWidth.value = Math.max(290, Math.min(620, initial + (e.clientX - startX)))
  }
  const onUp = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
}

const handleUsbEvent = (event: UsbInspectEventInfo) => {
  if (event.type === 'video') {
    if (inspectState.value.mode === 'screen') pushVideo(event)
  } else if (event.type === 'frame') {
    // 视频首帧到来前的占位截图可能晚到，不能盖住已有的视频。
    if (event.mode === 'screen' && isLive.value) return
    stopVideo()
    frameSrc.value = event.data
    inspectState.value.width = event.width
    inspectState.value.height = event.height
    keepScale(event.width, event.height)
  } else if (event.type === 'state') {
    inspectState.value = event.state
    if (event.state.url) phoneUrl.value = event.state.url
    if (event.state.mode !== 'screen') stopVideo()
    if (event.state.mode !== 'off') viewMode.value = event.state.mode
  } else if (event.type === 'console') {
    const { entry } = event
    // 重新接入网页后，手机重发的旧日志沿用原来的序号。
    const index = logs.value.length ? logs.value.findIndex((item) => item.seq === entry.seq) : -1
    if (index >= 0) {
      logs.value[index] = entry
      return
    }
    const isFollowing = isAtBottom()
    logs.value.push(entry)
    if (logs.value.length > 500) logs.value.shift()
    if (isFollowing) void scrollConsoleBottom()
  } else if (event.type === 'consoleClear') {
    logs.value = []
  } else if (event.type === 'error') {
    toast(event.message)
  }
}

const unsubUsb = window.wavelock.onUsb(handleUsbEvent)

watch(
  () => props.active,
  async (active) => {
    if (!active) {
      touch.stop()
      // 离开页面时停止手机录屏，回来再继续。
      if (inspectState.value.mode === 'screen') await window.wavelock.debug({ kind: 'usbDetach' })
      return
    }
    await refreshUsb()
    if (viewMode.value === 'screen') {
      if (readyDevice.value && props.active) await switchMode('screen')
      return
    }
    // Agent 可能已经接入网页，此时只更新列表，不重新接入。
    if (readyDevice.value && inspectState.value.mode !== 'screen') {
      await refreshTargets(inspectState.value.mode === 'off')
    }
  },
  { immediate: true }
)

// 手机会随本机代理自动接入，拔出时自动断开。
watch(
  () => workbench.state.value?.usb?.serial,
  async (serial) => {
    if (!props.active || serial === usb.value?.active?.serial) return
    const before = readyDevice.value?.serial
    await refreshUsb()
    if (!readyDevice.value || readyDevice.value.serial === before) return
    if (viewMode.value === 'screen') await switchMode('screen')
    else await refreshTargets(inspectState.value.mode === 'off')
  }
)

onMounted(async () => {
  const st = await window.wavelock.debug({ kind: 'usbInspectState' })
  if (st.success) {
    if (st.data.usbInspect && st.data.usbInspect.mode !== 'off') {
      inspectState.value = st.data.usbInspect
      if (st.data.usbInspect.url) phoneUrl.value = st.data.usbInspect.url
      viewMode.value = st.data.usbInspect.mode === 'screen' ? 'screen' : 'cdp'
    }
    if (st.data.usbLogs?.length) logs.value = st.data.usbLogs
  }
})

onBeforeUnmount(() => {
  unsubUsb()
})
</script>
<style lang="less" scoped>
.view--mobile-workspace {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: var(--paper);

  .top-bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 4px;
    height: var(--title-bar);
    padding-left: 16px;
    border-bottom: var(--hairline);
    -webkit-app-region: drag;
    user-select: none;
  }

  .title {
    flex-shrink: 0;
    margin-right: 10px;
    .page-title();
  }

  .bar-left {
    display: flex;
    align-items: center;
    margin-right: auto;
    min-width: 0;
    -webkit-app-region: no-drag;
  }

  .trace {
    -webkit-app-region: no-drag;
  }

  // 主按钮和下拉箭头共用一个外框，中间用细线分开。
  .proxy-group {
    display: flex;
    flex-shrink: 0;
    margin-right: 6px;
    border: var(--border);
    border-radius: 6px;
    background: var(--elevated);
    -webkit-app-region: no-drag;
  }

  .proxy-main,
  .proxy-more {
    .action();
    min-height: 28px;
    border-radius: 5px;
  }

  .proxy-main {
    border-radius: 5px 0 0 5px;

    &.is-live {
      color: var(--recording);
    }

    & + .proxy-more {
      padding-inline: 6px;
      border-left: var(--hairline);
      border-radius: 0 5px 5px 0;
    }
  }

  .proxy-more[aria-expanded='true'] {
    background: var(--hover);
    color: var(--ink);
  }

  .device-picker {
    position: relative;
    display: flex;
    align-items: center;
    min-width: 0;
  }

  .device-icon {
    position: absolute;
    left: 9px;
    color: var(--muted);
    pointer-events: none;
  }

  .device-select {
    max-width: 240px;
    min-height: 30px;
    padding: 4px 9px 4px 30px;
    border-radius: 6px;
    font: 500 13px/20px var(--body);
    color: var(--text);
    field-sizing: content;

    &:hover,
    &:open {
      background: var(--hover);
      color: var(--ink);
    }
  }

  .chip-btn {
    .secondary();

    &.is-primary {
      .primary();
      border-color: transparent;
    }
  }

  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--recording);
  }

  .icon-btn-sm {
    .icon-btn();
  }

  .empty-center {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    padding: 24px;
  }

  .guide-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    max-width: 480px;

    .warn-icon {
      color: var(--warning);
      margin-bottom: 10px;
    }
    .accent-icon {
      color: var(--subtle);
      margin-bottom: 10px;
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

  .cmd-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 14px;
    padding: 7px 10px;
    border-radius: 6px;
    border: var(--hairline);
    background: var(--rail);
    code {
      font: 500 12px/1.3 var(--mono);
      color: var(--ink);
    }
  }

  .guide-actions {
    display: flex;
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

  .split-body {
    display: flex;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }

  .preview-pane {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    min-width: 290px;
    max-width: 55%;
  }

  .pane-head {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 8px;
    height: var(--tool-bar);
    padding: 0 8px 0 12px;
  }

  .mode-switch {
    .segments();
  }

  .mode-btn {
    .segment();
  }

  .target-row {
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;
    gap: 2px;
  }

  .target-select {
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 9px;
    overflow: hidden;
    border-radius: 6px;
    font-size: 13px;
    color: var(--text);

    &:hover,
    &:open {
      background: var(--hover);
      color: var(--ink);
    }
  }

  .screen-meta {
    .ellipsis();
    font-size: 12px;
    color: var(--muted);
  }

  .phone-url-bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 2px;
    padding: 0 8px 8px;
    border-bottom: var(--hairline);
  }

  .url-input {
    flex: 1;
    min-width: 0;
    height: 30px;
    padding: 0 10px;
    margin-inline: 4px;
    .quiet-field();
    font: 12px/1 var(--mono);

    &::placeholder {
      font-family: var(--body);
    }
  }

  .stage {
    display: flex;
    justify-content: center;
    flex: 1;
    min-height: 0;
    padding: 16px;
    background: var(--soft);
    overflow: hidden;
    container-type: size;
  }

  /* 与 Chrome 设备模式一致，只用细线区分网页和背景，不模拟手机外壳。 */
  .phone-frame {
    display: block;
    align-self: flex-start;
    width: min(100%, calc(100cqh * var(--ratio)));
    height: auto;
    box-shadow: 0 0 0 1px var(--outline);
    background: var(--paper);
    cursor: pointer;
    user-select: none;
    touch-action: none;
  }

  .stage-empty {
    display: flex;
    align-self: center;
    flex-direction: column;
    align-items: center;
    max-width: 280px;
    gap: 10px;
    font-size: 13px;
    line-height: 1.6;
    color: var(--muted);
    text-align: center;

    .stage-icon {
      color: var(--subtle);
    }

    .stage-actions {
      display: flex;
      gap: 8px;
      margin-top: 4px;
    }
  }

  .resizer {
    position: relative;
    z-index: 1;
    flex: 0 0 1px;
    background: var(--line);
    cursor: col-resize;

    // 分隔线只有 1px，用透明区域扩大可拖动范围。
    &::after {
      position: absolute;
      inset: 0 -4px;
      content: '';
    }

    &:hover::after {
      background: linear-gradient(var(--accent), var(--accent)) center / 2px 100% no-repeat;
    }
  }

  .console-pane {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    min-height: 0;
    container-type: inline-size;
  }

  .console-head {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 12px;
    height: var(--tool-bar);
    padding: 0 8px 0 16px;
    border-bottom: var(--hairline);
  }

  .pane-tabs {
    .segments();
  }

  .pane-tab {
    .segment();

    &[aria-selected='true'] {
      .sliding-target();
      background: transparent;
      color: var(--ink);
    }
  }

  .pill-count {
    font-weight: 400;
    font-variant-numeric: tabular-nums;
    color: var(--subtle);
  }

  .level-filters {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    gap: 2px;
  }

  .filter-pill {
    .action();
    gap: 5px;
    min-height: 26px;
    padding: 2px 8px;
    font: 400 12px/18px var(--body);
    color: var(--muted);

    &.is-active {
      background: var(--selected);
      font-weight: 600;
      color: var(--ink);
    }
  }

  .console-tools {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    flex: 1;
    min-width: 0;
    gap: 10px;
  }

  .search-input {
    width: 170px;
    min-width: 60px;
    height: 30px;
    padding: 0 10px;
    .quiet-field();
    font-size: 13px;
  }

  .net-toggle {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    gap: 6px;
    font-size: 13px;
    color: var(--text);
    cursor: pointer;
    user-select: none;
  }

  .console-list {
    flex: 1;
    min-height: 0;
    overflow: auto;
    font: 12px/20px var(--mono);
  }

  .console-empty {
    padding: 48px 24px;
    font: 13px/1.6 var(--body);
    color: var(--muted);
    text-align: center;
  }

  .log-row {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 4px 12px;
    border-bottom: var(--hairline);
    color: var(--ink);

    &.is-warning {
      background: var(--warning-soft);
      color: var(--warning);
    }
    &.is-error {
      background: var(--alert);
      color: var(--danger);
    }
    &.is-command {
      color: var(--accent-ink);
    }
    &.is-result {
      color: var(--muted);
    }
  }

  .log-mark {
    flex-shrink: 0;
    width: 14px;
    text-align: center;
    opacity: 0.75;
    user-select: none;
  }

  .log-text {
    flex: 1;
    min-width: 0;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .log-meta {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    gap: 10px;
    font-size: 11px;
    color: var(--muted);
    user-select: none;
  }

  .log-source {
    max-width: 160px;
    .ellipsis();
  }

  .console-input-bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 8px;
    height: 38px;
    padding: 0 12px;
    border-top: var(--hairline);

    .prompt-icon {
      color: var(--accent);
    }

    .eval-input {
      flex: 1;
      min-width: 0;
      height: 100%;
      font: 12px/1 var(--mono);
      color: var(--ink);

      &::placeholder {
        font: 13px/1 var(--body);
      }
    }
  }

  .is-spinning {
    animation: spin 0.9s linear infinite;
  }

  @container (max-width: 560px) {
    .net-toggle span,
    .log-source {
      display: none;
    }
  }

  @container (max-width: 440px) {
    .log-meta {
      display: none;
    }
    .console-head {
      gap: 8px;
      padding-left: 12px;
    }
    .filter-pill {
      padding-inline: 6px;
    }
  }

  @container (max-width: 340px) {
    .search-input {
      display: none;
    }
    .filter-pill {
      padding-inline: 4px;
    }
    .console-tools {
      gap: 4px;
    }
  }
}

@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
