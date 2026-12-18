<template>
  <section class="view--site-scope">
    <div class="follow">
      <div class="row">
        <label class="choice">
          <input
            v-model="followRules"
            class="form--checkbox"
            type="checkbox"
            :disabled="isBusy"
            @change="httpsError = ''"
          />
          跟随代理规则
        </label>
        <Tooltip
          label="跟随规则说明"
          text="启用、停用或切换规则时同步 HTTPS 范围。仅使用明确的来源域名，排除通配符、HTTP 专用规则和忽略规则。"
        />
        <span class="count">{{ parsed.sites.length }} / {{ httpsLimit.sites }} 个站点</span>
      </div>
      <details
        v-if="followRules && fromRules.length"
        class="rule-sites"
      >
        <summary class="form--summary">来自当前环境的 {{ fromRules.length }} 个站点</summary>
        <ul class="list">
          <li
            v-for="site in fromRules"
            :key="site"
            class="item"
          >
            {{ site }}
          </li>
        </ul>
      </details>
    </div>
    <div
      v-if="preview"
      class="project"
    >
      <button
        class="address-btn"
        :data-tip="preview.url"
        @click="run({ kind: 'openProject' })"
      >
        <LockKeyhole :size="15" />
        <span class="value">{{ preview.url }}</span>
      </button>
      <button
        class="text-btn"
        aria-label="复制 HTTPS 入口地址"
        data-tip="复制 HTTPS 入口地址"
        @click="copy(preview.origin, '已复制 HTTPS 入口地址')"
      >
        <Copy :size="14" />
      </button>
      <button
        class="text-btn"
        @click="run({ kind: 'openProject' })"
      >
        打开项目
        <ArrowUpRight :size="15" />
      </button>
    </div>
    <div
      v-if="state?.https.activeSites.includes(checkSite)"
      class="project"
    >
      <button
        class="address-btn"
        aria-label="复制自检地址"
        data-tip="复制后在接入代理的浏览器中打开"
        @click="copy(checkSite + '/api/status', '已复制自检地址')"
      >
        <FlaskConical :size="15" />
        <span class="value">{{ checkSite }}/api/status</span>
        <Copy :size="14" />
      </button>
    </div>
    <div class="row">
      <h2 class="section-title">
        {{ followRules ? '额外站点或本地项目' : '站点或本地项目' }}
        <Tooltip
          label="调试站点说明"
          :text="
            '每行一个地址，最多 ' +
            httpsLimit.sites +
            ' 个。只处理所选域名和端口下的 HTTPS 请求。请仅调试你有权访问和修改的流量。'
          "
        />
      </h2>
      <button
        class="text-btn"
        :disabled="isBusy || parsed.sites.includes(checkSite) || atLimit"
        @click="add([checkSite])"
      >
        <FlaskConical :size="15" />
        填入自检站点
      </button>
    </div>
    <textarea
      v-model="scopeDraft"
      class="sites"
      aria-label="HTTPS 调试站点"
      :aria-invalid="Boolean(parsed.error)"
      :placeholder="placeholder"
      :disabled="isBusy"
      rows="3"
      spellcheck="false"
      @input="httpsError = ''"
    ></textarea>
    <p
      v-if="parsed.error"
      class="error"
      role="alert"
    >
      {{ parsed.error }}
    </p>
    <div
      v-if="!atLimit && (suggestions.length || ruleSites.length)"
      class="suggestions"
    >
      <button
        v-if="ruleSites.length && ruleSites.length <= remaining"
        class="suggestion rule-btn"
        :disabled="isBusy"
        aria-label="填入规则域名"
        data-tip="从当前环境已启用的规则中填入具体域名，确认范围后生效"
        @click="add(ruleSites)"
      >
        <SlidersHorizontal :size="13" />
        填入规则域名 · {{ ruleSites.length }}
      </button>
      <span
        v-else
        class="label"
      >
        快速添加
      </span>
      <button
        v-for="site in suggestions"
        :key="site"
        class="suggestion"
        :data-tip="site"
        :disabled="isBusy"
        @click="add([site])"
      >
        <Plus :size="13" />
        <span class="site-name">{{ site.slice(8) }}</span>
      </button>
    </div>

    <div class="buttons">
      <button
        v-if="scopeDraft || followRules"
        class="text-btn"
        :disabled="isBusy"
        @click="clear"
      >
        清空范围
      </button>
      <button
        class="primary-btn"
        :disabled="isBusy || (!state?.https.isEnabled && !parsed.sites.length) || Boolean(parsed.error)"
        @click="applyScope"
      >
        {{ stage || (state?.https.isEnabled ? '应用范围' : '开启 HTTPS') }}
        <ArrowRight :size="15" />
      </button>
    </div>
  </section>
