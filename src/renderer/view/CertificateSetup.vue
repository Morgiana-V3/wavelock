<template>
  <section class="view--certificate-setup">
    <template v-if="state?.https.isDamaged">
      <h2 class="section-title">恢复 HTTPS 调试</h2>
      <p class="note">
        请先尝试在生成证书的原 Windows
        用户下打开。若要重新开始，请先从用户证书管理器和调试客户端移除自己之前安装的 WAVELOCK 调试证书。
      </p>
      <div class="info">
        <label class="confirmation">
          <input
            v-model="canArchive"
            class="form--checkbox"
            type="checkbox"
          />
          我已检查旧证书，可以备份无法读取的文件并重新开始
        </label>
      </div>
      <div class="buttons">
        <button
          class="text-btn"
          :disabled="isBusy"
          @click="runHttps({ kind: 'showCertificateManager' })"
        >
          打开用户证书管理器
        </button>
        <button
          class="primary-btn"
          :disabled="isBusy || !canArchive"
          @click="runHttps({ kind: 'archiveDamagedCertificate' })"
        >
          备份并重新开始
        </button>
      </div>
    </template>
    <template v-else>
      <p class="heading">当前 Windows 用户安装一次，所有调试项目共用。</p>
      <p class="note">使用该证书库的其他应用也可能信任这张根证书。</p>
      <p class="note">如有系统提示，请核对证书名称以 WAVELOCK Dev 开头。</p>
      <div class="buttons">
        <button
          class="text-btn"
          :disabled="isBusy"
          @click="create"
        >
          仅生成证书
        </button>
        <button
          class="primary-btn"
          :disabled="isBusy"
          @click="install"
        >
          <ShieldCheck :size="16" />
          {{ stage || '安装并继续' }}
        </button>
      </div>
    </template>
  </section>
</template>
<script lang="ts" setup>
/** 这里仅管理电脑上的根证书。安装前说明信任范围，由用户确认后调用 Windows。 */
import { ref } from 'vue'
import { ShieldCheck } from 'lucide-vue-next'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'

const { state, runHttps, isBusy } = workbench
const { create, install, stage } = useHttps()
const canArchive = ref(false)
</script>
<style lang="less" scoped>
.view--certificate-setup {
  .heading,
  .section-title {
    font: 500 14px/1.7 var(--body);
    color: var(--ink);
  }
  .buttons {
    .confirm-actions();
  }
  .primary-btn {
    .primary();
    min-height: 36px;
    padding-inline: 17px;
  }
  .text-btn {
    .action();
  }
  .note,
  .info {
    margin-top: 8px;
    font: 13px/1.7 var(--body);
    color: var(--muted);
  }
  .info {
    padding: 14px 16px;
    margin: 18px 0;
    border-radius: 11px;
    background: var(--soft);
    .confirmation {
      display: flex;
      align-items: center;
      gap: 8px;
      cursor: pointer;
    }
  }
}
</style>
