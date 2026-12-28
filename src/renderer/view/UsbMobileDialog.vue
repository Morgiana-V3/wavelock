<template>
  <Dialog
    title="USB 代理选项（Android）"
    is-wide
    hint="通过数据线让手机的请求经过 WAVELOCK，应用当前环境的规则。断开后手机恢复原来的网络。"
    @close="emit('close')"
  >
    <section class="view--usb-mobile">
      <div
        v-if="loading && !usb"
        class="state-box"
      >
        正在检测 ADB 和已连接的手机…
      </div>

      <div
        v-else-if="usb && !usb.adbAvailable"
        class="adb-guide"
      >
        <div class="guide-head">
          <TriangleAlert
            :size="18"
            class="warn-icon"
          />
          <div>
            <h3>未检测到 ADB（Android 调试桥）</h3>
            <p>通过 USB 连接手机需要 ADB，请先安装 Android Platform Tools。</p>
          </div>
        </div>

        <div class="cmd-card">
          <div class="cmd-label">在 PowerShell 中运行安装命令：</div>
          <div class="cmd-row">
            <code>{{ adbCommand }}</code>
            <button
              class="mini-btn"
              @click="copy(adbCommand, '已复制安装命令')"
            >
              <Copy :size="13" />
              复制
            </button>
          </div>
          <p class="cmd-tip">
            装好后点「重新检测」。如果是手动下载解压的，点「选择 {{ adbName }}」指定位置。
          </p>
        </div>

        <div class="guide-actions">
          <button
            class="secondary-btn"
            :disabled="busy"
            @click="pickAdb"
          >
            <FolderOpen :size="15" />
            选择 {{ adbName }}
          </button>
          <button
            class="primary-btn"
            :disabled="busy"
            @click="refresh"
          >
            <RefreshCw :size="14" />
            重新检测
          </button>
        </div>
      </div>

      <template v-else-if="usb">
        <div
          v-if="usb.active"
          class="active-card"
        >
          <div class="active-info">
            <span class="live-dot" />
            <div>
              <strong>{{ usb.active.model }}</strong>
              <p>
                USB 代理已开启 · WAVELOCK :{{ usb.active.proxyPort }}
                <template v-if="usb.active.upstreamProxy">
                  · 其余使用电脑代理 {{ usb.active.upstreamProxy }}
                </template>
                <template v-if="usb.active.forwardedPorts.length">
                  · 可访问电脑端口 {{ usb.active.forwardedPorts.join(', ') }}
                </template>
              </p>
            </div>
          </div>
          <button
            class="danger-btn"
            :disabled="busy"
            @click="disconnect"
          >
            断开并停止自动接入
          </button>
        </div>

        <div class="field-group">
          <div class="field-head">
            <label for="usb-device">手机</label>
            <div class="head-tools">
              <button
                class="text-btn"
                :data-tip="'改用其他位置的 ' + adbName"
                :disabled="busy"
                @click="pickAdb"
              >
                <FolderOpen :size="13" />
                ADB 路径
              </button>
              <button
                class="text-btn"
                :disabled="busy"
                @click="refresh"
              >
                <RefreshCw :size="13" />
                刷新设备
              </button>
            </div>
          </div>

          <div
            v-if="!usb.devices.length"
            class="empty-device"
          >
            <Smartphone :size="18" />
            <div>
              <strong>没有发现 Android 手机</strong>
              <p>请用数据线连接手机，并在手机「开发者选项」中打开「USB 调试」，然后点刷新。</p>
            </div>
          </div>

          <select
            v-else
            id="usb-device"
            v-model="serial"
            class="input form--select"
            :disabled="busy || Boolean(usb.active)"
          >
            <option
              v-for="item in usb.devices"
              :key="item.serial"
              class="option"
              :value="item.serial"
            >
              {{ item.model }} ({{ item.serial }}) · {{ stateLabel(item.state) }}
            </option>
          </select>

          <p
            v-if="selectedDevice?.state === 'unauthorized'"
            class="warn-tip"
            role="alert"
          >
            请在手机屏幕上点击「允许 USB 调试」，授权后点击「刷新设备」。
          </p>
          <p
            v-else-if="selectedDevice?.state === 'offline'"
            class="warn-tip"
            role="alert"
          >
            手机处于离线状态，请重新插拔数据线，或关闭再打开手机的 USB 调试。
          </p>
        </div>

        <div class="sync-box">
          <label
            v-if="usb.pcProxy"
            class="check-row"
          >
            <input
              v-model="syncPcProxy"
              class="form--checkbox"
              type="checkbox"
              :disabled="busy || Boolean(usb.active)"
            />
            <div>
              <strong>手机也使用电脑代理（{{ usb.pcProxy }}）</strong>
              <p>命中规则的请求按规则处理，其余请求和电脑一样通过 {{ usb.pcProxy }} 访问。</p>
            </div>
          </label>
          <p
            v-else
            class="no-pc-proxy"
          >
            电脑没有使用其他代理（如 Clash、v2rayN），没有命中规则的请求会直接访问。
          </p>

          <label
            v-if="!state?.proxy.system"
            class="check-row"
          >
            <input
              v-model="syncSystemProxy"
              class="form--checkbox"
              type="checkbox"
              :disabled="busy || Boolean(usb.active)"
            />
            <div>
              <strong>同时开启电脑系统代理</strong>
              <p>电脑上的浏览器也应用当前环境的规则。不勾选时只影响手机。</p>
            </div>
          </label>
          <p
            v-else
            class="synced-note"
          >
            <ShieldCheck :size="14" />
            电脑的「系统代理」已开启，手机会使用同一套规则。
          </p>
        </div>

        <div class="field-group">
          <label for="usb-ports">
            让手机访问电脑的 localhost（可选）
            <span class="sub">填写端口后，手机可以直接打开 http://localhost:端口</span>
          </label>
          <input
            id="usb-ports"
            v-model="portsText"
            class="input mono"
            placeholder="例如 5173 或 5173, 8080"
            :disabled="busy || Boolean(usb.active)"
            spellcheck="false"
          />
        </div>

        <p
          v-if="notice"
          class="status-msg"
          :class="{ 'is-error': isError }"
          role="status"
        >
          {{ notice }}
        </p>

        <div class="footer-actions">
          <button
            class="secondary-btn"
            :disabled="busy || !isReady"
            data-tip="把根证书放到手机，按步骤安装后可以检查是否生效"
            @click="isCertOpen = true"
          >
            <FileKey2 :size="15" />
            推送证书到手机
          </button>
          <button
            v-if="!usb.active"
            class="primary-btn"
            :disabled="busy || !isReady"
            @click="connect"
          >
            <Usb :size="15" />
            {{ busy ? '正在连接…' : '开启 USB 代理' }}
          </button>
          <button
            v-else
            class="primary-btn"
            @click="emit('close')"
          >
            完成
          </button>
        </div>
      </template>
      <PhoneCertDialog
        v-if="isCertOpen"
        :serial="serial"
        @close="isCertOpen = false"
      />
    </section>
  </Dialog>
