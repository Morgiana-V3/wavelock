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
          <code>{{ adbCommand }}</code>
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
            选择 {{ adbName }}
          </button>
          <button
            class="btn-secondary"
            @click="emit('openDialog', 'lan')"
          >
            用 Wi-Fi 连接 iPhone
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
            用 Wi-Fi 连接 iPhone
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
          <div class="url-field">
            <input
              v-model="phoneUrl"
              class="url-input"
              type="text"
              spellcheck="false"
              placeholder="输入网址，在手机上打开"
            />
            <button
              type="button"
              class="page-btn"
              popovertarget="phone-page-panel"
              aria-label="选择网页"
              data-tip="手机上打开的网页和历史网址"
            >
              <ChevronDown :size="14" />
            </button>
            <PhonePagePanel
              id="phone-page-panel"
              :targets="targets"
              :current="inspectState.mode === 'cdp' ? inspectState : undefined"
              @open="refreshTargets"
              @attach="attachTarget($event.socket, $event.id)"
              @navigate="handleHistory"
            />
            <button
              type="button"
              class="qr-btn"
              popovertarget="phone-url-qr"
              aria-label="网址二维码"
              :disabled="!qrUrl"
            >
              <QrCodeIcon :size="14" />
            </button>
            <div
              id="phone-url-qr"
              class="qr-panel"
              popover
              @toggle="isQrOpen = $event.newState === 'open'"
            >
              <QrCode
                v-if="isQrOpen"
                :url="qrUrl"
              />
            </div>
          </div>
          <select
            v-if="browsers.length > 1"
            v-model="browser"
            class="browser-select form--select"
            aria-label="用哪个浏览器打开"
            data-tip="用哪个浏览器打开网址"
          >
            <option
              v-for="item in browsers"
              :key="item.id"
              class="option"
              :value="item.id"
            >
              {{ item.name }}
            </option>
          </select>
          <button
            type="submit"
            class="icon-btn-sm"
            aria-label="打开网址"
            data-tip="在选中的浏览器里打开"
            :disabled="isOpening || !phoneUrl.trim()"
          >
            <RefreshCw
              v-if="isOpening"
              :size="13"
              class="is-spinning"
            />
            <ArrowRight
              v-else
              :size="14"
            />
          </button>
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

        <div
          class="stage"
          :class="{ 'is-picking': isPicking }"
        >
          <canvas
            v-show="isLive"
            ref="videoCanvas"
            class="phone-frame"
            :style="{ '--ratio': frameRatio }"
            role="img"
            aria-label="手机实时画面"
            @pointerdown="onFrameDown"
            @pointermove="onFrameMove"
            @pointerup="touch.onUp"
            @pointercancel="touch.onCancel"
            @pointerleave="clearNode"
            @click="isPicking && onPick($event)"
            @wheel.prevent="onFrameWheel"
          />
          <img
            v-if="frameSrc && !isLive"
            :src="frameSrc"
            class="phone-frame"
            :style="{ '--ratio': frameRatio }"
            draggable="false"
            alt="手机实时预览画面"
            @pointerdown="onFrameDown"
            @pointermove="onFrameMove"
            @pointerup="touch.onUp"
            @pointercancel="touch.onCancel"
            @pointerleave="clearNode"
            @click="isPicking && onPick($event)"
            @wheel.prevent="onFrameWheel"
          />

          <div
            v-else-if="!isLive"
            class="stage-empty"
          >
            <Smartphone
              :size="28"
              class="stage-icon"
            />
            <p>{{ inspectState.isMirroring ? '正在读取手机画面…' : '手机画面已断开' }}</p>
            <button
              v-if="!inspectState.isMirroring"
              class="chip-btn"
              @click="startScreen"
            >
              重新连接画面
            </button>
          </div>

          <NodeHighlight
            v-if="hovered"
            :node="hovered.node"
            :area="hovered.area"
          />
          <p
            v-if="isPicking"
            class="pick-hint"
          >
            移动鼠标查看元素，点击选中
          </p>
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
              @click="selectPane(item.key)"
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
            v-if="paneTab === 'network'"
            class="console-tools"
          >
            <input
              v-model="netQuery"
              class="search-input"
              type="search"
              placeholder="筛选请求…"
            />
            <label
              v-if="inspectState.mode === 'cdp'"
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
              class="icon-btn-sm"
              aria-label="清空手机请求"
              data-tip="清空这里的列表，「网络抓取」里的记录会保留"
              @click="phoneNetwork?.clear()"
            >
              <Trash2 :size="14" />
            </button>
          </div>
        </header>

        <div
          v-if="isLocked && paneTab === 'console'"
          class="follow-tip"
        >
          <span class="follow-text">{{ lockedText }}</span>
          <button
            v-if="inspectState.mode === 'cdp'"
            type="button"
            class="chip-btn"
            @click="isOldPage = !isOldPage"
          >
            {{ isOldPage ? '查看网页日志' : '查看之前的网页' }}
          </button>
          <template v-if="front?.app === 'com.tencent.mm'">
            <button
              type="button"
              class="chip-btn"
              popovertarget="wechat-debug-qr"
            >
              开启微信调试
            </button>
            <div
              id="wechat-debug-qr"
              class="qr-panel"
              popover
              @toggle="isWechatQrOpen = $event.newState === 'open'"
            >
              <QrCode
                v-if="isWechatQrOpen"
                :url="wechatDebugUrl"
              />
            </div>
          </template>
        </div>

        <PhoneLogs
          v-if="isLocked"
          v-show="paneTab === 'console' && isLogs"
          ref="phoneLogs"
          :active="active && paneTab === 'console' && isLogs"
          :app="front?.name ?? ''"
          :is-connected="Boolean(usb?.active)"
          @connect="quickConnectProxy"
          @check="certSerial = readyDevice?.serial ?? ''"
        />
        <PhoneDevTools
          v-show="paneTab === 'console' && !isLogs"
          :active="active && paneTab === 'console' && !isLogs"
          :target-id="inspectState.mode === 'cdp' ? inspectState.targetId : null"
        />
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
      </section>
    </div>

    <PhoneCertDialog
      v-if="certSerial"
      :serial="certSerial"
      :browser="browser"
      @close="certSerial = ''"
    />
  </section>
