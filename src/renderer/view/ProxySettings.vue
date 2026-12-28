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
              text="只有这台电脑能连接。用侧栏的环境开关启动或停止，打开「系统代理」后才会接入跟随系统代理的浏览器和应用。"
            />
          </h2>
          <form
            class="port-form"
            novalidate
            @submit.prevent="finish"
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
              text="随机换一个端口"
            >
              <button
                class="auto-btn"
                type="button"
                aria-label="随机换一个端口"
                :disabled="isBusy"
                @click="shuffle"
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
        <p
          v-else-if="state.proxy.isRunning"
          class="lock-tip"
        >
          代理运行中。先关闭侧栏的环境开关，再修改端口。
        </p>
      </div>
      <div class="group">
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
              text="把地址填到浏览器的自动代理配置里，只接入规则里的域名和「HTTPS 范围」里的站点。增删域名后需要重新应用。"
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
              text="在应用的 HTTP 代理设置里填写主机和端口。用完先恢复应用的设置，再停止代理。"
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
      <div class="group">
        <div class="row">
          <h2 class="name">
            读取网页日志
            <Tooltip
              label="读取网页日志说明"
              text="在命中规则的网页里插入一小段脚本来读取日志，供 Agent 查看。关闭后只读取规则里写了 log:// 的网页。"
            />
          </h2>
          <button
            class="watch-btn"
            role="switch"
            aria-label="读取网页日志"
            :aria-checked="watching.isOn.value"
            :disabled="isBusy"
            @click="watching.flip"
          >
            <span
              class="track"
              :class="{ 'is-on': watching.isOn.value, 'is-moving': watching.isMoving.value }"
            />
          </button>
        </div>
      </div>
      <div class="buttons">
        <button
          v-if="isValid && !isReady"
          class="primary-btn"
          :disabled="isBusy"
          @click="startProxy(true)"
        >
          自动选端口并启动
        </button>
        <button
          v-else
          class="primary-btn"
          :disabled="isBusy || !isValid"
          @click="finish"
        >
          {{ !isChanged ? '完成' : portError ? '保存并启动' : '保存端口' }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 修改代理端口，查看浏览器和应用的接入地址。启停在侧栏，只有端口被占用、启动失败时才在这里继续启动。 */
import { computed, ref } from 'vue'
import { Copy, FolderOpen, Shuffle } from 'lucide-vue-next'
import { portSchema } from '@/module/rule'
import Dialog from '@/renderer/component/Dialog.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { useSwitch } from '@/renderer/hook/use-switch'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { copy } from '@/renderer/tool/copy'

const emit = defineEmits<{ close: [] }>()
const { state, portError, isBusy, run } = workbench
const { startProxy } = useHttps()
const port = ref(String(state.value?.proxy.port ?? ''))
const isValid = computed(() => /^\d+$/.test(port.value) && portSchema.safeParse(Number(port.value)).success)
const isReady = computed(
  () => isValid.value && (!portError.value || Number(port.value) !== state.value?.proxy.port)
)
const isChanged = computed(() => port.value !== String(state.value?.proxy.port ?? ''))
const address = computed(() => (isValid.value ? '127.0.0.1:' + Number(port.value) : '—'))
const pac = computed(() => (isValid.value ? 'http://' + address.value + '/proxy.pac' : '—'))
const extensionHint =
  '只想让一个浏览器使用代理时，打开 chrome://extensions 或 edge://extensions，开启开发者模式，选择「加载已解压的扩展」。加载后，在 WAVELOCK 扩展中点击「按规则接入」。'
const connection = computed(() => {
  const mode = state.value?.proxy.extension
  if (mode === 'https') return '当前仅接入 HTTPS 范围内的站点。要接入全部规则，请在扩展中取消此限制。'
  return '扩展已连接，规则更改后自动同步。'
})
const watching = useSwitch(
  () => Boolean(state.value?.proxy.isWatchingPages),
  () => {
    const { proxy } = state.value ?? {}
    if (!proxy) return
    const { port: current, isRecordingAll, isWatchingPages } = proxy
    return run({ kind: 'configure', port: current, isRecordingAll, isWatchingPages: !isWatchingPages })
  }
)
const save = async (value: number) => {
  const config = state.value?.proxy
  if (!config) return false
  if (config.port === value) return true
  return run({ kind: 'configure', port: value, isRecordingAll: config.isRecordingAll })
}
const finish = async () => {
  if (isBusy.value || !isValid.value) return
  const shouldStart = isChanged.value && Boolean(portError.value)
  if (!(await save(Number(port.value)))) return
  if (shouldStart) await startProxy()
  else emit('close')
}
/** 避开系统常用端口。万一仍被占用，启动时会给出提示。 */
const shuffle = () => {
  port.value = String(20000 + Math.floor(Math.random() * 20000))
}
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

  .watch-btn {
    padding: 6px 0;
  }

  .track {
    .switch-track();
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
  .error-tip,
  .lock-tip {
    margin-bottom: 8px;
    font-size: 12px;
    text-align: right;
  }

  .error-tip {
    color: var(--danger);
  }

  .lock-tip {
    color: var(--muted);
  }
}
</style>
