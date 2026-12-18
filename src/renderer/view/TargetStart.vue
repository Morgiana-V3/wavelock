<template>
  <Dialog
    :title="isMobile ? '手机调试' : '独立窗口'"
    :hint="
      isMobile
        ? '先打开本地网页，再开启共享并扫码。只记录该网页的同源 HTTP 请求。'
        : '直接打开网页，不需要本机代理。默认记录同源和命中规则的请求，按 F12 打开开发者工具。'
    "
    @close="emit('close')"
  >
    <form
      class="view--target-start"
      novalidate
      @submit.prevent="start"
    >
      <input
        ref="field"
        v-model="address"
        class="address-input"
        aria-label="目标网址"
        :placeholder="isMobile ? '本地网页，如 http://localhost:5173' : '输入网址，如 localhost:5173'"
        autocomplete="off"
        spellcheck="false"
        :maxlength="limit.urlChars"
        :aria-invalid="!!error"
        :aria-describedby="error ? 'address-error' : undefined"
        @input="error = ''"
      />
      <p
        v-if="error"
        id="address-error"
        class="error-tip"
        role="alert"
      >
        {{ error }}
      </p>
      <section
        v-if="recent.length"
        class="recent"
      >
        <div class="heading">
          <h3>最近站点</h3>
          <button
            type="button"
            class="forget-btn"
            @click="run({ kind: 'forget' })"
          >
            清空
          </button>
        </div>
        <button
          v-for="origin in recent"
          :key="origin"
          class="site-btn"
          type="button"
          :data-tip="origin"
          @click="fill(origin)"
        >
          <History :size="14" />
          <span class="site">{{ origin }}</span>
        </button>
      </section>
      <div class="actions">
        <button
          type="button"
          class="demo-btn"
          :disabled="isBusy"
          @click="demo"
        >
          <FlaskConical :size="15" />
          试试本地示例
        </button>
        <button
          type="submit"
          class="start-btn"
          :disabled="isBusy"
        >
          {{ isMobile ? '打开本地网页' : '打开窗口' }}
          <ArrowUpRight :size="15" />
        </button>
      </div>
    </form>
  </Dialog>
</template>
<script lang="ts" setup>
/** 只在用户选择独立窗口或共享网页后才收集目标地址。 */
import { computed, onMounted, ref } from 'vue'
import { ArrowUpRight, FlaskConical, History } from 'lucide-vue-next'
import { limit } from '@/config/limit'
import Dialog from '@/renderer/component/Dialog.vue'
import { workbench } from '@/renderer/store/workbench'
import { isLoopback, parseAddress } from '@/tool/address'

const { isMobile } = defineProps<{ isMobile: boolean }>()
const emit = defineEmits<{ close: [] }>()
const { state, isBusy, run } = workbench
const address = ref('')
const field = ref<HTMLInputElement>()
const error = ref('')
const recent = computed(() =>
  (state.value?.recent ?? []).filter((origin) => !isMobile || isLoopback(new URL(origin)))
)
const fill = (value: string) => {
  address.value = value
  error.value = ''
  field.value?.focus()
}
const demo = async () => {
  await run({ kind: 'demo' })
}
const start = async () => {
  const url = parseAddress(address.value)
  if (!url || (isMobile && !isLoopback(url))) {
    error.value = isMobile
      ? '请输入本地网页地址，例如 http://localhost:5173'
      : '请输入有效的 HTTP 或 HTTPS 网址。'
    field.value?.focus()
    return
  }
  await run({ kind: 'start', url: url.href })
}
onMounted(() => field.value?.focus())
</script>
<style lang="less" scoped>
.view--target-start {
  .address-input {
    .input-box();
  }
  .error-tip {
    margin-top: 8px;
    font-size: 13px;
    color: var(--danger);
  }
  .recent {
    margin-top: 16px;
    .heading {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 6px;
      font-size: 12px;
      color: var(--muted);
    }
    h3 {
      font: inherit;
    }
    .forget-btn:hover {
      color: var(--ink);
    }
    .site-btn {
      .action();
      justify-content: flex-start;
      width: 100%;
      padding-inline: 6px;
    }
    .site {
      .ellipsis();
      font: 13px/20px var(--mono);
    }
  }
  .actions {
    .confirm-actions();
    justify-content: space-between;
  }
  .demo-btn {
    .action();
    color: var(--muted);
    padding-inline: 4px;
  }
  .start-btn {
    .primary();
  }
}
</style>
