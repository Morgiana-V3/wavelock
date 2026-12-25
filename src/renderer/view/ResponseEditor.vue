<template>
  <Dialog
    class="view--response-editor"
    title="修改响应"
    is-wide
    @close="emit('close')"
  >
    <form
      id="response-editor"
      novalidate
      @submit.prevent="save"
    >
      <code class="address">{{ route }}</code>
      <div class="row">
        <h3 class="heading">
          只改字段
          <Tooltip
            label="字段修改说明"
            text="仅替换勾选的字段，其他值来自原服务。按方法和路径匹配，忽略查询参数。停用 HTTPS 调试或切换环境后恢复。"
          />
        </h3>
        <button
          type="button"
          class="secondary-btn"
          @click="emit('fixed')"
        >
          固定返回 JSON
          <ArrowUpRight :size="14" />
        </button>
      </div>
      <input
        v-if="rows.length > 7"
        v-model="filter"
        class="search"
        type="search"
        aria-label="搜索字段"
        placeholder="按字段名筛选"
      />
      <div class="fields">
        <div
          v-for="item in visible"
          :key="item.key"
          class="field"
          :class="{ 'is-enabled': item.enabled }"
        >
          <label
            class="name"
            :data-tip="item.label"
          >
            <input
              class="form--checkbox"
              type="checkbox"
              v-model="item.enabled"
              :aria-label="'替换 ' + item.label"
              @change="reset(item)"
            />
            <span>{{ item.label }}</span>
          </label>
          <select
            v-if="typeof item.value === 'boolean'"
            v-model="item.draft"
            class="input form--select"
            :aria-label="item.label"
            @change="item.enabled = true"
          >
            <option
              class="option"
              value="true"
            >
              true
            </option>
            <option
              class="option"
              value="false"
            >
              false
            </option>
          </select>
          <textarea
            v-else-if="typeof item.value === 'string' && item.value.includes('\n')"
            v-model="item.draft"
            class="input"
            :aria-label="item.label"
            :maxlength="fieldLimit.text"
            rows="2"
            @input="item.enabled = true"
          ></textarea>
          <input
            v-else
            v-model="item.draft"
            :aria-label="item.label"
            class="input"
            type="text"
            :maxlength="fieldLimit.text"
            :inputmode="typeof item.value === 'number' ? 'decimal' : 'text'"
            spellcheck="false"
            @input="item.enabled = true"
          />
        </div>
        <Empty
          v-if="!visible.length"
          label="没有匹配的字段"
          is-filtered
          is-small
        />
      </div>
      <p
        v-if="filtered.length > visible.length"
        class="note"
      >
        显示前 {{ visible.length }} 项，共 {{ filtered.length }} 项
      </p>
      <p
        v-if="error"
        class="error"
        role="alert"
      >
        {{ error }}
      </p>
    </form>
    <template #footer>
      <div class="actions">
        <button
          v-if="previous"
          type="button"
          class="text-btn restore"
          :disabled="isBusy"
          @click="restore"
        >
          恢复原响应
        </button>
        <span
          v-else
          class="count"
        >
          已选 {{ selected.length }} 项
        </span>
        <button
          type="button"
          class="text-btn"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          class="primary-btn"
          form="response-editor"
          type="submit"
          :disabled="isBusy || !selected.length || Boolean(error)"
        >
          应用修改
        </button>
      </div>
    </template>
  </Dialog>
</template>
<script lang="ts" setup>
/** 用原数据类型约束输入。只把勾选过的路径和替换值传给主进程。 */
import { computed, ref } from 'vue'
import { ArrowUpRight } from 'lucide-vue-next'
import { identify, fieldLabel, fieldLimit, fieldList, type FieldEdit } from '@/module/response'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { workbench } from '@/renderer/store/workbench'
import Empty from '@/renderer/component/Empty.vue'
import Dialog from '@/renderer/component/Dialog.vue'
import { toast } from '@/renderer/component/Toast'