</template>
<script lang="ts" setup>
/** 只在提交后改变调试范围。最近调试的来源和启用中的代理规则均可快速填入。 */
import { computed } from 'vue'
import {
  ArrowRight,
  ArrowUpRight,
  Copy,
  FlaskConical,
  LockKeyhole,
  Plus,
  SlidersHorizontal
} from 'lucide-vue-next'
import { checkSite, httpsLimit, localSite } from '@/module/https'
import { copy } from '@/renderer/tool/copy'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'

const { state, run, httpsError, isBusy } = workbench
const placeholder = 'localhost:5173\nhttps://api.dev.test'
const { scope: parsed, scopeDraft, stage, applyScope, followRules, ruleSites: fromRules } = useHttps()
const preview = computed(() => state.value?.https.preview)
const remaining = computed(() => httpsLimit.sites - parsed.value.sites.length)
const atLimit = computed(() => remaining.value <= 0)
const ruleSites = computed(() =>
  fromRules.value.filter((site) => site !== checkSite && !parsed.value.sites.includes(site))
)
const suggestions = computed(() => {
  const recent = state.value?.https.certificate?.sites ?? []
  const values = new Set([...ruleSites.value, ...recent.slice().reverse()])
  return [...values]
    .filter((site) => {
      if (site === checkSite || parsed.value.sites.includes(site)) return false
      return site !== localSite || ruleSites.value.includes(site)
    })
    .slice(0, 6)
})
const clear = () => {
  httpsError.value = ''
  scopeDraft.value = ''
  followRules.value = false
}
const add = (sites: string[]) => {
  httpsError.value = ''
  scopeDraft.value = [scopeDraft.value.trim(), ...sites].filter(Boolean).join('\n')
}
</script>
<style lang="less" scoped>
.view--site-scope {
  .follow {
    padding-bottom: 14px;
    margin-bottom: 16px;
    border-bottom: var(--hairline);
    .row {
      justify-content: flex-start;
      gap: 4px;
    }
    .choice {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 500;
      cursor: pointer;
    }
    .count {
      margin-left: auto;
      font-size: 12px;
      color: var(--muted);
    }
  }
  .rule-sites {
    margin-top: 10px;
    font-size: 13px;
    color: var(--muted);
  }
  .list {
    max-height: 120px;
    padding: 8px 0 0 22px;
    overflow: auto;
    list-style: none;
  }
  .item {
    font: 12px/20px var(--mono);
    overflow-wrap: anywhere;
  }
  .project {
    display: flex;
    align-items: center;
    gap: 3px;
    padding: 6px;
    margin-bottom: 14px;
    border-radius: 9px;
    background: var(--rail);
  }
  .address-btn {
    .action();
    justify-content: flex-start;
    flex: 1;
    min-width: 0;
  }
  .value {
    .ellipsis();
    font: 13px/20px var(--mono);
  }
  .buttons {
    .confirm-actions();
  }
  .row,
  .suggestions {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .row {
    justify-content: space-between;
  }
  .section-title {
    display: flex;
    align-items: center;
    gap: 4px;
    font: 600 15px/24px var(--body);
  }
  .primary-btn {
    .primary();
    min-height: 36px;
    padding-inline: 17px;
  }
  .text-btn {
    .action();
  }
  .sites {
    .input-box();
    display: block;
    min-height: 86px;
    max-height: 240px;
    padding: 12px 14px;
    margin: 10px 0 7px;
    resize: vertical;
    font: 14px/23px var(--mono);
  }
  .suggestions {
    flex-wrap: wrap;
    gap: 6px;
    margin-top: 12px;
  }
  .suggestion {
    .secondary();
    max-width: 250px;
    min-height: 27px;
    padding: 3px 9px;
    border-radius: 16px;
    font: 12px/19px var(--mono);
    .site-name {
      .ellipsis();
    }
  }
  .label,
  .error {
    font: 13px/1.7 var(--body);
    color: var(--muted);
  }
  .label {
    flex-shrink: 0;
    margin-right: 4px;
  }
  .error {
    color: var(--danger);
  }
  .rule-btn {
    font-family: var(--body);
  }
}
</style>
