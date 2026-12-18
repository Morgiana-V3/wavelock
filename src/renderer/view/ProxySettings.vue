<template>
  <Dialog
    title="代理设置"
    is-wide
    @close="emit('close')"
  >
    <div
      v-if="state"
      class="view--proxy-settings"
    >
      <div class="group">
        <div class="row">
          <h2 class="name">
            本机代理
            <Tooltip
              label="本机代理说明"
              text="仅监听本机。打开「系统代理」才会设置 Windows 分流。停止代理后可修改端口。"
            />
          </h2>
          <form
            class="port-form"
            novalidate
            @submit.prevent="finish(false)"
          >
            <label
              class="port-field"
              :class="{ 'is-invalid': !isReady }"
            >
              127.0.0.1
              <span class="separator">:</span>
              <input
                v-model="port"
                class="port-input"
                aria-label="代理端口"
                :aria-invalid="!isReady"
                inputmode="numeric"
                maxlength="5"
                :disabled="state.proxy.isRunning"
              />
            </label>
            <Tooltip
              v-if="!state.proxy.isRunning"
              text="自动选端口并启动"
            >
              <button
                class="auto-btn"
                type="button"
                aria-label="自动选端口并启动"
                :disabled="isBusy"
                @click="autoStart"
              >
                <Shuffle :size="15" />
              </button>
            </Tooltip>
          </form>
        </div>
        <p
          v-if="!isReady"
          class="error-tip"
          role="alert"
        >
          {{ isValid ? portError : '端口范围为 1024 到 65535。' }}
        </p>
      </div>
      <div class="group">
        <div class="row">
          <h2 class="name">
            系统代理
            <Tooltip
              label="系统代理说明"
              :text="systemTip"
            />
          </h2>
          <button
            class="secondary-btn"
            :disabled="isBusy || !isReady"
            @click="switchSystem"
          >
            {{ isSystem ? '关闭系统代理' : '开启系统代理' }}
          </button>
        </div>
        <div class="row">
          <h2 class="name">
            浏览器扩展（可选）
            <Tooltip
              label="浏览器接入说明"
              :text="extensionHint"
            />
          </h2>
          <button
            class="secondary-btn"
            @click="run({ kind: 'openExtension' })"
          >
            <FolderOpen :size="15" />
            打开扩展目录
          </button>
        </div>
        <p
          v-if="state.proxy.extension"
          class="connect-tip"
        >
          {{ connection }}
        </p>
        <div class="row">
          <h2 class="name">
            自动配置（PAC）
            <Tooltip
              label="自动配置说明"
              text="将地址填入浏览器的自动配置网址，只接入规则域名和选中的 HTTPS 站点。增删域名后重新应用配置。"
            />
          </h2>
          <Tooltip text="复制自动配置地址">
            <button
              class="copy-btn"
              aria-label="复制自动配置地址"
              :disabled="!isReady"
              @click="copy(pac, '已复制自动配置地址')"
            >
              <code class="value">{{ pac }}</code>
              <Copy :size="14" />
            </button>
          </Tooltip>
        </div>
        <div class="row">
          <h2 class="name">
            手动设置
            <Tooltip
              label="手动设置说明"
              text="在应用的 HTTP 代理设置中填入主机和端口。结束时先恢复应用设置，再停止代理。"
            />
          </h2>
          <Tooltip text="复制代理地址">
            <button
              class="copy-btn"
              aria-label="复制手动代理地址"
              :disabled="!isReady"
              @click="copy(address, '已复制代理地址')"
            >
              <code class="value">{{ address }}</code>
              <Copy :size="14" />
            </button>
          </Tooltip>
        </div>
      </div>
      <div class="buttons">
        <template v-if="!state.proxy.isRunning">
          <button
            class="secondary-btn"
            :disabled="isBusy || !isValid"
            @click="finish(false)"
          >
            保存端口
          </button>
          <button
            class="primary-btn"
            :disabled="isBusy || !isValid"
            @click="finish(true)"
          >
            <Play
              :size="13"
              fill="currentColor"
            />
            启动代理
          </button>
        </template>
        <button
          v-else
          class="primary-btn"
          @click="emit('close')"
        >
          完成
        </button>
      </div>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 提供代理端口设置和浏览器、应用的接入方式。 */