</template>
<script lang="ts" setup>
/** 手机调试全屏工作区：左边是手机整机画面，右边是当前网页的开发者工具和请求列表。 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  Copy,
  Home,
  QrCode as QrCodeIcon,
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
  UsbInspectEventInfo,
  UsbInspectStateInfo,
  UsbInspectTargetInfo,
  UsbStatusInfo
} from '@/module/debug'
import TraceButton from './TraceButton.vue'
import PhoneDevTools from './PhoneDevTools.vue'
import PhoneLogs from './PhoneLogs.vue'
import PhoneNetwork from './PhoneNetwork.vue'
import PhonePagePanel from './PhonePagePanel.vue'
import type { PhoneAction } from '@/renderer/tool/phone-traffic'
import { completeUrl } from '@/module/address'
import type { Rule } from '@/module/rule'
import { workbench } from '@/renderer/store/workbench'
import NodeHighlight from '@/renderer/component/NodeHighlight.vue'
import { toast } from '@/renderer/component/Toast'
import { copy } from '@/renderer/tool/copy'
import { useNodePick } from '@/renderer/hook/use-node-pick'
import { usePhoneFollow } from '@/renderer/hook/use-phone-follow'
import { usePhoneTouch } from '@/renderer/hook/use-phone-touch'
import { usePhoneVideo } from '@/renderer/hook/use-phone-video'
import { menu, openDropdown } from '@/renderer/tool/menu'
import { addHistory } from '@/renderer/tool/url-history'
import WindowControls from '@/renderer/component/WindowControls.vue'
import { adbCommand, adbName } from '@/renderer/tool/platform'
import PhoneCertDialog from './PhoneCertDialog.vue'
import QrCode from '@/renderer/component/QrCode.vue'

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

const targets = ref<UsbInspectTargetInfo[]>([])
const phoneUrl = ref('')
const browsers = ref<{ id: string; name: string }[]>([])
const browser = ref('')
const isOpening = ref(false)
const isQrOpen = ref(false)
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

/** 可以生成二维码的网址，格式不对或超出二维码容量时为空 */
const qrUrl = computed(() => {
  const url = URL.parse(completeUrl(phoneUrl.value.trim()))
  return url && /^https?:$/.test(url.protocol) && url.href.length <= 2900 ? url.href : ''
})
const onFrameWheel = (event: WheelEvent) => {
  // 滚动后元素位置会变，等鼠标再移动时重新标出。
  clearNode()
  touch.onWheel(event)
}

