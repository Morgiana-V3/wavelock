<template>
  <Dialog
    is-wide
    title="规则资源"
    hint="文本和脚本保存在当前环境。导入文件时会保存一份副本，之后不跟随原文件变化。本地目录里的文件可能被调试页面读取，请只选可以公开的目录。"
    @close="emit('close')"
  >
    <div class="resource-editor">
      <div class="row">
        <select
          v-model="selected"
          class="form--select grow"
          @change="select"
        >
          <option value="">新建资源</option>
          <option
            v-for="item in values"
            :key="item.key"
            :value="item.key"
          >
            {{ item.key }}
          </option>
        </select>
        <button @click="picker?.click()">导入文件</button>
        <input
          ref="picker"
          hidden
          type="file"
          accept=".json,.txt,.js,.rules,.css,.html,.pac,.tpl,.http,.raw"
          @change="load"
        />
      </div>
      <div class="row">
        <input
          v-model.trim="key"
          :readonly="!!selected"
          class="grow"
          placeholder="名称，如 mock-user"
          aria-label="资源名称"
        />
        <select
          class="form--select"
          v-model="mode"
        >
          <option value="file">内容</option>
          <option value="tpl">模板响应</option>
          <option value="rawfile">原始响应</option>
          <option value="trailers">响应尾部字段</option>
          <option value="rules">全局规则集</option>
          <option value="reqRules">请求规则集</option>
          <option value="resRules">响应规则集</option>
          <option value="plugin">脚本插件</option>
          <option value="pipe">数据管道</option>
          <option value="sniCallback">站点证书</option>
          <option value="pac">上游 PAC</option>
        </select>
      </div>
      <textarea
        v-model="content"
        spellcheck="false"
        :placeholder="sample"
        rows="9"
        aria-label="资源文本"
      />
      <div class="row">
        <code class="grow">{{ usage }}</code>
        <button
          :disabled="!key"
          @click="copy"
        >
          复制引用
        </button>
        <button
          :disabled="!key || !content"
          class="primary"
          @click="save"
        >
          保存
        </button>
      </div>
      <div class="row mapping">
        <span class="grow">{{ folder || '本地资源目录' }}</span>
        <button
          v-if="folder"
          @click="directory(true)"
        >
          解除
        </button>
        <button @click="directory(false)">选择目录</button>
      </div>
      <code v-if="folder">app.test/assets/ file://./</code>
      <div class="row mapping">
        <span
          class="grow"
          :data-tip="output || '选择保存方式，默认保存解码后的内容'"
        >
          {{ output ? (originalOutput ? '原文 · ' : '文本 · ') + output : '报文保存目录' }}
        </span>
        <button
          v-if="output"
          @click="directory(true, true)"
        >
          解除
        </button>
        <button @click="directory(false, true)">选择文本目录</button>
        <button
          data-tip="保存未解码的原始内容和完整报文头"
          @click="directory(false, true, true)"
        >
          选择原文目录
        </button>
      </div>
      <code v-if="output">app.test/api resWrite://./reply.json</code>
      <div class="row mapping">
        <span class="grow">Node 插件</span>
        <button
          data-tip="插件能访问你的电脑，只选择可信的 whistle.* 包目录"
          @click="changePlugin()"
        >
          加载本地插件
        </button>
      </div>
      <div
        v-for="name in plugins"
        :key="name"
        class="row mapping"
      >
        <code class="grow">whistle.{{ name }}</code>
        <button @click="changePlugin(name)">卸载</button>
      </div>
      <span v-if="failures">已跳过 {{ failures }} 次写入，请检查文件是否已存在、路径或大小是否有效。</span>
      <span v-if="error">{{ error }}</span>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 资源编辑器直接维护原文中的围栏，避免配置另存后与列表不同步。 */
import { computed, onMounted, ref } from 'vue'
import Dialog from '@/renderer/component/Dialog.vue'
const props = defineProps<{ text: string }>()
const emit = defineEmits<{ close: []; change: [string] }>()
const values = computed(() =>
  Array.from(props.text.matchAll(/^(`{3,})[ \t]*([^\s`]+)[ \t]*\r?\n([\s\S]*?)^\1[ \t]*\r?$/gm), (m) => ({
    key: m[2],
    content: m[3].replace(/\r?\n$/, ''),
    index: m.index,
    size: m[0].length
  }))
)
const key = ref(''),
  content = ref(''),
  mode = ref('file'),
  selected = ref(''),
  error = ref(''),
  folder = ref(''),
  output = ref(''),
  originalOutput = ref(false),
  plugins = ref<string[]>([]),
  failures = ref(0)
