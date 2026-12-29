<template>
  <Dialog
    title="读取网页日志"
    hint="WAVELOCK 会在选中的网页里插入一小段脚本来读取日志，不改动网页的其他内容。"
    @close="emit('close')"
  >
    <form
      class="view--phone-log-dialog"
      @submit.prevent="submit"
    >
      <p class="intro">
        {{ app }} 不允许使用开发者工具。可以在当前环境「{{ profile }}」里为网页加上
        <code>log://</code>
        规则，通过代理读取日志和报错。
      </p>

      <div
        v-for="group in groups"
        :key="group.title"
        class="group"
      >
        <h3 class="name">{{ group.title }}</h3>
        <label
          v-for="site in group.sites"
          :key="site"
          class="row"
        >
          <input
            v-model="selected"
            class="form--checkbox"
            type="checkbox"
            :value="site"
          />
          <span class="site">{{ site }}</span>
        </label>
      </div>

      <div class="group">
        <label
          class="name"
          for="phone-log-site"
        >
          {{ groups.length ? '其他网页' : '网页地址' }}
        </label>
        <input
          id="phone-log-site"
          v-model="address"
          class="address"
          placeholder="例如 app.example.com，也可以粘贴完整网址"
          spellcheck="false"
        />
      </div>

      <div
        v-if="added.length"
        class="group"
      >
        <h3 class="name">将添加到规则</h3>
        <pre class="preview">{{ added.map((site) => site + ' log://phone').join('\n') }}</pre>
      </div>

      <p
        v-if="message"
        class="error"
        role="alert"
      >
        {{ message }}
      </p>

      <div class="actions">
        <button
          type="button"
          class="cancel-btn"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          class="confirm-btn"
          :disabled="isBusy || !added.length || Boolean(message)"
        >
          添加到规则
        </button>
      </div>
    </form>
  </Dialog>
</template>
<script lang="ts" setup>
/** 选择要读取日志的网页，确认后写入当前环境的规则。 */
import { computed, ref } from 'vue'
import { getLogSite, getLogSites } from '@/module/rule'
import Dialog from '@/renderer/component/Dialog.vue'
import { toast } from '@/renderer/component/Toast'
import { workbench } from '@/renderer/store/workbench'
import { isUsbRequest } from '@/tool/traffic'

defineProps<{ app: string }>()
const emit = defineEmits<{ close: []; done: [] }>()

const maxRecent = 5
const { state, rules, requests, isBusy, run } = workbench
const known = getLogSites(rules.value)
const pending = known.flatMap((item) => (item.isLogged ? [] : item.site))
/** 手机最近打开过、规则里还没有的网页。加密的请求看不出类型，也一起列出。 */
const recent = [
  ...new Set(
    requests.value
      .filter((row) => isUsbRequest(row) && (row.method === 'CONNECT' || row.resource === 'document'))
      .toReversed()
      .flatMap((row) => getLogSite(URL.parse(row.url)?.host.replace(/:(?:80|443)$/, '') ?? '') ?? [])
  )
]
  .filter((site) => !known.some((item) => item.site === site))
  .slice(0, maxRecent)

const groups = [
  { title: '当前启用的规则', sites: pending },
  { title: '手机最近访问', sites: recent }
].filter((group) => group.sites.length)

const profile = computed(
  () => state.value?.profiles.find((item) => item.id === state.value?.activeId)?.name ?? ''
)
const selected = ref([...pending])
const address = ref('')
/** 只取域名和端口，不带入网址里的路径和参数。 */
const typed = computed(() => {
  const text = address.value.trim()
  return getLogSite(text.replace(/^((?:https?:\/\/)?[^/?#]+).*$/i, '$1'))
})
const message = computed(() => {
  if (!address.value.trim()) return ''
  if (!typed.value) return '请填写具体的域名，不支持 IP 地址和通配符。'
  if (known.some((item) => item.isLogged && item.site === typed.value)) return '这个网页已经添加过了。'
  return ''
})
const added = computed(() => [...new Set([...selected.value, ...(typed.value ? [typed.value] : [])])])

const submit = async () => {
  if (!added.value.length || message.value) return
  if (!(await run({ kind: 'addLogRules', sites: added.value }))) return
  toast('已添加到规则，请在手机上重新打开网页')
  emit('done')
}
</script>
<style lang="less" scoped>
.view--phone-log-dialog {
  display: flex;
  flex-direction: column;
  gap: 16px;
  font: 13px/1.7 var(--body);

  .intro {
    margin: 0;
    color: var(--muted);
  }

  .group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .name {
    margin: 0;
    font: 500 13px/1.7 var(--body);
    color: var(--ink);
  }

  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
  }

  .site {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .address {
    .input-box();
  }

  .preview {
    margin: 0;
    padding: 9px 12px;
    max-height: 120px;
    overflow: auto;
    border-radius: 6px;
    background: var(--soft);
    font: 12px/1.7 var(--mono);
  }

  .error {
    margin: 0;
    color: var(--danger);
  }

  .actions {
    .confirm-actions();
  }

  .cancel-btn {
    .secondary();
  }

  .confirm-btn {
    .primary();
  }
}
</style>