const { id, route, fields } = defineProps<{ id: string; route: string; fields: FieldEdit[] }>()
const emit = defineEmits<{ close: []; fixed: [] }>()
const { state, isBusy, run } = workbench
const previous = state.value?.responseEdits.find((entry) => entry.key === route)
const active = new Map(previous?.fields.map((field) => [identify(field.path), field.value]))
const rows = ref(
  fields
    .map((field) => {
      const key = identify(field.path)
      return {
        ...field,
        key,
        label: fieldLabel(field.path),
        draft: String(active.get(key) ?? field.value),
        enabled: active.has(key)
      }
    })
    .sort((a, b) => Number(b.enabled) - Number(a.enabled))
)
const filter = ref('')
const filtered = computed(() => {
  const query = filter.value.trim().toLowerCase()
  return query ? rows.value.filter((row) => row.label.toLowerCase().includes(query)) : rows.value
})
const visible = computed(() => filtered.value.slice(0, 100))
const selected = computed(() => rows.value.filter((row) => row.enabled))
const parsed = computed(() =>
  fieldList.safeParse(
    selected.value.map((item) => {
      const value =
        typeof item.value === 'boolean'
          ? item.draft === 'true'
          : typeof item.value === 'number'
            ? Number(item.draft)
            : item.draft
      return { path: item.path, value }
    })
  )
)
const error = computed(() => {
  if (!selected.value.length) return ''
  const invalid = selected.value.find(
    (item) =>
      typeof item.value === 'number' && !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(item.draft)
  )
  if (invalid) return invalid.label + ' 需要填写有效数字。'
  if (selected.value.length > fieldLimit.fields) return `每个接口最多修改 ${fieldLimit.fields} 项。`
  if (!parsed.value.success) return '请核对数字精度和提交内容，所有修改合计最多 8 KB。'
  return ''
})
const reset = (item: (typeof rows.value)[number]) => {
  if (!item.enabled) item.draft = String(item.value)
}
const restore = async () => {
  if (await run({ kind: 'removeFields', key: route })) {
    toast('已恢复原响应，下次请求生效。')
    emit('close')
  }
}
const save = async () => {
  if (error.value || !parsed.value.success) return
  if (await run({ kind: 'saveFields', id, fields: parsed.value.data })) {
    toast('已设置字段修改，请在原页面重新请求。')
    emit('close')
  }
}
</script>
<style lang="less" scoped>
.view--response-editor {
  .address {
    display: block;
    padding: 9px 12px;
    border-radius: 8px;
    background: var(--soft);
    font: 13px/21px var(--mono);
    overflow-wrap: anywhere;
  }
  .row,
  .field,
  .name {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .row {
    justify-content: space-between;
    margin: 20px 0 14px;
  }
  .heading {
    display: flex;
    align-items: center;
    gap: 4px;
    font: 600 15px/23px var(--body);
  }
  .note,
  .error,
  .count {
    font: 13px/1.65 var(--body);
    color: var(--muted);
  }
  .error {
    color: var(--danger);
  }
  .secondary-btn {
    .secondary();
  }
  .search {
    .input-box();
    margin-bottom: 10px;
  }
  .fields {
    max-height: 36dvh;
    margin-bottom: 13px;
    border: var(--hairline);
    border-radius: 10px;
    overflow: auto;
  }
  .field {
    padding: 9px 12px;
    & + .field {
      border-top: var(--hairline);
    }
    &.is-enabled {
      background: var(--soft);
    }
  }
  .name {
    flex: 0 0 35%;
    min-width: 0;
    font: 13px/20px var(--mono);
    cursor: pointer;
    overflow-wrap: anywhere;
  }
  .input {
    .input-box();
    min-width: 0;
    padding: 6px 10px;
    font-family: var(--mono);
    resize: vertical;
  }
  .actions {
    .confirm-actions();
    padding-top: 0;
  }
  .restore,
  .count {
    margin-right: auto;
  }
  .text-btn {
    .action();
  }
  .primary-btn {
    .primary();
  }
}
</style>