</template>
<script lang="ts" setup>
/** Android USB 真机调试向导：检测 ADB 与电脑上游代理、同步两边代理配置、一键推送证书。 */
import { computed, onMounted, ref } from 'vue'
import {
  Copy,
  FileKey2,
  FolderOpen,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  TriangleAlert,
  Usb
} from 'lucide-vue-next'
import type { UsbDeviceInfo, UsbStatusInfo } from '@/module/debug'
import Dialog from '@/renderer/component/Dialog.vue'
import PhoneCertDialog from './PhoneCertDialog.vue'
import { workbench } from '@/renderer/store/workbench'
import { copy } from '@/renderer/tool/copy'
import { adbCommand, adbName } from '@/renderer/tool/platform'

const emit = defineEmits<{ close: [] }>()
const { state } = workbench
const usb = ref<UsbStatusInfo | null>(null)
const loading = ref(true)
const busy = ref(false)
const serial = ref('')
const syncPcProxy = ref(true)
const syncSystemProxy = ref(false)
const portsText = ref('')
const notice = ref('')
const isError = ref(false)
const isCertOpen = ref(false)

const selectedDevice = computed(() => usb.value?.devices.find((item) => item.serial === serial.value))
const isReady = computed(() => selectedDevice.value?.state === 'device')

