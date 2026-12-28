<template>
  <section
    v-if="state"
    class="view--certificate-control"
  >
    <div class="row">
      <h3 class="heading">
        <ShieldCheck :size="17" />
        {{ certificate.name }}
      </h3>
      <span
        class="status"
        :class="{ 'is-active': certificate.isTrusted && !isExpired }"
      >
        {{ status }}
      </span>
    </div>
    <p class="note">当前系统用户 · {{ date }} 到期</p>
    <p
      v-if="notice"
      class="notice"
    >
      {{ notice }}
    </p>
    <div class="actions">
      <button
        v-if="canReplace"
        class="primary-btn"
        :disabled="isBusy"
        @click="confirm = 'replace'"
      >
        更换根证书
      </button>
      <button
        v-else-if="!certificate.isTrusted && !isExpired && !state.https.isEnabled"
        class="primary-btn"
        :disabled="isBusy"
        @click="clientTrust ? useClient() : install()"
      >
        <ShieldCheck :size="16" />
        {{ stage || (clientTrust ? '开启 HTTPS' : '安装并继续') }}
      </button>
      <button
        v-else-if="!state.https.isEnabled && !isExpired && !certificate.isLegacy && certificate.isTrusted"
        class="primary-btn"
        :disabled="isBusy"
        @click="applyScope"
      >
        <ShieldCheck :size="16" />
        {{ stage || '开启 HTTPS' }}
      </button>
      <button
        class="text-btn"
        :disabled="isBusy"
        @click="runHttps({ kind: 'checkCertificate' })"
      >
        <RefreshCw :size="14" />
        重新检测
      </button>
    </div>
    <details
      v-if="!certificate.isTrusted && !state.https.isEnabled && !isExpired && !canReplace"
      class="separate"
      :open="clientTrust"
    >
      <summary class="form--summary">使用独立证书库的软件</summary>
      <label class="choice">
        <input
          v-model="clientTrust"
          class="form--checkbox"
          type="checkbox"
          :disabled="isBusy"
        />
        我已在该软件里单独信任这张证书
      </label>
    </details>
    <div class="manage">
      <button
        class="copy-btn"
        aria-label="复制证书指纹"
        @click="copy(certificate.fingerprint, '已复制 SHA-256 指纹')"
      >
        <code class="fingerprint">SHA-256　{{ certificate.fingerprint }}</code>
        <Copy :size="14" />
      </button>
      <div class="actions">
        <button
          class="secondary-btn"
          :disabled="isBusy"
          @click="runHttps({ kind: 'showCertificate' })"
        >
          <FileKey2 :size="15" />
          打开证书
        </button>
        <button
          class="text-btn"
          :disabled="isBusy"
          @click="exportKind = 'certificate'"
        >
          <Download :size="15" />
          导出公开证书
        </button>
        <Tooltip
          label="手动安装说明"
          :text="
            isMac
              ? '在钥匙串访问里把证书拖进「登录」钥匙串，双击它，在「信任」里把 SSL 设为「始终信任」。完成后点「重新检测」。'
              : '打开证书，核对名称和指纹，选「安装证书 → 当前用户 → 将所有的证书都放入下列存储 → 受信任的根证书颁发机构」。安装后点「重新检测」。'
          "
        />
        <button
          v-if="!state.https.isEnabled && certificate.isTrusted"
          class="text-btn remove-btn"
          :disabled="isBusy"
          @click="confirm = 'trust'"
        >
          移除信任
        </button>
        <button
          v-else-if="!state.https.isEnabled && certificate.isTrusted === false"
          class="text-btn remove-btn"
          :disabled="isBusy"
          @click="confirm = 'delete'"
        >
          删除本机证书
        </button>
      </div>
      <button
        class="text-btn manager"
        :disabled="isBusy"
        @click="runHttps({ kind: 'showCertificateManager' })"
      >
        {{ isMac ? '打开钥匙串访问' : '打开用户证书管理器' }}
        <ExternalLink :size="13" />
      </button>
    </div>
    <ConfirmDialog
      v-if="confirm === 'trust'"
      title="移除证书信任？"
      action="确认移除"
      :is-busy="isBusy"
      @close="confirm = null"
      @confirm="removeTrust"
    >
      将从当前系统用户的受信任根证书库中移除
      {{ certificate.name }}。本机密钥和其他软件里的证书不受影响。
    </ConfirmDialog>
    <ConfirmDialog
      v-if="confirm === 'replace'"
      title="更换根证书？"
      action="确认更换"
      :is-busy="isBusy"
      @close="confirm = null"
      @confirm="replaceRoot"
    >
      将替换旧证书和密钥。{{
        isExpired ? '过期的站点记录会一并清除。' : '最近使用的站点会保留。'
      }}如果有软件单独信任过旧证书，请先在那里移除。新根证书只需安装一次。
    </ConfirmDialog>
    <ConfirmDialog
      v-if="confirm === 'delete'"
      title="删除本机证书？"
      action="确认删除"
      :is-busy="isBusy"
      @close="confirm = null"
      @confirm="remove"
    >
      将删除 {{ certificate.name }}、本地加密密钥和站点记录。如果有软件单独信任过它，请先在那里移除。
    </ConfirmDialog>
  </section>
