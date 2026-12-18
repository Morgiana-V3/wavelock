<template>
  <Dialog
    class="view--rule-parts-dialog"
    title="编辑规则"
    is-wide
    @close="emit('close')"
  >
    <form
      id="rule-parts"
      @submit.prevent="save"
    >
      <label
        v-for="part in fields"
        :key="part.index"
        class="field"
      >
        <span class="label">{{ part.label }}</span>
        <input
          v-model="parts[part.index]"
          class="input"
          spellcheck="false"
          autocomplete="off"
          required
        />
      </label>
      <pre class="preview">{{ preview }}</pre>
    </form>
    <template #footer>
      <div class="actions">
        <label class="check">
          <input
            v-model="enabled"
            type="checkbox"
            class="form--checkbox"
          />
          启用规则
        </label>
        <button
          class="cancel-btn"
          @click="emit('close')"
        >
          取消
        </button>
        <button
          form="rule-parts"
          type="submit"
          class="save-btn"
          :disabled="isBusy"
        >
          保存规则
        </button>
      </div>
    </template>
  </Dialog>
</template>
<script lang="ts" setup>
/** 按解析出的原始词项给单行生成字段，只替换改动的部分，保留原顺序、间距与备注。 */
import { computed, ref } from 'vue'
import type { NativeRow } from '@/module/rule'
import Dialog from '@/renderer/component/Dialog.vue'
import { rulePartLabel } from '@/renderer/tool/rule'
import { workbench } from '@/renderer/store/workbench'

const { row } = defineProps<{ row: NativeRow }>()
const emit = defineEmits<{ close: [] }>()
const { state, run, isBusy } = workbench
const { ruleText, ruleRevision, activeId } = state.value!
const lines = (ruleText ?? '').split('\n')
const line = lines[row.start - 1]
const indent = line.match(/^[ \t]*/)?.[0] ?? ''
const content = line.slice(indent.length)
const prefix = row.enabled ? '' : (content.match(/^#[ \t]*/)?.[0] ?? '')
const body = content.slice(prefix.length)
const note = body.match(/#.*$/)?.[0] ?? ''
const parts = ref(body.slice(0, body.length - note.length).split(/([ \t]+)/))
const enabled = ref(row.enabled)
const fields = parts.value.flatMap((value, index) => {
  if (!value.trim()) return []
  return [{ index, label: rulePartLabel(row, value) }]
})
const preview = computed(() => indent + (enabled.value ? '' : prefix || '# ') + parts.value.join('') + note)
const save = async () => {
  lines[row.start - 1] = preview.value
  const ok = await run({
    kind: 'editRules',
    profileId: activeId,
    revision: ruleRevision,
    text: lines.join('\n')
  })
  if (ok) emit('close')
}
</script>
<style lang="less" scoped>
.view--rule-parts-dialog {
  .field {
    display: grid;
    align-items: center;
    grid-template-columns: 84px minmax(0, 1fr);
    gap: 12px;
    margin-bottom: 12px;
    font: 14px var(--body);
  }
  .input {
    .input-box();
    font: 13px var(--mono);
  }
  .preview {
    margin: 18px 0 0;
    padding: 12px 14px;
    background: var(--soft);
    border-radius: 10px;
    font: 13px/1.65 var(--mono);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .actions {
    .confirm-actions();
    padding-top: 0;
    .check {
      margin-right: auto;
      display: flex;
      gap: 8px;
      align-items: center;
      font: 14px var(--body);
    }
    .cancel-btn {
      .secondary();
    }
    .save-btn {
      .primary();
    }
  }
}
</style>
