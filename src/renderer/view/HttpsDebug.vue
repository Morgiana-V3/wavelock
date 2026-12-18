<template>
  <Dialog
    v-if="state"
    :title="title"
    :is-wide="Boolean(state.https.certificate || panel === 'sites')"
    @close="close"
  >
    <template
      v-if="panel === 'sites' && !isRetrying"
      #tools
    >
      <button
        class="certificate-btn"
        :disabled="isBusy"
        @click="manage"
      >
        <FileKey2 :size="15" />
        管理证书
      </button>
    </template>
    <div class="view--https-debug">
      <p
        v-if="state.https.warning && !isRetrying"
        role="alert"
        class="warning"
      >
        {{ state.https.warning }}
      </p>
      <template v-if="portError && isRetrying">
        <p
          class="warning"
          role="alert"
        >
          {{ portError }}
        </p>
        <button
          class="primary-btn"
          :disabled="isBusy"
          @click="retry"
        >
          自动选端口并继续
        </button>
      </template>
      <SiteScope v-else-if="panel === 'sites'" />
      <CertificateControl
        v-else-if="state.https.certificate"
        :certificate="state.https.certificate"
      />
      <CertificateSetup v-else />
      <p
        v-if="httpsError"
        ref="error"
        class="warning"
        role="alert"
      >
        {{ httpsError }}
      </p>
    </div>
  </Dialog>
</template>
<script lang="ts" setup>
/** 所有页面复用此对话框，将当前用户的根证书与单次调试范围分开。 */
import { computed, ref, watch } from 'vue'
import { FileKey2 } from 'lucide-vue-next'
import Dialog from '@/renderer/component/Dialog.vue'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import SiteScope from './SiteScope.vue'
import CertificateSetup from './CertificateSetup.vue'
import CertificateControl from './CertificateControl.vue'

const { state, httpsError, portError, isBusy } = workbench
const { close, panel, retry, isRetrying, manage } = useHttps()
const error = ref<HTMLElement>()
const title = computed(() => {
  if (portError.value && isRetrying.value) return '代理端口不可用'
  if (panel.value === 'sites') return 'HTTPS 范围'
  if (state.value?.https.isDamaged) return '管理证书'
  return state.value?.https.certificate ? '管理证书' : '安装调试根证书'
})
watch(
  httpsError,
  (message) => {
    if (message) error.value?.scrollIntoView({ block: 'nearest' })
  },
  { flush: 'post' }
)
</script>
<style lang="less" scoped>
.certificate-btn {
  .action();
  padding-inline: 8px;
  color: var(--muted);
}
.view--https-debug {
  .primary-btn {
    .primary();
    margin-top: 18px;
  }

  .warning {
    color: var(--danger);
    font: 13px/1.65 var(--body);
    margin-top: 12px;
    overflow-wrap: anywhere;
  }
}
</style>