</template>
<script lang="ts" setup>
/** 根证书由本机用户管理。撤销信任、删除材料和更换旧版证书均需明确确认。 */
import { computed, ref } from 'vue'
import { Copy, Download, ExternalLink, FileKey2, RefreshCw, ShieldCheck } from 'lucide-vue-next'
import type { CertificateInfo } from '@/module/https'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { copy } from '@/renderer/tool/copy'
import { isMac } from '@/renderer/tool/platform'

const { certificate } = defineProps<{ certificate: CertificateInfo }>()
const { state, isBusy, runHttps, exportKind } = workbench
const { stage, install, useClient, hasClientTrust, clearRoot, applyScope } = useHttps()
const clientTrust = ref(hasClientTrust.value)
const confirm = ref<'trust' | 'delete' | 'replace' | null>(null)
const date = computed(() => new Date(certificate.expiresAt).toLocaleDateString('zh-CN'))
const isExpired = computed(() => Date.now() >= certificate.expiresAt)
const canReplace = computed(
  () =>
    (certificate.isLegacy || isExpired.value) &&
    !state.value?.https.isEnabled &&
    certificate.isTrusted === false
)
const status = computed(() => {
  if (isExpired.value) return '证书已过期'
  if (certificate.isTrusted === null) return '无法确认系统信任状态'
  return certificate.isTrusted ? '系统已信任' : '系统未信任'
})
const notice = computed(() => {
  if (isExpired.value || certificate.isLegacy) {
    const reason = isExpired.value ? '根证书已到期。' : '旧版根证书只支持原来的站点。添加新站点需更换一次。'
    if (state.value?.https.isEnabled) return reason + '请先关闭侧栏的「允许 HTTPS」。'
    if (certificate.isTrusted === null) return reason + '请先重新检测信任状态。'
    if (certificate.isTrusted) return reason + '请先移除旧证书的信任，再更换根证书。'
    return reason + '新根证书只需安装一次。'
  }
  if (state.value?.https.isEnabled) return '如需移除信任或删除证书，请先关闭侧栏的「允许 HTTPS」。'
  if (!certificate.isTrusted && !clientTrust.value)
    return '安装后，使用系统证书库的其他软件也会信任这张根证书。系统弹出提示时，请核对上方名称。'
  return ''
})
const removeTrust = async () => {
  await runHttps({ kind: 'removeTrust', fingerprint: certificate.fingerprint })
  confirm.value = null
}
const replaceRoot = async () => {
  if (await runHttps({ kind: 'replaceRoot', fingerprint: certificate.fingerprint })) {
    clearRoot()
    clientTrust.value = false
  }
  confirm.value = null
}
const remove = async () => {
  if (await runHttps({ kind: 'removeCertificate', fingerprint: certificate.fingerprint })) clearRoot()
  confirm.value = null
}
</script>
<style lang="less" scoped>
.view--certificate-control {
  .row,
  .choice,
  .actions,
  .heading {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .row {
    justify-content: space-between;
  }
  .heading {
    font: 600 14px/22px var(--body);
  }
  .status,
  .note,
  .separate {
    font: 13px/1.7 var(--body);
    color: var(--muted);
  }
  .status.is-active {
    color: var(--recording);
  }
  .note {
    margin-top: 6px;
  }
  .notice {
    padding: 12px 14px;
    margin: 16px 0 0;
    border-radius: 6px;
    background: var(--soft);
    font: 13px/1.7 var(--body);
    overflow-wrap: anywhere;
  }
  .actions {
    flex-wrap: wrap;
    margin-top: 12px;
  }
  .primary-btn {
    .primary();
    min-height: 36px;
    padding-inline: 15px;
  }
  .secondary-btn {
    .secondary();
    min-height: 34px;
  }
  .text-btn {
    .action();
  }
  .separate {
    margin-top: 14px;
    .choice {
      margin-top: 8px;
    }
  }
  .choice {
    color: var(--text);
    cursor: pointer;
  }
  .manage {
    padding: 12px 0 0;
    margin-top: 16px;
    border-top: var(--hairline);
  }
  .copy-btn {
    .action();
    max-width: 100%;
    padding: 3px 6px;
    margin-left: -6px;
    text-align: left;
    white-space: normal;
    .fingerprint {
      overflow-wrap: anywhere;
      font: 12px/1.55 var(--mono);
      color: var(--muted);
    }
  }
  .manager {
    margin: 6px 0 -4px -10px;
    font-size: 12px;
    color: var(--muted);
  }
  .remove-btn {
    color: var(--danger);
    margin-left: auto;
  }
}
</style>