const inspectState = ref<UsbInspectStateInfo>({
  mode: 'off',
  isMirroring: false,
  serial: null,
  socket: null,
  targetId: null,
  title: '',
  url: '',
  captureNetwork: true,
  width: 390,
  height: 844
})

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
  { key: 'network' as const, label: '网络抓取', count: phoneNetwork.value?.total ?? 0 }
])
/** 在手机画面上做过的操作，与请求按时间排在一起。 */
const actions = ref<PhoneAction[]>([])
let actionId = 0
const addAction = (label: string, at = Date.now()) => {
  actions.value = [...actions.value.slice(-199), { id: ++actionId, label, at }]
}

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

const stateLabel = (s: string) =>
  s === 'device' ? '已授权' : s === 'unauthorized' ? '待手机确认' : s === 'offline' ? '离线' : s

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

const refreshTargets = async () => {
  const dev = readyDevice.value
  if (!dev || loadingTargets.value) return
  loadingTargets.value = true
  try {
    const res = await window.wavelock.debug({ kind: 'usbTargets', serial: dev.serial })
    if (res.success) targets.value = res.data.usbTargets ?? []
  } finally {
    loadingTargets.value = false
  }
}

const attachTarget = async (socket: string, targetId: string) => {
  const dev = readyDevice.value
  if (!dev) return
  const res = await window.wavelock.debug({
    kind: 'usbAttach',
    serial: dev.serial,
    socket,
    targetId,
    captureNetwork: inspectState.value.captureNetwork
  })
  if (!res.success) {
    toast(res.message)
  } else if (res.data.usbInspect) {
    inspectState.value = res.data.usbInspect
    phoneUrl.value = res.data.usbInspect.url
  }
  await refreshTargets()
}

const startScreen = async () => {
  const dev = readyDevice.value
  if (!dev) return
  const res = await window.wavelock.debug({ kind: 'usbScreen', serial: dev.serial })
  if (!res.success) toast(res.message)
  else if (res.data.usbInspect) inspectState.value = res.data.usbInspect
}

/** 微信自带的网页调试开关，用微信打开后生效 */
const wechatDebugUrl = 'http://debugxweb.qq.com/?inspector=true'
const isWechatQrOpen = ref(false)

const { front, reset: resetFollow } = usePhoneFollow({
  serial: () => (props.active ? readyDevice.value?.serial : undefined),
  onChange: async ({ socket, targetId }) => {
    // 切到不能调试的 App 时保留原来的网页，跳去授权登录再回来，日志不会丢。
    if (!socket || !targetId) return
    const { mode, socket: oldSocket, targetId: oldId } = inspectState.value
    if (mode === 'cdp' && oldSocket === socket && oldId === targetId) return
    await attachTarget(socket, targetId)
  }
})
/** 前台 App 不能调试网页 */
const isLocked = computed(() => front.value?.canDebug === false)
/** 前台 App 不能调试时，默认显示由代理读取的网页日志，也可以切回之前接入的网页。 */
const isOldPage = ref(false)
const isLogs = computed(() => isLocked.value && !(isOldPage.value && inspectState.value.mode === 'cdp'))
watch(
  () => front.value?.app,
  () => (isOldPage.value = false)
)
const lockedText = computed(
  () =>
    front.value?.name +
    ' 不允许使用开发者工具，' +
    (isLogs.value ? '下面是通过代理读取的网页日志' : '下面仍是之前接入的网页')
)
const phoneLogs = ref<InstanceType<typeof PhoneLogs>>()
const selectPane = (key: 'console' | 'network') => {
  paneTab.value = key
  if (key === 'console' && isLogs.value) phoneLogs.value?.suggest()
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

/** 打开证书弹窗时选中的手机，为空时不显示。 */
const certSerial = ref('')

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
        run: () => (certSerial.value = readyDevice.value?.serial ?? '')
      },
      { label: 'Wi-Fi 代理（iPhone）', icon: Wifi, run: () => emit('openDialog', 'lan') }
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
  await navigator.clipboard.writeText(adbCommand).catch(() => undefined)
  toast('已复制安装命令')
}