import { computed, ref } from 'vue'
import { Copy, FolderOpen, Play, Shuffle } from 'lucide-vue-next'
import { portSchema } from '@/module/rule'
import Dialog from '@/renderer/component/Dialog.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { useSystemProxy } from '@/renderer/hook/use-system-proxy'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { copy } from '@/renderer/tool/copy'

const emit = defineEmits<{ close: [] }>()
const { state, portError, isBusy, run } = workbench
const { isSystem, systemTip, toggleSystem } = useSystemProxy()
const { startProxy } = useHttps()
const port = ref(String(state.value?.proxy.port ?? ''))
const isValid = computed(() => /^\d+$/.test(port.value) && portSchema.safeParse(Number(port.value)).success)
const isReady = computed(
  () => isValid.value && (!portError.value || Number(port.value) !== state.value?.proxy.port)
)
const address = computed(() => (isValid.value ? '127.0.0.1:' + Number(port.value) : '—'))
const pac = computed(() => (isValid.value ? 'http://' + address.value + '/proxy.pac' : '—'))
const extensionHint =
  '仅希望一个浏览器配置使用代理时，打开 chrome://extensions 或 edge://extensions，开启开发者模式，选择「加载已解压的扩展」。加载后，在 WAVELOCK 扩展中点击「按规则接入」。'
const connection = computed(() => {
  const mode = state.value?.proxy.extension
  if (mode === 'https') return '当前仅接入 HTTPS 范围内的站点。要接入全部规则，请在扩展中取消此限制。'
  return '扩展已连接，规则更改后自动同步。'
})
const save = async (value: number) => {
  const config = state.value?.proxy
  if (!config) return false
  if (config.port === value) return true
  return run({ kind: 'configure', port: value, isRecordingAll: config.isRecordingAll })
}
const switchSystem = async () => {
  if (!isReady.value || !(await save(Number(port.value)))) return
  if (await toggleSystem()) emit('close')
}
const finish = async (shouldStart: boolean) => {
  if (isBusy.value || !isValid.value || !(await save(Number(port.value)))) return
  if (shouldStart) await startProxy()
  else emit('close')
}
const autoStart = () => startProxy(true)
</script>
<style lang="less" scoped>
.view--proxy-settings {
  .buttons {
    .confirm-actions();
    padding-top: 14px;
    border-top: var(--hairline);
  }
  .group {
    padding: 3px 0;

    & + .group {
      border-top: var(--hairline);
    }
  }

  .row,
  .name,
  .port-form,
  .port-field {
    display: flex;
    align-items: center;
  }

  .row {
    flex-wrap: wrap;
    justify-content: space-between;
    gap: 10px;
    min-height: 54px;
    padding: 8px 0;
  }

  .name {
    gap: 4px;
    font: 500 14px/22px var(--body);
  }

  .port-form {
    gap: 8px;
  }

  .port-field {
    .input-box();
    width: auto;
    padding: 0 0 0 12px;
    font-family: var(--mono);
    color: var(--muted);

    &.is-invalid {
      border-color: var(--danger);
    }
  }

  .separator {
    padding-left: 5px;
  }

  .port-input {
    width: 65px;
    padding: 7px 9px;
    outline: none;
    color: var(--ink);
  }

  .auto-btn {
    .icon-btn();
    width: 32px;
    min-height: 34px;
  }

  .primary-btn {
    .primary();
    min-height: 36px;
  }

  .secondary-btn {
    .secondary();
    min-height: 34px;
  }

  .copy-btn {
    .action();
    gap: 12px;
    padding-inline: 10px;
    padding-right: 2px;
    color: var(--muted);

    .value {
      font: 13px/20px var(--mono);
      color: var(--text);
    }
  }

  .connect-tip {
    margin-bottom: 8px;
    font: 13px/20px var(--body);
    color: var(--muted);
  }
  .error-tip {
    font-size: 12px;
    color: var(--danger);
    text-align: right;
  }
}
</style>
