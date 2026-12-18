<template>
  <Dialog
    class="view--rule-import"
    title="批量导入"
    :hint="isReview ? undefined : hints[tab]"
    is-wide
    @close="emit('close')"
  >
    <div>
      <template v-if="!isReview">
        <div class="nav">
          <button
            v-for="item in options"
            :key="item.key"
            class="nav-btn"
            :aria-pressed="tab === item.key"
            @click="tab = item.key"
          >
            {{ item.title }}
          </button>
        </div>
        <template v-if="tab === 'table'">
          <div class="table">
            <div class="row heading">
              <span></span>
              <span>原地址</span>
              <span>目标服务器或网址</span>
              <span></span>
            </div>
            <div
              v-for="(row, index) in rows"
              :key="index"
              class="row"
            >
              <span class="line">{{ index + 1 }}</span>
              <input
                v-model="row.source"
                class="cell"
                :aria-label="'原地址 ' + (index + 1)"
                :placeholder="index === 0 ? 'api.example.com' : ''"
                spellcheck="false"
                @paste="paste($event, index)"
              />
              <input
                v-model="row.target"
                class="cell"
                :aria-label="'目标 ' + (index + 1)"
                :placeholder="index === 0 ? '127.0.0.1:8080' : ''"
                spellcheck="false"
              />
              <button
                class="remove-btn"
                :aria-label="'移除第 ' + (index + 1) + ' 行'"
                @click="remove(index)"
              >
                <X :size="14" />
              </button>
            </div>
          </div>
          <div class="tools">
            <button
              class="tool-btn"
              :disabled="rows.length >= limit.rules"
              @click="rows.push(blank())"
            >
              <Plus :size="14" />
              添加一行
            </button>
            <button
              v-if="
                rows.some((row) => row.target.trim()) &&
                rows.some((row) => row.source.trim() && !row.target.trim())
              "
              class="tool-btn"
              @click="repeatTarget"
            >
              用第一个目标补齐空行
            </button>
            <button
              v-if="!rows.some((row) => row.source || row.target)"
              class="tool-btn"
              @click="fill"
            >
              填入示例
            </button>
          </div>
        </template>
        <template v-else-if="tab === 'text'">
          <textarea
            v-model="source"
            class="text"
            rows="7"
            spellcheck="false"
            aria-label="已有规则"
            :placeholder="sample"
          ></textarea>
          <div class="tools">
            <button
              v-if="!source"
              class="tool-btn"
              @click="source = sample"
            >
              填入示例
            </button>
            <button
              v-else
              class="tool-btn"
              @click="source = ''"
            >
              清空输入
            </button>
          </div>
        </template>
        <template v-else>
          <label
            class="drop-area"
            :class="{ 'is-dragging': isDragging }"
            @dragover.prevent="isDragging = true"
            @dragleave="isDragging = false"
            @drop.prevent="handleDrop"
          >
            <component
              :is="fileName ? FileJson : FileUp"
              :size="24"
            />
            <span class="file-name">{{ fileName || '选择或拖入 .txt 或 .json 文件' }}</span>
            <input
              class="file"
              type="file"
              accept=".txt,.json,text/plain,application/json"
              aria-label="选择规则文件"
              @change="handleFileChange"
            />
          </label>
          <p
            v-if="fileError"
            class="error"
            role="alert"
          >
            {{ fileError }}
          </p>
        </template>
        <div
          v-if="batch.issues.length"
          class="issues"
          role="alert"
        >
          <p
            v-for="(item, i) in batch.issues"
            :key="i"
          >
            第 {{ item.line }} {{ tab === 'file' ? '条' : '行' }} · {{ item.message }}
          </p>
        </div>
      </template>
      <template v-else>
        <p class="tip">已启用的规则会立即生效。</p>
        <p
          v-if="batch.hints?.length"
          class="tip"
        >
          {{ batch.hints.join('。') }}。
        </p>
        <pre
          v-if="batch.text && !batch.rules.length"
          class="tip"
          >{{ batch.text }}</pre>
        <div class="preview">
          <div
            v-for="rule in batch.rules"
            :key="rule.id"
            class="entry"
          >
            <div class="value">
              {{ displaySource(rule) }}
              <p>{{ scopeLabel(rule) }}</p>
            </div>
            <ArrowRight :size="14" />
            <div class="value">
              {{ displayAction(rule.action) }}
              <p>{{ kinds[rule.action.kind] }}{{ rule.isEnabled ? '' : ' · 已停用' }}</p>
            </div>
          </div>
        </div>
      </template>
    </div>
    <template #footer>
      <div class="actions">
        <span class="total">{{ batch.rules.length }} 条可导入</span>
        <button
          class="cancel-btn"
          @click="isReview ? (isReview = false) : emit('close')"
        >
          {{ isReview ? '返回修改' : '取消' }}
        </button>
        <button
          v-if="isReview"
          class="import-btn"
          :disabled="!isReady"
          @click="submit"
        >
          确认导入
        </button>
        <button
          v-else
          class="import-btn"
          :disabled="!isReady"
          @click="isReview = true"
        >
          预览规则
        </button>
      </div>
    </template>
  </Dialog>
