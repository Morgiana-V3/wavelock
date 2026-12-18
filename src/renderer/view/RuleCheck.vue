<template>
  <Dialog
    class="view--rule-check"
    title="检查网址"
    hint="按网址和方法预览，不发请求。请求头等条件以真实请求为准。"
    is-wide
    @close="emit('close')"
  >
    <div>
      <div class="row">
        <select
          v-model="method"
          class="method form--select"
          aria-label="检查请求方法"
        >
          <option
            class="option"
            v-for="item in methods"
            :key="item"
            :value="item"
          >
            {{ item }}
          </option>
        </select>
        <input
          ref="field"
          v-model="value"
          class="input"
          aria-label="待检查网址"
          placeholder="https://api.example.com/api/users?id=1"
          spellcheck="false"
          autocomplete="off"
        />
      </div>
      <p
        v-if="value && !url"
        class="error"
        role="alert"
      >
        请填写有效的 HTTP、HTTPS、WS 或 WSS 网址。
      </p>
      <template v-if="url">
        <p
          v-if="isTunnel"
          class="note"
        >
          该站点尚未解密。以下为开启 HTTPS 后的匹配预览。
        </p>
        <p
          v-if="failure"
          class="error"
          role="alert"
        >
          {{ failure }}
        </p>
        <p
          v-else-if="!checking && !checks.length"
          class="note"
        >
          未命中规则
        </p>
        <div
          v-for="item in checks"
          :key="item.raw"
          class="report"
        >
          <div class="head">
            <h3 class="name">{{ item.pattern }}</h3>
            <button
              v-if="item.rule"
              class="edit-btn"
              @click="emit('edit', item.rule)"
            >
              第 {{ item.rule.row?.start }} 行
              <Pencil :size="13" />
            </button>
          </div>
          <p
            v-for="(value, index) in item.actions"
            :key="index"
            class="result"
          >
            <CornerDownRight :size="15" />
            {{ value }}
          </p>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="actions">
        <button
          v-if="url?.protocol === 'https:' && !isDemo && !workbench.isInspecting(url.origin)"
          class="open-btn"
          @click="configure"
        >
          配置 HTTPS 调试
        </button>
        <button
          class="cancel-btn"
          @click="emit('close')"
        >
          完成
        </button>
      </div>
    </template>
  </Dialog>
</template>
<script lang="ts" setup>
/** 按解析出的来源行分组，同时展示不同协议和可合并的操作。 */
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { CornerDownRight, Pencil } from 'lucide-vue-next'
import { ruleSchema, type NativeHit, type Rule } from '@/module/rule'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import type { Traffic } from '@/type/traffic'
import { sampleRequest } from '@/renderer/tool/rule'
import Dialog from '@/renderer/component/Dialog.vue'

const { initial, request } = defineProps<{ initial?: Rule; request?: Traffic }>()
const emit = defineEmits<{ close: []; edit: [rule: Rule] }>()
const sample = initial && sampleRequest(initial)
const field = ref<HTMLInputElement>()
const methods = ruleSchema.shape.method.options.filter((method) => method !== '*')
const method = ref(methods.find((item) => item === request?.method) ?? sample?.method ?? 'GET')
const value = ref(request?.url ?? sample?.url.href ?? '')
const hits = shallowRef<NativeHit[]>([])
const failure = ref('')
const checking = ref(false)
const isDemo = computed(() => sample?.isDemo && url.value?.origin === sample.url.origin)
const url = computed(() => {
  const input = value.value.trim()
  if (!input) return
  const address = URL.parse(input.includes('://') ? input : 'https://' + input)
  if (!address || !/^(?:https?|wss?):$/.test(address.protocol) || address.username || address.password) return
  address.hash = ''
  return address
})
const isTunnel = computed(() =>
  Boolean(url.value?.protocol === 'https:' && !workbench.isInspecting(url.value.origin))
)
const checks = computed(() => {
  const groups = new Map<string, { raw: string; pattern: string; actions: string[]; rule?: Rule }>()
  for (const hit of hits.value) {
    const rule = workbench.rules.value.find((entry) => entry.isEnabled && entry.row?.raw === hit.raw)
    const group = groups.get(hit.raw) ?? { raw: hit.raw, pattern: hit.pattern, actions: [] as string[], rule }
    const target = hit.url && /^(?:https?|wss?):/.test(hit.url) ? hit.url : hit.matcher
    group.actions.push(target + (hit.port ? ':' + hit.port : ''))
    groups.set(hit.raw, group)
  }
  return [...groups.values()]
})
watch(
  [url, method, () => workbench.state.value?.ruleRevision],
  ([address, verb], _, cleanup) => {
    hits.value = []
    failure.value = ''
    if (!address) return
    checking.value = true
    let cancelled = false
    const timer = setTimeout(async () => {
      try {
        const result = await window.wavelock.inspect({ url: address.href, method: verb })
        if (cancelled) return
        if (result.success) hits.value = result.data
        else failure.value = result.message
      } catch {
        if (!cancelled) failure.value = '暂时无法检查规则。'
      } finally {
        if (!cancelled) checking.value = false
      }
    }, 100)
    cleanup(() => {
      cancelled = true
      clearTimeout(timer)
    })
  },
  { immediate: true }
)

const configure = () => {
  if (!url.value) return
  openSites(url.value.origin)
  emit('close')
}
onMounted(() => field.value?.focus())

const { openSites } = useHttps()
</script>
<style lang="less" scoped>
.view--rule-check {
  .matched,
  .note,
  .error {
    font: 13px/1.65 var(--body);
    color: var(--muted);
  }
  .row,
  .head,
  .result {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .row {
    margin-bottom: 14px;
  }
  .input,
  .method {
    .input-box();
  }
  .input {
    flex: 1;
    font-family: var(--mono);
  }
  .method {
    width: 115px;
    height: 38px;
  }
  .error {
    color: var(--danger);
  }
  .report {
    padding: 14px 16px;
    margin-top: 10px;
    border: var(--hairline);
    border-radius: 12px;
    overflow-wrap: anywhere;
  }
  .head {
    justify-content: space-between;
  }
  .name {
    font: 600 14px/22px var(--body);
  }
  .edit-btn {
    .action();
    min-height: 26px;
    padding: 3px 6px;
  }
  .result {
    margin-top: 7px;
    font: 13px/1.6 var(--mono);
  }
  .matched,
  .note {
    margin-top: 5px;
  }
  .actions {
    .confirm-actions();
    padding-top: 0;
  }
  .open-btn {
    .secondary();
  }
  .cancel-btn {
    .primary();
  }
}
</style>
