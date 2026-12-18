<template>
  <Dialog
    class="view--rule-dialog"
    :title="isExisting ? '编辑规则' : '新建规则'"
    is-wide
    @close="close"
  >
    <template #tools>
      <button
        v-if="!isExisting && !form.isDemo"
        type="button"
        class="sample-btn"
        @click="fill"
      >
        <FlaskConical :size="14" />
        填入示例
      </button>
    </template>
    <form
      id="rule-editor"
      novalidate
      @submit.prevent="save()"
    >
      <nav
        class="kind-nav"
        aria-label="处理方式"
      >
        <Tooltip
          v-for="(label, kind) in formKinds"
          :key="kind"
          class="kind-item"
          :text="examples[kind].title"
        >
          <button
            type="button"
            class="kind-btn"
            :class="{ 'is-active': form.action.kind === kind }"
            :aria-pressed="form.action.kind === kind"
            @click="choose(kind)"
          >
            {{ label }}
          </button>
        </Tooltip>
      </nav>
      <div class="row">
        <label class="field">
          {{ form.isDemo ? '本地示例路径' : '原地址' }}
          <input
            ref="sourceInput"
            :aria-invalid="Boolean(error && invalidField === 'source')"
            v-model="form.source"
            class="input"
            :placeholder="form.isDemo ? '/api/program' : example.source"
            required
            spellcheck="false"
            :maxlength="limit.urlChars"
            autocomplete="off"
            @input="setMode"
          />
        </label>
        <label class="field scope">
          匹配范围
          <select
            aria-label="匹配范围"
            v-model="form.mode"
            class="input form--select"
          >
            <option
              class="option"
              value="site"
            >
              整个站点
            </option>
            <option
              class="option"
              value="prefix"
            >
              此目录及下级
            </option>
            <option
              class="option"
              value="exact"
            >
              仅此路径
            </option>
          </select>
        </label>
      </div>
      <p
        v-if="hasQuery"
        class="tip"
      >
        匹配时忽略查询参数和片段，转发时保留查询参数。
      </p>
      <template v-if="form.action.kind === 'host'">
        <label class="field">
          目标服务器
          <input
            :aria-invalid="Boolean(error && invalidField === 'address')"
            v-model="form.action.address"
            class="input"
            required
            placeholder="127.0.0.1:8080"
            autocomplete="off"
            spellcheck="false"
          />
        </label>
        <label
          v-if="isLocalTarget || form.action.localHttp"
          class="check-field"
        >
          <input
            v-model="form.action.localHttp"
            class="form--checkbox"
            type="checkbox"
          />
          允许回退到 HTTP / WS
          <Tooltip
            label="本地协议说明"
            text="连接本地 HTTPS 服务失败时，允许改用 HTTP 重试。"
          />
        </label>
        <p
          v-if="isUrl"
          class="tip"
        >
          目标里有完整网址。
          <button
            type="button"
            class="example-btn"
            @click="switchToUrl"
          >
            改用「URL 转发」
          </button>
        </p>
      </template>
      <template v-else-if="form.action.kind === 'forward'">
        <label class="field">
          目标网址
          <input
            :aria-invalid="Boolean(error && invalidField === 'origin')"
            v-model="form.action.origin"
            class="input"
            required
            :placeholder="exampleTarget"
            spellcheck="false"
            autocomplete="off"
          />
        </label>
      </template>
      <template v-else-if="form.action.kind === 'mock'">
        <div class="row">
          <label class="field">
            状态码
            <input
              :aria-invalid="Boolean(error && invalidField === 'status')"
              v-model.number="form.action.status"
              class="input"
              type="number"
              required
              min="200"
              max="599"
            />
          </label>
          <label class="field">
            响应延迟（毫秒）
            <input
              :aria-invalid="Boolean(error && invalidField === 'delayMs')"
              v-model.number="form.action.delayMs"
              class="input"
              type="number"
              required
              min="0"
              :max="limit.delayMs"
            />
          </label>
          <div class="quick">
            <button
              type="button"
              class="preset-btn"
              @click="preset(200)"
            >
              成功
            </button>
            <button
              type="button"
              class="preset-btn"
              @click="preset(503)"
            >
              服务异常
            </button>
          </div>
        </div>
        <label class="field">
          返回内容（JSON）
          <textarea
            :aria-invalid="Boolean(error && invalidField === 'json')"
            v-model="form.action.json"
            class="json"
            rows="4"
            required
            spellcheck="false"
          ></textarea>
        </label>
      </template>
      <details
        class="advanced"
        :open="form.method !== '*' || form.includeChildren || hasRouting"
      >
        <summary class="form--summary">
          更多匹配条件
          <span v-if="form.method !== '*'">{{ form.method }}</span>
        </summary>
        <div class="row">
          <label class="method">
            请求方法
            <select
              aria-label="请求方法"
              v-model="form.method"
              class="input form--select"
            >
              <option
                class="option"
                v-for="item in methods"
                :key="item"
                :value="item"
              >
                {{ item === '*' ? '全部' : item }}
              </option>
            </select>
          </label>
          <label
            v-if="!form.isDemo && !form.source.includes('*.')"
            class="check-field"
          >
            <input
              v-model="form.includeChildren"
              class="form--checkbox"
              type="checkbox"
            />
            同时匹配下级域名
          </label>
        </div>
        <div
          v-if="form.action.kind === 'host'"
          class="row"
        >
          <label class="field">
            排除路径
            <input
              v-model.trim="form.action.exclude"
              class="input"
              placeholder="例如 /shared/"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
          <label
            v-if="!isLocalTarget || form.action.via"
            class="field"
          >
            上游 HTTP 代理
            <input
              v-model.trim="form.action.via"
              class="input"
              placeholder="可选，如 127.0.0.1:7890"
              autocomplete="off"
              spellcheck="false"
            />
          </label>
        </div>
      </details>
      <div
        v-if="preview"
        class="preview"
        aria-live="polite"
      >
        <h3 class="title">
          <Route :size="15" />
          规则原文
        </h3>
        <p class="result">{{ preview }}</p>
        <p
          v-if="previous && previous.action.kind !== form.action.kind"
          class="tip conflict"
        >
          保存后会替换原来的「{{ kinds[previous.action.kind] }}」。
        </p>
      </div>
      <p
        v-if="error"
        class="error-tip"
        role="alert"
      >
        {{ error }}
      </p>
    </form>
    <template #footer>
      <div class="operation">
        <label class="check-field">
          <input
            v-model="form.isEnabled"
            class="form--checkbox"
            type="checkbox"
          />
          启用规则
        </label>
        <button
          type="button"
          class="cancel-btn"
          @click="close"
        >
          取消
        </button>
        <button
          form="rule-editor"
          type="submit"
          :class="canStart ? 'cancel-btn' : 'save-btn'"
          :disabled="isBusy"
        >
          保存规则
        </button>
        <button
          v-if="canStart"
          type="button"
          class="save-btn"
          :disabled="isBusy"
          @click="save(true)"
        >
          保存并启动代理
        </button>
      </div>
    </template>
  </Dialog>