</template>
<script lang="ts" setup>
/** 表格与文本保留独立草稿，预览通过后向主进程一次提交所有规则。 */
import { computed, ref, shallowRef, watch } from 'vue'
import { ArrowRight, FileJson, FileUp, Plus, X } from 'lucide-vue-next'
import { limit } from '@/config/limit'
import {
  formatRuleText,
  parseTable,
  parseBundle,
  displaySource,
  displayAction,
  kinds,
  type Mapping,
  type Batch
} from '@/module/rule'
import { workbench } from '@/renderer/store/workbench'
import { scopeLabel } from '@/renderer/tool/rule'
import Dialog from '@/renderer/component/Dialog.vue'
import { toast } from '@/renderer/component/Toast'

const emit = defineEmits<{ close: [] }>()
const { rules, run, isBusy } = workbench
const options = [
  { key: 'table', title: '填写表格' },
  { key: 'text', title: '粘贴已有规则' },
  { key: 'file', title: '规则文件' }
] as const
const hints = {
  table: '可粘贴 Excel 两列。目标为 IP 或主机名时使用域名映射，完整网址使用 URL 转发。',
  text: '粘贴规则原文，连同注释按原顺序插入到当前环境顶部。',
  file: '支持规则文本和旧版 WAVELOCK 的 JSON 文件。只导入可信规则。'
}
const tab = ref<(typeof options)[number]['key']>('text')
const blank = (): Mapping => ({ source: '', target: '' })
const rows = ref(Array.from({ length: 3 }, blank))
const sample =
  'api.example.com 127.0.0.1:8080\napp.example.com/api/ http://localhost:5173/mock/\n127.0.0.1 static.example.com'
const source = ref('')
const file = ref('')
const fileName = ref('')
const isDragging = ref(false)
let revision = 0
const fileError = ref('')
const isReview = ref(false)
const bundle = computed<Batch>(() => {
  if (!file.value) return { rules: [], issues: [] }
  return /\.txt$/i.test(fileName.value)
    ? { rules: [], issues: [], text: file.value }
    : parseBundle(file.value, rules.value)
})
const nativeText = computed(() =>
  tab.value === 'text' ? source.value : tab.value === 'file' ? bundle.value.text : undefined
)
const projected = shallowRef<Batch>({ rules: [], issues: [] })
const batch = computed<Batch>(() => {
  if (tab.value === 'table') return parseTable(rows.value, rules.value)
  return nativeText.value === undefined ? bundle.value : projected.value
})
watch(nativeText, (text, _, cleanup) => {
  projected.value = { rules: [], issues: [] }
  if (!text?.trim()) return
  let cancelled = false
  const timer = setTimeout(async () => {
    const result = await window.wavelock.preview(text)
    if (cancelled) return
    projected.value = result.success
      ? { rules: result.data, issues: [], text }
      : { rules: [], issues: [{ line: 1, message: result.message }] }
  }, 150)
  cleanup(() => {
    cancelled = true
    clearTimeout(timer)
  })
})
const isReady = computed(
  () =>
    !batch.value.issues.length &&
    Boolean(batch.value.rules.length || batch.value.text?.trim()) &&
    !isBusy.value
)
const fill = () => {
  rows.value = [
    { source: 'api.example.com', target: '127.0.0.1:8080' },
    { source: 'app.example.com/api/', target: 'http://localhost:5173/mock/' },
    blank()
  ]
}
const remove = (index: number) => {
  rows.value.splice(index, 1)
  if (!rows.value.length) rows.value.push(blank())
}

/** 仅填写已有来源且目标为空的行，保留逐条指定的地址。 */
const repeatTarget = () => {
  const value = rows.value.find((item) => item.target.trim())?.target
  if (!value) return
  for (const item of rows.value) {
    if (item.source.trim() && !item.target.trim()) item.target = value
  }
}
const paste = (event: ClipboardEvent, index: number) => {
  const text = event.clipboardData?.getData('text/plain')?.trimEnd()
  if (!text || !/[\t\n]/.test(text)) return
  event.preventDefault()
  if (text.length > limit.importChars) return toast('内容过长，请分批粘贴。')
  const lines = text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) => line.split('\t'))
  if (lines.some((line) => line.length > 2 || (line.length === 1 && /[ ,，]/.test(line[0])))) {
    source.value = text
    tab.value = 'text'
    return
  }
  if (rows.value.filter((row) => row.source || row.target).length + lines.length > limit.rules)
    return toast('行数超过上限，请分批粘贴。')
  const insert = lines.map(([source, target = '']) => ({ source, target }))
  const current = rows.value[index]
  if (!current.source && current.target && !insert[0].target) insert[0].target = current.target
  rows.value.splice(index, current.source ? 0 : 1, ...insert)
  rows.value = rows.value.filter((row) => row.source || row.target)
}