const stateLabel = (state: UsbDeviceInfo['state']) => {
  if (state === 'device') return '已就绪'
  if (state === 'unauthorized') return '待手机授权'
  if (state === 'offline') return '离线'
  return '未知状态'
}

const applyUsb = (next?: UsbStatusInfo) => {
  if (!next) return
  usb.value = next
  if (next.active) {
    serial.value = next.active.serial
    syncPcProxy.value = Boolean(next.active.upstreamProxy)
    portsText.value = next.active.forwardedPorts.join(', ')
    return
  }
  if (!next.devices.some((d) => d.serial === serial.value)) {
    serial.value = (next.devices.find((d) => d.state === 'device') ?? next.devices[0])?.serial ?? ''
  }
}

const invoke = async (command: Parameters<typeof window.wavelock.debug>[0]) => {
  busy.value = true
  isError.value = false
  try {
    const result = await window.wavelock.debug(command)
    if (!result.success) {
      isError.value = true
      notice.value = result.message
      return undefined
    }
    applyUsb(result.data.usb)
    if (result.data.usbMessage) notice.value = result.data.usbMessage
    return result.data
  } finally {
    busy.value = false
    loading.value = false
  }
}

const refresh = async () => {
  notice.value = ''
  await invoke({ kind: 'usbStatus' })
}

const pickAdb = async () => {
  notice.value = ''
  await invoke({ kind: 'usbAdb' })
}

const parseExtraPorts = () => {
  const raw = portsText.value.trim()
  if (!raw) return []
  const items = raw.split(/[\s,，]+/).filter(Boolean)
  const ports: number[] = []
  for (const token of items) {
    const num = Number(token)
    if (!Number.isInteger(num) || num < 1024 || num > 65535) {
      isError.value = true
      notice.value = '端口请填写 1024 到 65535 之间的数字，多个端口用逗号分隔。'
      return null
    }
    ports.push(num)
  }
  return ports
}

const connect = async () => {
  if (!serial.value) return
  notice.value = ''
  const extraPorts = parseExtraPorts()
  if (!extraPorts) return
  const res = await invoke({
    kind: 'usbConnect',
    serial: serial.value,
    extraPorts,
    syncPcProxy: syncPcProxy.value,
    syncSystemProxy: syncSystemProxy.value
  })
  if (res?.usb?.active) {
    const upstream = res.usb.active.upstreamProxy
    notice.value = upstream
      ? `USB 代理已开启，其余请求使用电脑代理 ${upstream}。以后插上这台手机，会按这次的选项自动接入。`
      : 'USB 代理已开启。以后插上这台手机，会按这次的选项自动接入。'
  }
}

const disconnect = async () => {
  notice.value = ''
  const res = await invoke({ kind: 'usbDisconnect' })
  if (res) notice.value = '已断开 USB 代理，手机恢复原来的网络，以后不再自动接入。'
}