</template>
<script lang="ts" setup>
/** 仅编辑可由表单无损表达的规则原文。 */
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { FlaskConical, Route } from 'lucide-vue-next'
import { limit } from '@/config/limit'
import {
  createAction,
  createForm,
  inferMode,
  parseEndpoint,
  parseForm,
  formatLine,
  formKinds,
  ruleSchema,
  kinds,
  type Rule,
  type Action
} from '@/module/rule'
import { toast } from '@/renderer/component/Toast'
import Dialog from '@/renderer/component/Dialog.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { examples } from '@/renderer/tool/rule'

const { draft } = defineProps<{ draft: Rule }>()
const emit = defineEmits<{ close: [] }>()
const { state, tab, rules, run, isBusy } = workbench
const { startProxy } = useHttps()
const form = reactive(createForm(draft))
const canStart = computed(
  () => tab.value === 'rules' && !state.value?.proxy.isRunning && form.isEnabled && !form.isDemo
)
const savedActions = new Map<Action['kind'], Action>()
const methods = ruleSchema.shape.method.options
const sourceInput = ref<HTMLInputElement>()
const isSubmitted = ref(false)
const previous = computed(() => rules.value.find((rule) => rule.id === draft.id))
const isExisting = computed(() => Boolean(previous.value))
const example = computed(() => examples[form.action.kind])
const exampleTarget = computed(() => example.value.value)
const hasQuery = computed(() => /[?#]/.test(form.source))
const isLocalTarget = computed(() => {
  if (form.action.kind !== 'host') return false
  const target = parseEndpoint(form.action.address)
  return Boolean(target?.port && ['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname))
})
const hasRouting = computed(
  () => form.action.kind === 'host' && Boolean(form.action.via || form.action.exclude)
)
const isUrl = computed(() => form.action.kind === 'host' && /^https?:\/\//i.test(form.action.address))
const result = computed(() => parseForm(form))

const invalidField = computed(() => (result.value.success ? 'source' : (result.value.field ?? 'source')))
const error = computed(() => {
  const parsed = result.value
  if (parsed.success) return ''
  const action = form.action
  if (
    !isSubmitted.value &&
    (!form.source ||
      (action.kind === 'host' && !action.address) ||
      (action.kind === 'forward' && !action.origin))
  )
    return ''
  return parsed.message
})

/** 展示提交时会写入的单行原文。实际匹配结果由「检查网址」查询。 */
const preview = computed(() => (result.value.success ? formatLine(result.value.rule) : ''))
watch(isLocalTarget, (local) => {
  if (form.action.kind === 'host') form.action.localHttp = local ? true : undefined
})

const setMode = () => (form.mode = inferMode(form.source.trim().split(/[?#]/)[0]))
const choose = (kind: Action['kind']) => {
  if (form.action.kind === kind) return
  savedActions.set(form.action.kind, { ...form.action })
  form.action = savedActions.get(kind) ?? createAction(kind)
  isSubmitted.value = false
}
const switchToUrl = () => {
  if (form.action.kind !== 'host') return
  const origin = form.action.address
  choose('forward')
  form.action = { kind: 'forward', origin, replacePrefix: true }
}
const preset = (status: number) => {
  if (form.action.kind !== 'mock') return
  form.action.status = status
  form.action.json = JSON.stringify(
    status === 200 ? { name: '小明' } : { message: '服务暂时不可用' },
    null,
    2
  )
}
const fill = () => {
  const action = form.action
  form.source = example.value.source
  setMode()
  if (action.kind === 'host') action.address = example.value.value
  if (action.kind === 'forward') action.origin = example.value.value
  if (action.kind === 'mock') preset(200)
}
const close = () => emit('close')
const save = async (shouldStart = false) => {
  isSubmitted.value = true
  if (!result.value.success || error.value) return
  if (!(await run({ kind: 'save', rule: result.value.rule }))) return
  close()
  if (shouldStart && canStart.value) {
    if (await startProxy()) toast('规则已保存，代理已启动。')
    return
  }
  if (!form.isEnabled) toast('规则已保存，当前未启用。')
  else if (canStart.value) toast('规则已保存。点击「启动代理」后处理接入的请求。')
  else toast('规则已保存。')
}
onMounted(() => sourceInput.value?.focus())
</script>
<style lang="less" scoped>
.view--rule-dialog {
  .kind-nav {
    display: flex;
    gap: 2px;
    padding: 3px;
    border-radius: 10px;
    background: var(--soft);
    .kind-item {
      flex: 1;
      min-width: 0;
    }

    .kind-btn {
      .action();
      flex: 1;
      min-height: 30px;
      padding-inline: 7px;
      color: var(--muted);
      &.is-active {
        background: var(--paper);
        box-shadow: var(--segment-shadow);
        color: var(--ink);
      }
    }
  }
  .tip,
  .error-tip,
  .advanced {
    font: 13px/1.6 var(--body);
    color: var(--muted);
  }
  .example-btn {
    font-size: 13px;
    color: var(--ink);
    &:hover {
      text-decoration: underline;
    }
  }
  .row,
  .quick,
  .method,
  .check-field {
    display: flex;
    align-items: center;
    gap: 12px;
  }
  .row {
    align-items: flex-end;
  }
  .field {
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
    margin-top: 14px;
    font: 500 13px/20px var(--body);
    &.scope {
      flex: 0 0 145px;
    }
  }
  .input,
  .json {
    .input-box();
  }
  .input {
    height: 38px;
  }
  .json {
    resize: vertical;
    min-height: 84px;
    font: 13px/20px var(--mono);
  }
  .quick {
    gap: 6px;
    height: 38px;
  }
  .preset-btn {
    .secondary();
  }
  .check-field {
    gap: 6px;
    margin-top: 9px;
    font-size: 13px;
    cursor: pointer;
  }
  .tip,
  .error-tip {
    margin-top: 6px;
    font-size: 12px;
  }
  .error-tip {
    padding: 8px 11px;
    border-radius: 8px;
    background: var(--alert);
    color: var(--danger);
  }
  .conflict {
    font-weight: 600;
    color: var(--text);
  }
  .advanced {
    margin: 14px 0;
    summary {
      cursor: pointer;
      span {
        margin-left: 8px;
        font: 12px var(--mono);
      }
    }
    .row {
      align-items: center;
      gap: 20px;
      margin-top: 8px;
    }
    .method {
      white-space: nowrap;
    }
    .field {
      margin-top: 4px;

      .input {
        width: 100%;
      }
    }
    .input {
      width: 120px;
      height: 34px;
      padding: 5px 8px;
    }
    .check-field {
      margin: 0;
    }
  }
  .preview {
    padding: 13px 15px;
    border-radius: 11px;
    background: var(--soft);
    .title,
    .result {
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .title {
      font: 600 13px/20px var(--body);
    }
    .sample,
    .result {
      margin-top: 6px;
      font: 13px/1.5 var(--mono);
      overflow-wrap: anywhere;
    }
    .result {
      align-items: baseline;
      margin-top: 3px;
    }
    .result svg {
      align-self: flex-start;
      margin-top: 2px;
      color: var(--muted);
    }
  }
  .operation {
    .confirm-actions();
    padding-top: 0;
    .check-field {
      margin: 0 auto 0 0;
    }
    .cancel-btn {
      .secondary();
      min-height: 35px;
    }
    .save-btn {
      .primary();
      min-height: 35px;
      padding-inline: 16px;
    }
  }

  .sample-btn {
    .action();
    min-height: 28px;
    padding: 4px 8px;
    color: var(--muted);
  }
}
</style>