const readFile = async (items: FileList | null) => {
  if (!items?.length) return
  const item = items[0]
  const current = ++revision
  file.value = ''
  fileError.value = ''
  fileName.value = ''
  if (items.length !== 1 || !/\.(json|txt)$/i.test(item.name)) {
    fileError.value = '请选择一个 .txt 或 .json 文件。'
    return
  }
  if (!item.size || item.size > limit.settingsBytes) {
    fileError.value = '文件不能为空或超过 8 MB。'
    return
  }
  try {
    const text = await item.text()
    if (current !== revision) return
    fileName.value = item.name
    file.value = text
  } catch {
    if (current === revision) {
      fileError.value = '文件读取失败，请重新选择。'
    }
  }
}
const handleFileChange = (event: Event) => {
  const input = event.target as HTMLInputElement
  void readFile(input.files)
  input.value = ''
}
const handleDrop = (event: DragEvent) => {
  isDragging.value = false
  void readFile(event.dataTransfer?.files ?? null)
}
const submit = async () => {
  if (!isReady.value) return
  const list = batch.value.rules
  const state = workbench.state.value
  if (!state) return
  const raw = batch.value.text ?? formatRuleText(list)
  const text = raw + (state.ruleText ? (raw.endsWith('\n') ? '' : '\n') + state.ruleText : '')
  if (!(await run({ kind: 'editRules', text, profileId: state.activeId, revision: state.ruleRevision })))
    return
  toast(`已导入 ${list.length} 条规则。`)
  emit('close')
}
</script>
<style lang="less" scoped>
.view--rule-import {
  .nav,
  .tools {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .nav {
    padding: 3px;
    margin-bottom: 16px;
    border-radius: 10px;
    background: var(--soft);
  }
  .nav-btn {
    .action();
    flex: 1;
    color: var(--muted);
    &[aria-pressed='true'] {
      background: var(--paper);
      box-shadow: var(--segment-shadow);
      color: var(--ink);
    }
  }
  .tip,
  .issues,
  .error {
    margin: 14px 0;
    font: 13px/1.7 var(--body);
    color: var(--muted);
  }
  .drop-area {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 10px;
    min-height: 156px;
    padding: 20px;
    border: 1px dashed var(--outline);
    border-radius: 12px;
    background: var(--rail);
    font-size: 13px;
    color: var(--muted);
    cursor: pointer;
    transition:
      background var(--speed),
      border-color var(--speed);

    &:hover,
    &:focus-within,
    &.is-dragging {
      border-color: var(--subtle);
      background: var(--soft);
      color: var(--ink);
    }

    .file-name {
      .ellipsis();
      max-width: 100%;
    }

    .file {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      opacity: 0;
      cursor: pointer;

      &::file-selector-button {
        cursor: pointer;
      }
    }
  }

  .table,
  .preview {
    max-height: 37vh;
    overflow: auto;
    border: var(--hairline);
    border-radius: 10px;
  }
  .row,
  .entry {
    display: grid;
    align-items: center;
    grid-template-columns: 30px minmax(0, 1fr) minmax(0, 1.1fr) 32px;
    border-top: var(--hairline);
    &:first-child {
      border: 0;
    }
  }
  .heading {
    position: sticky;
    top: 0;
    z-index: 1;
    padding: 8px 0;
    background: var(--rail);
    font: 500 12px/20px var(--body);
    color: var(--muted);
    span {
      padding-inline: 10px;
    }
  }
  .line {
    text-align: center;
    font-size: 12px;
    color: var(--subtle);
  }
  .cell {
    width: 100%;
    padding: 10px;
    border-left: var(--hairline);
    font: 13px/20px var(--mono);
  }
  .remove-btn {
    .icon-btn();
  }
  .tools {
    justify-content: space-between;
    margin-top: 5px;
  }
  .tool-btn {
    .action();
    padding-inline: 4px;
  }
  .text {
    .input-box();
    resize: vertical;
    min-height: 100px;
    font: 13px/22px var(--mono);
  }
  .issues,
  .error {
    color: var(--danger);
  }
  .issues {
    max-height: 92px;
    padding: 8px 12px;
    overflow: auto;
    border-radius: 9px;
    background: var(--alert);
  }
  .entry {
    grid-template-columns: 1fr 22px 1fr;
    gap: 10px;
    padding: 12px;
    font: 13px/20px var(--mono);
    .value {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    p {
      margin-top: 4px;
      font: 12px/18px var(--body);
      color: var(--muted);
    }
  }
  .actions {
    .confirm-actions();
    padding-top: 0;
  }
  .total {
    margin-right: auto;
    font-size: 13px;
    color: var(--muted);
  }
  .cancel-btn {
    .secondary();
  }
  .import-btn {
    .primary();
  }
}
</style>
