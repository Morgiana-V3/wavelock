<template>
  <Dialog
    title="手机证书"
    hint="手机要信任 WAVELOCK 的根证书，才能正常打开正在调试的 HTTPS 网页。"
    @close="emit('close')"
  >
    <section class="view--phone-cert">
      <ol class="step-list">
        <li>点「推送证书」，证书文件 wavelock-ca.crt 会放到手机的下载目录，手机同时打开设置。</li>
        <li>在手机设置顶部搜索「CA 证书」，搜不到就搜「凭据」或「加密」。</li>
        <li>进入「安装证书」，类型选「CA 证书」，不要选 VPN 或 WLAN 证书。</li>
        <li>看到安全提醒后选「仍然安装」，输入锁屏密码，再选下载目录里的 wavelock-ca.crt。</li>
        <li>在手机「设置 → 应用」里强行停止浏览器，再点「检查证书」。只从后台划掉可能没有真正关闭。</li>
      </ol>

      <p
        v-if="notice"
        class="notice"
        :class="{ 'is-error': isError }"
        role="status"
      >
        {{ notice }}
      </p>

      <div
        v-if="check"
        class="check-box"
      >
        <p
          v-for="item in check.results"
          :key="item.app"
          class="result"
          :class="'is-' + item.status"
          role="status"
        >
          <strong>{{ item.app }}</strong>
          {{ labels[item.status] }}
        </p>
        <p
          v-if="!check.results.length"
          role="status"
        >
          已在手机上打开检测页，正在等结果…
        </p>
        <p class="tip">检查微信或其他 App：把下面的地址发到 App 里，在手机上点开。弹窗关闭后地址失效。</p>
        <div class="address">
          <code>{{ check.url }}</code>
          <button @click="copy(check.url)">复制</button>
        </div>
      </div>

      <div class="actions">
        <button
          class="check-btn"
          :disabled="busy"
          @click="runCheck"
        >
          检查证书
        </button>
        <button
          class="push-btn"
          :disabled="busy"
          @click="push"
        >
          推送证书
        </button>
      </div>
    </section>
  </Dialog>
</template>
<script lang="ts" setup>
/** 推送证书到手机并检查是否生效。检查以手机实际能否访问为准，不同 App 的结果分开显示。 */
import { onBeforeUnmount, ref } from 'vue'
import type { UsbCertCheckInfo } from '@/module/debug'
import Dialog from '@/renderer/component/Dialog.vue'
import { copy } from '@/renderer/tool/copy'

const props = defineProps<{ serial: string; browser?: string }>()
const emit = defineEmits<{ close: [] }>()

const labels = {
  trusted: '证书已生效',
  untrusted: '证书未生效，请确认已安装，并在手机设置里强行停止这个 App 再试。有些 App 不接受自行安装的证书',
  unknown: '没有查到结果，请检查数据线后重试'
}
const busy = ref(false)
const notice = ref('')
const isError = ref(false)
const check = ref<UsbCertCheckInfo>()
let timer: ReturnType<typeof setInterval> | undefined

const invoke = async (command: Parameters<typeof window.wavelock.debug>[0]) => {
  busy.value = true
  notice.value = ''
  isError.value = false
  try {
    const result = await window.wavelock.debug(command)
    if (result.success) return result.data
    isError.value = true
    notice.value = result.message
  } finally {
    busy.value = false
  }
}

const push = async () => {
  const data = await invoke({ kind: 'usbCert', serial: props.serial })
  if (data?.usbMessage) notice.value = data.usbMessage
}

const poll = async () => {
  const result = await window.wavelock.debug({ kind: 'usbCertState' })
  if (!result.success) return
  if (!result.data.usbCertCheck) clearInterval(timer)
  check.value = result.data.usbCertCheck
}

const runCheck = async () => {
  clearInterval(timer)
  check.value = undefined
  const data = await invoke({
    kind: 'usbCertCheck',
    serial: props.serial,
    browser: props.browser || undefined
  })
  if (!data?.usbCertCheck) return
  check.value = data.usbCertCheck
  timer = setInterval(() => void poll(), 1000)
}

onBeforeUnmount(() => {
  clearInterval(timer)
  void window.wavelock.debug({ kind: 'usbCertStop' })
})
</script>
<style lang="less" scoped>
.view--phone-cert {
  display: flex;
  flex-direction: column;
  gap: 14px;
  font-size: 13px;
  line-height: 1.7;

  .step-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin: 0;
    padding-left: 20px;
  }

  .notice,
  .check-box {
    margin: 0;
    padding: 9px 12px;
    border: 1px solid var(--accent-border);
    border-radius: 6px;
    background: var(--accent-soft);
  }

  .notice.is-error {
    border-color: var(--alert-border);
    background: var(--alert);
    color: var(--danger);
  }

  .check-box p {
    margin: 0;
  }

  .result.is-untrusted,
  .result.is-unknown {
    color: var(--danger);
  }

  .check-box .tip {
    margin-top: 6px;
    color: var(--muted);
  }

  .address {
    display: flex;
    align-items: center;
    gap: 10px;

    code {
      flex: 1;
      overflow-wrap: anywhere;
      user-select: text;
    }

    button {
      .secondary();
    }
  }

  .actions {
    .confirm-actions();
  }

  .check-btn {
    .secondary();
  }

  .push-btn {
    .primary();
  }
}
</style>