const picker = ref<HTMLInputElement>()
const samples: Record<string, string> = {
  tpl: '{callback}({"id":"{id}"})',
  rawfile: 'HTTP/1.1 201 Created\nContent-Type: application/json\n\n{"ready":true}',
  trailers: 'x-request-id: mock-1',
  resRules: '* resType://json resBody://({"ok":true})',
  rules: 'app.test 127.0.0.1:8080',
  reqRules: 'app.test 127.0.0.1:8080',
  plugin: 'if (phase === "res") rules.push("resHeaders://(x-env=dev)")',
  pipe: 'return phase === "res" ? body.replace("origin","demo") : null',
  sniCallback: 'return {cert:"site.crt", key:"site.key"}',
  pac: 'function FindProxyForURL(url, host) { return "DIRECT" }'
}
const sample = computed(() => samples[mode.value] ?? '{"message":"ok"}')
const fileMode = (name: string) => {
  if (/\.rules$/i.test(name)) return 'rules'
  if (/\.pac$/i.test(name)) return 'pac'
  if (/\.tpl$/i.test(name)) return 'tpl'
  if (/\.(http|raw)$/i.test(name)) return 'rawfile'
  return 'file'
}
const usage = computed(
  () => (mode.value === 'rules' ? '@' : mode.value + '://') + '{' + (key.value || 'name') + '}'
)
const select = () => {
  key.value = selected.value
  const name = '{' + key.value + '}'
  const referrer = [
    'tpl',
    'rawfile',
    'trailers',
    'xtpl',
    'xrawfile',
    'reqRules',
    'resRules',
    'pac',
    'plugin',
    'pipe',
    'sniCallback',
    'reqScript',
    'resScript'
  ].find((v) => props.text.includes(v + '://' + name))
  if (referrer) mode.value = referrer.endsWith('Script') ? 'plugin' : referrer.replace(/^x/, '')
  else mode.value = props.text.includes('@' + name) ? 'rules' : fileMode(key.value)
  content.value = values.value.find((i) => i.key === key.value)?.content ?? ''
}
const load = async () => {
  const file = picker.value?.files?.[0]
  if (!file) return
  if (file.size > 1024 * 1024) {
    error.value = '文件最大 1 MiB'
    return
  }
  selected.value = ''
  key.value = file.name.replace(/\s+/g, '-')
  content.value = await file.text()
  mode.value = file.name.endsWith('.js') ? 'plugin' : fileMode(file.name)
}
const copy = () => navigator.clipboard.writeText(usage.value)
const save = () => {
  if (mode.value === 'pac' && new TextEncoder().encode(content.value).length > 512 * 1024) {
    error.value = 'PAC 脚本最大 512 KiB'
    return
  }
  if (!/^[\w.\u4e00-\u9fff-]+$/.test(key.value)) {
    error.value = '请使用字母、数字、中文、点、短横线或下划线'
    return
  }
  const original = values.value.find((v) => v.key === key.value)
  if (original && !selected.value) {
    error.value = '已有同名资源'
    return
  }
  let fence = '```'
  while (content.value.includes(fence)) fence += '`'
  const block = [fence + key.value, content.value, fence].join('\n')
  const next = original
    ? props.text.slice(0, original.index) + block + props.text.slice(original.index + original.size)
    : [props.text, block].filter(Boolean).join('\n\n')
  emit('change', next)
  emit('close')
}
const changePlugin = async (remove?: string) => {
  const result = await window.wavelock.debug({ kind: 'plugin', remove })
  if (!result.success) {
    error.value = result.message
    return
  }
  await directory()
}
const directory = async (clear?: boolean, save = false, original = false) => {
  if (!window.wavelock.debug) return
  const result = await window.wavelock.debug(
    clear === undefined ? { kind: 'state' } : { kind: 'directory', clear, output: save, original }
  )
  if (result.success) {
    error.value = ''
    folder.value = result.data.directory ?? ''
    output.value = result.data.output ?? ''
    originalOutput.value = !!result.data.original
    plugins.value = result.data.plugins ?? []
    failures.value = result.data.writeFailures ?? 0
  } else error.value = result.message
}
onMounted(() => directory())
</script>
<style scoped lang="less">
.resource-editor {
  display: grid;
  gap: 13px;
  font-size: 13px;
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }
  .mapping {
    border-top: var(--hairline);
    padding-top: 14px;
  }
  .grow {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  input,
  select,
  textarea,
  button {
    border: var(--border);
    padding: 8px 10px;
    border-radius: 6px;
  }
  button:hover {
    background: var(--hover);
  }
  .primary,
  .primary:hover {
    color: var(--primary-ink);
    border-color: var(--primary);
    background: var(--primary);
  }
  .primary:hover {
    background: var(--primary-hover);
  }
  code,
  textarea {
    font: 13px/1.6 var(--mono);
  }
  textarea {
    width: 100%;
    resize: vertical;
  }
}
</style>