onMounted(() => void refresh())
</script>
<style lang="less" scoped>
.view--usb-mobile {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: 13px;

  .state-box {
    padding: 28px 0;
    text-align: center;
    color: var(--muted);
  }

  .adb-guide {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }

  .guide-head {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px 14px;
    border-radius: 8px;
    border: 1px solid var(--warning-border);
    background: var(--warning-soft);

    .warn-icon {
      color: var(--warning);
      margin-top: 2px;
    }

    h3 {
      font: 600 14px/1.4 var(--body);
      color: var(--ink);
    }

    p {
      margin-top: 3px;
      font-size: 13px;
      color: var(--text);
    }
  }

  .cmd-card {
    padding: 12px 14px;
    border: var(--hairline);
    border-radius: 8px;
    background: var(--rail);

    .cmd-label {
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 8px;
    }

    .cmd-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 10px;
      border: var(--hairline);
      border-radius: 6px;
      background: var(--paper);

      code {
        font: 12px/1.5 var(--mono);
        color: var(--ink);
      }
    }

    .cmd-tip {
      margin-top: 8px;
      font-size: 12px;
      line-height: 1.6;
      color: var(--muted);
    }
  }

  .guide-actions,
  .footer-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 4px;
  }

  .footer-actions {
    justify-content: space-between;
    padding-top: 10px;
    border-top: var(--hairline);
  }

  .active-card {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 11px 14px;
    border: 1px solid var(--recording-border);
    border-radius: 8px;
    background: var(--recording-soft);

    .active-info {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      min-width: 0;
    }

    .live-dot {
      width: 8px;
      height: 8px;
      margin-top: 6px;
      border-radius: 50%;
      background: var(--recording);
      flex-shrink: 0;
    }

    strong {
      display: block;
      font: 600 13px/1.4 var(--body);
      color: var(--ink);
    }

    p {
      margin-top: 2px;
      font-size: 12px;
      color: var(--text);
    }
  }

  .sync-box {
    display: flex;
    flex-direction: column;
    gap: 10px;
    padding: 11px 13px;
    border: var(--hairline);
    border-radius: 8px;
    background: var(--rail);

    .check-row {
      display: flex;
      align-items: flex-start;
      gap: 9px;
      cursor: pointer;

      input {
        margin-top: 3px;
      }

      strong {
        display: block;
        font: 600 13px/1.4 var(--body);
        color: var(--ink);
      }

      p {
        margin-top: 2px;
        font-size: 12px;
        line-height: 1.55;
        color: var(--muted);
      }
    }

    .no-pc-proxy,
    .synced-note {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--muted);
    }

    .synced-note svg {
      color: var(--recording);
    }
  }

  .field-group {
    display: flex;
    flex-direction: column;
    gap: 7px;

    label {
      font: 500 13px/1.4 var(--body);
      color: var(--ink);
      .sub {
        margin-left: 6px;
        font-weight: 400;
        font-size: 12px;
        color: var(--muted);
      }
    }
  }

  .field-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;

    .head-tools {
      display: flex;
      align-items: center;
      gap: 4px;
    }
  }

  .empty-device {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 12px 14px;
    border: var(--hairline);
    border-radius: 8px;
    background: var(--rail);
    color: var(--muted);

    strong {
      display: block;
      font: 600 13px/1.4 var(--body);
      color: var(--ink);
    }

    p {
      margin-top: 2px;
      font-size: 12px;
    }
  }

  .input {
    .input-box();
    &.mono {
      font-family: var(--mono);
    }
  }

  .warn-tip {
    font-size: 12px;
    color: var(--warning);
  }

  .status-msg {
    padding: 9px 12px;
    border-radius: 6px;
    border: 1px solid var(--accent-border);
    background: var(--accent-soft);
    font-size: 13px;
    line-height: 1.6;
    color: var(--ink);

    &.is-error {
      border-color: var(--alert-border);
      background: var(--alert);
      color: var(--danger);
    }
  }

  .mini-btn {
    .secondary();
    min-height: 26px;
    padding: 2px 9px;
    font-size: 12px;
  }

  .text-btn {
    .action();
    min-height: 26px;
    padding: 2px 7px;
    font-size: 12px;
    color: var(--muted);
  }

  .secondary-btn {
    .secondary();
    min-height: 34px;
  }

  .primary-btn {
    .primary();
    min-height: 34px;
  }

  .danger-btn {
    .secondary();
    flex-shrink: 0;
    min-height: 30px;
    color: var(--danger);
    border-color: var(--alert-border);
    background: var(--paper);
    &:hover:enabled {
      background: var(--alert);
      border-color: var(--danger);
    }
  }
}
</style>
