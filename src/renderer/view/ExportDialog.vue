<template>
  <Dialog
    :title="info.title"
    :hint="info.hint"
    @close="close"
  >
    <form
      class="view--export-dialog"
      novalidate
      @submit.prevent="save"
    >
      <label class="field">
        文件名
        <span
          class="file"
          :class="{ 'is-invalid': error }"
        >
          <input
            ref="field"
            v-model="name"
            class="input"
            aria-label="文件名"
            :aria-invalid="Boolean(error)"
            maxlength="100"
            autocomplete="off"
            spellcheck="false"
            @input="issue = ''"
          />
          <span
            v-if="!hasSuffix"
            class="suffix"
          >
            {{ suffix }}
          </span>
        </span>
      </label>
      <label class="field">
        保存位置
        <select
          v-model="folder"
          class="location form--select"
          aria-label="保存位置"
          @change="issue = ''"
        >
          <option
            v-for="(label, value) in folders"
            :key="value"
            :value="value"
            class="option"
          >
            {{ label }}
          </option>
        </select>
      </label>
      <p
        v-if="error"
        class="error"
        role="alert"
      >
        {{ error }}
      </p>
      <div class="actions">
        <button
          class="cancel-btn"
          type="button"
          @click="close"
        >
          取消
        </button>
        <button
          type="submit"
          class="save-btn"
          :disabled="isBusy || Boolean(error)"
        >
          {{ folder === 'browse' ? '选择文件夹' : '保存' }}
        </button>
      </div>
    </form>
  </Dialog>
</template>
<script lang="ts" setup>
/** 环境、请求摘要和公有证书共用保存表单。扩展名按内容确定。 */
import { computed, onMounted, ref } from 'vue'
import { exportName, folders, type Destination, type ExportKind } from '@/module/export'
import type { Command } from '@/module/workbench'
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'

const { kind } = defineProps<{ kind: ExportKind }>()
const emit = defineEmits<{ close: [] }>()
const { state, run, isBusy } = workbench
const fingerprint = state.value?.https.certificate?.fingerprint.replaceAll(':', '').slice(0, 16)
const info = {
  requests: {
    title: '导出请求摘要',
    hint: '导出全部请求摘要，不含标头和正文。',
    name: 'wavelock-' + Date.now()
  },
  rules: {
    title: '导出环境规则',
    hint: '保存当前环境的规则原文，包含注释和内嵌数据。',
    name: 'wavelock-rules-' + Date.now()
  },
  certificate: { title: '导出公有证书', hint: '仅包含公有证书，不含私钥。', name: 'WAVELOCK-' + fingerprint }
}[kind]
const suffix = kind === 'certificate' ? '.cer' : kind === 'rules' ? '.txt' : '.json'
const name = ref(info.name)
const field = ref<HTMLInputElement>()
const issue = ref('')
const folder = ref<Destination['folder']>('downloads')
const hasSuffix = computed(() => name.value.trim().toLowerCase().endsWith(suffix))
const parsed = computed(() => {
  const value = name.value.trim()
  return exportName.safeParse(hasSuffix.value ? value.slice(0, -suffix.length) : value)
})
const error = computed(() => (parsed.value.success ? issue.value : parsed.value.error.issues[0].message))

const close = () => {
  if (!isBusy.value) emit('close')
}
const getCommand = (destination: Destination): Command => {
  if (kind === 'certificate') return { kind: 'https', operation: { kind: 'exportCertificate', destination } }
  return { kind: kind === 'rules' ? 'exportProfile' : 'export', destination }
}
const save = async () => {
  if (!parsed.value.success || error.value || isBusy.value) return
  const command = getCommand({ folder: folder.value, name: parsed.value.data })
  const saved = await run(command, (message) => (issue.value = message))
  if (saved) close()
}

onMounted(() => field.value?.select())
</script>
<style lang="less" scoped>
.view--export-dialog {
  .field {
    display: flex;
    flex-direction: column;
    gap: 7px;
    font: 500 13px/20px var(--body);

    & + .field {
      margin-top: 16px;
    }
  }

  .file {
    .input-box();
    display: flex;
    align-items: center;
    gap: 6px;

    &.is-invalid {
      border-color: var(--danger);
    }
  }

  .input {
    flex: 1;
    outline: none;
  }

  .suffix {
    font-family: var(--mono);
    color: var(--muted);
  }

  .location {
    .input-box();
  }

  .error {
    margin-top: 10px;
    font-size: 13px;
    color: var(--danger);
  }

  .actions {
    .confirm-actions();
  }

  .cancel-btn {
    .secondary();
  }

  .save-btn {
    .primary();
    min-width: 72px;
  }
}
</style>