const loadBrowsers = async (serial: string) => {
  const res = await window.wavelock.debug({ kind: 'usbBrowsers', serial })
  if (!res.success || readyDevice.value?.serial !== serial) return
  browsers.value = res.data.usbBrowsers ?? []
  // Chrome 一定能调试，装了就默认用它，否则用手机的默认浏览器。
  const preferred = browsers.value.find((item) => item.id === 'com.android.chrome') ?? browsers.value[0]
  if (!browsers.value.some((item) => item.id === browser.value)) browser.value = preferred?.id ?? ''
}
watch(
  () => readyDevice.value?.serial,
  (serial) => {
    browsers.value = []
    if (serial) void loadBrowsers(serial)
  },
  { immediate: true }
)

const openUrlOnPhone = async () => {
  const dev = readyDevice.value
  if (!dev || !phoneUrl.value.trim() || isOpening.value) return
  addAction('打开网址')
  isOpening.value = true
  try {
    const target = browsers.value.find((item) => item.id === browser.value)
    const res = await window.wavelock.debug({
      kind: 'usbNavigate',
      serial: dev.serial,
      url: phoneUrl.value,
      browser: target?.id
    })
    if (!res.success) {
      toast(res.message)
      return
    }
    addHistory('phone', completeUrl(phoneUrl.value.trim()))
    if (target && !res.data.usbAttached) toast(target.name + ' 没有开放网页调试，只能看画面和经过代理的请求')
    if (res.data.usbInspect) inspectState.value = res.data.usbInspect
    await refreshTargets()
  } finally {
    isOpening.value = false
  }
}

const handleHistory = (url: string) => {
  phoneUrl.value = url
  void openUrlOnPhone()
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

const {
  isLive,
  push: pushVideo,
  stop: stopVideo
} = usePhoneVideo({
  canvas: videoCanvas,
  onSize: keepScale,
  onLost: () => {
    const serial = inspectState.value.serial
    if (serial && inspectState.value.isMirroring) void window.wavelock.debug({ kind: 'usbScreen', serial })
  }
})

let inputError = ''
const touch = usePhoneTouch({
  size: () => inspectState.value,
  onAction: addAction,
  send: (input) => {
    const { serial, isMirroring } = inspectState.value
    if (!serial || !isMirroring) return
    void window.wavelock.debug({ kind: 'usbInput', serial, ...input }).then((res) => {
      const message = res.success ? '' : res.message
      // 拖动时会连续发送，同一个错误只提示一次。
      if (message && message !== inputError) toast(message)
      if (message || input.inputKind === 'up') inputError = message
    })
  }
})

const {
  isPicking,
  hovered,
  onMove: onPickMove,
  onPick,
  clear: clearNode,
  setPicking
} = useNodePick({ size: () => inspectState.value, onError: toast })
/** 选择元素期间，鼠标只用来查看和选中，不操作手机。 */
const onFrameDown = (event: PointerEvent) => {
  if (!isPicking.value) touch.onDown(event)
}
const onFrameMove = (event: PointerEvent) => {
  if (isPicking.value) void onPickMove(event)
  else touch.onMove(event)
}

const startResize = (event: PointerEvent) => {
  // 拖动会经过开发者工具所在的原生图层，不捕获指针就收不到后续事件。
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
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
    if (inspectState.value.isMirroring) pushVideo(event)
  } else if (event.type === 'frame') {
    // 收到截图说明视频没有画面，停掉旧视频，否则会一直停在它的最后一帧。
    stopVideo()
    frameSrc.value = event.data
    inspectState.value.width = event.width
    inspectState.value.height = event.height
    keepScale(event.width, event.height)
  } else if (event.type === 'state') {
    inspectState.value = event.state
    if (event.state.url) phoneUrl.value = event.state.url
    if (event.state.mode === 'off') {
      resetFollow()
    }
    if (!event.state.isMirroring) {
      stopVideo()
      frameSrc.value = ''
    }
  } else if (event.type === 'copy') {
    void copy(event.text)
  } else if (event.type === 'picking') {
    setPicking(event.isPicking)
  } else if (event.type === 'error') {
    toast(event.message)
  }
}

