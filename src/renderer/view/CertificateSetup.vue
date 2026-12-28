<template>
  <section class="view--certificate-setup">
    <template v-if="state?.https.isDamaged">
      <h2 class="section-title">恢复 HTTPS</h2>
      <p class="note">
        请先用当初生成证书的系统用户打开试试。如果要重新开始，请先在系统的证书管理工具里移除之前安装的
        WAVELOCK 证书。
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
          {{ isMac ? '打开钥匙串访问' : '打开用户证书管理器' }}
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
      <p class="heading">只需安装一次，所有项目共用。</p>
      <p class="note">证书只安装给当前系统用户，其他使用系统证书库的软件也会信任它。</p>
      <p class="note">
        {{
          isMac
            ? '系统会要求输入这台电脑的登录密码，确认后才会安装。'
            : '系统弹出提示时，请核对证书名称以 WAVELOCK Dev 开头。'
        }}
      </p>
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
/** 这里仅管理电脑上的根证书。安装前说明信任范围，由用户确认后调用系统。 */
import { ref } from 'vue'
import { ShieldCheck } from 'lucide-vue-next'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { isMac } from '@/renderer/tool/platform'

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
    border-radius: 8px;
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