const unsubUsb = window.wavelock.onUsb(handleUsbEvent)

watch(
  () => props.active,
  (active) => active && void refreshUsb(),
  { immediate: true }
)

// 只在打开本页时读取手机画面，离开后停止录屏，已接入的网页保持不变。
watch(
  () => (props.active ? readyDevice.value?.serial : undefined),
  (serial) => {
    touch.stop()
    if (serial) {
      void startScreen()
      void refreshTargets()
    } else if (inspectState.value.isMirroring) {
      void window.wavelock.debug({ kind: 'usbScreenStop' })
    }
  },
  { immediate: true }
)

// 手机会随本机代理自动接入，拔出时自动断开。
watch(
  () => workbench.state.value?.usb?.serial,
  async (serial) => {
    if (!props.active || serial === usb.value?.active?.serial) return
    await refreshUsb()
    if (!inspectState.value.isMirroring) await startScreen()
  }
)

onMounted(async () => {
  const res = await window.wavelock.debug({ kind: 'usbInspectState' })
  if (!res.success || !res.data.usbInspect) return
  inspectState.value = res.data.usbInspect
  if (res.data.usbInspect.url) phoneUrl.value = res.data.usbInspect.url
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

  .phone-url-bar {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 2px;
    height: var(--tool-bar);
    padding: 0 8px;
    border-bottom: var(--hairline);
    anchor-name: --phone-url-bar;
  }

  .browser-select {
    flex: none;
    width: auto;
    max-width: 130px;
    height: 30px;
    padding: 0 9px;
    border-radius: 6px;
    font-size: 13px;
    color: var(--text);

    &:hover,
    &:open {
      background: var(--hover);
      color: var(--ink);
    }
  }

  .url-field {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
    margin-inline: 4px;
    anchor-name: --phone-url-field;
  }

  .url-input {
    width: 100%;
    height: 30px;
    padding: 0 60px 0 10px;
    .quiet-field();
    font: 12px/1 var(--mono);

    &::placeholder {
      font-family: var(--body);
    }
  }

  .page-btn,
  .qr-btn {
    position: absolute;
    inset: 3px 3px 3px auto;
    display: grid;
    place-items: center;
    width: 24px;
    border-radius: 5px;
    color: var(--muted);

    &:hover:enabled,
    &:has(+ [popover]:popover-open) {
      background: var(--hover);
      color: var(--ink);
    }
  }

  .page-btn {
    right: 29px;
  }

  // 由按钮打开的原生浮层，点击空白处或按 Esc 会自动收起。
  .qr-panel {
    position-area: bottom;
    margin: 8px 0 0;
    padding: 6px;
    border: var(--border);
    border-radius: 10px;
    // 深色主题下也保持白底，否则不易扫出。
    background: #fff;
    box-shadow: var(--menu-shadow);
  }

  .follow-tip {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 8px;
    padding: 8px 16px;
    border-bottom: var(--hairline);
    font-size: 12px;
    color: var(--muted);
  }

  .follow-text {
    flex: 1;
    min-width: 0;
  }

  .stage {
    position: relative;
    display: flex;
    justify-content: center;
    flex: 1;
    min-height: 0;
    padding: 16px;
    background: var(--soft);
    overflow: hidden;
    container-type: size;

    &.is-picking .phone-frame {
      cursor: crosshair;
    }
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

  .pick-hint {
    position: absolute;
    bottom: 16px;
    left: 50%;
    padding: 0 12px;
    border-radius: 6px;
    background: var(--elevated);
    box-shadow: var(--menu-shadow);
    font: 12px/28px var(--body);
    white-space: nowrap;
    color: var(--ink);
    transform: translateX(-50%);
    pointer-events: none;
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

  .is-spinning {
    animation: spin 0.9s linear infinite;
  }

  @container (max-width: 560px) {
    .net-toggle span {
      display: none;
    }
  }

  @container (max-width: 440px) {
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
