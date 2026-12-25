<template>
  <aside
    class="view--side-bar"
    data-tips="right"
    :class="{ 'is-compact': isCompact }"
  >
    <header class="heading">
      <div
        v-if="!isCompact"
        class="brand"
      >
        <img
          :src="logo"
          class="logo"
          width="25"
          height="25"
          alt=""
        />
        <span class="name">WAVELOCK</span>
      </div>
      <button
        class="fold-btn"
        :aria-label="isCompact ? '展开侧栏' : '收起侧栏'"
        :data-tip="isCompact ? '展开侧栏' : '收起侧栏'"
        :aria-expanded="!isCompact"
        @click="emit('toggle')"
      >
        <PanelLeft :size="17" />
      </button>
    </header>
    <div class="content">
      <nav
        class="tab-nav"
        aria-label="工作台"
      >
        <button
          v-for="item in tabs"
          :key="item.key"
          class="nav-btn"
          :class="{ 'is-active': tab === item.key }"
          :aria-pressed="tab === item.key"
          :aria-label="item.label"
          :data-tip="isCompact ? item.label : ''"
          @click="selectTab(item.key)"
        >
          <component
            :is="item.icon"
            :size="17"
          />
          <span v-if="!isCompact">{{ item.label }}</span>
          <span
            v-if="!isCompact && item.key === 'rules' && rules.length"
            class="count"
          >
            {{ rules.length }}
          </span>
        </button>
        <button
          v-if="state"
          class="nav-btn browser-btn"
          :class="{ 'is-running': state.managed }"
          aria-label="浏览器"
          :disabled="isBusy"
          :data-tip="
            state.managed
              ? '回到浏览器窗口'
              : '打开 Chrome / Edge，使用当前代理规则，可多标签页、登录态保留，Agent 可直接操作'
          "
          @click="run({ kind: 'managed', action: state.managed ? 'show' : 'open' })"
        >
          <Globe :size="17" />
          <span v-if="!isCompact">浏览器</span>
          <span
            v-if="!isCompact && state.managed"
            class="count"
          >
            {{ state.managed.pages }} 个标签页
          </span>
        </button>
      </nav>
      <div
        id="request-filters"
        v-show="tab === 'network' && !isCompact"
      />
    </div>
    <footer class="footer">
      <button
        v-if="state?.https.preview"
        class="nav-btn"
        aria-label="打开项目"
        :data-tip="'打开本地项目 · ' + state.https.preview.url"
        @click="run({ kind: 'openProject' })"
      >
        <ArrowUpRight :size="17" />
        <span v-if="!isCompact">打开项目</span>
      </button>
      <button
        v-if="state"
        class="nav-btn switch-btn"
        role="switch"
        aria-label="系统代理"
        :aria-checked="isSystem"
        :disabled="isBusy"
        :data-tip="systemTip"
        @click="toggleSystem"
      >
        <template v-if="!isCompact">
          <Monitor :size="17" />
          <span>系统代理</span>
        </template>
        <span
          v-else
          class="compact-label"
          aria-hidden="true"
        >
          系统
        </span>
        <span
          class="track"
          :class="{ 'is-on': isSystem }"
        />
      </button>
      <button
        v-if="state"
        class="nav-btn switch-btn"
        role="switch"
        aria-label="允许 HTTPS"
        :aria-checked="isAllowed"
        :disabled="isBusy"
        :data-tip="httpsTip"
        @click="toggle"
      >
        <template v-if="!isCompact">
          <ShieldCheck :size="17" />
          <span>允许 HTTPS</span>
        </template>
        <span
          v-else
          class="compact-label"
          aria-hidden="true"
        >
          HTTPS
        </span>
        <span
          class="track"
          :class="{ 'is-on': isAllowed }"
        />
      </button>
      <button
        class="nav-btn"
        aria-label="HTTPS 范围"
        :data-tip="isCompact ? 'HTTPS 范围' : '跟随代理规则、指定站点或接入本地项目'"
        :disabled="isBusy"
        @click="openSites()"
      >
        <ListFilter :size="17" />
        <span v-if="!isCompact">HTTPS 范围</span>
        <span
          v-if="!isCompact && state?.https.activeSites.length"
          class="count"
        >
          {{ state.https.activeSites.length }}
        </span>
      </button>
      <button
        class="nav-btn agent-btn"
        :class="{ 'is-connected': agentMode && agentMode !== 'off' }"
        aria-label="Agent 接入"
        :data-tip="
          'Agent 接入 · MCP · ' + (agentMode === 'write' ? '可操作' : agentMode === 'read' ? '只读' : '关闭')
        "
        @click="emit('agent')"
      >
        <Bot :size="17" />
        <span v-if="!isCompact">Agent 接入</span>
        <span
          v-if="!isCompact"
          class="count"
        >
          {{ agentMode === 'write' ? '可操作' : agentMode === 'read' ? '只读' : '已关闭' }}
        </span>
      </button>
      <button
        class="nav-btn"
        aria-label="代理设置"
        :data-tip="isCompact ? '代理设置' : ''"
        :disabled="isBusy"
        @click="isSettingsOpen = true"
      >
        <Settings2 :size="17" />
        <span v-if="!isCompact">代理设置</span>
      </button>
      <button
        class="nav-btn"
        aria-label="使用说明"
        :data-tip="isCompact ? '使用说明' : ''"
        @click="emit('guide')"
      >
        <CircleHelp :size="17" />
        <span v-if="!isCompact">使用说明</span>
      </button>
    </footer>
  </aside>
</template>
<script lang="ts" setup>
/** 规则与网络是两个常驻页面。侧栏底部管理全局开关和接入方式。 */
import { computed } from 'vue'
import {
  Activity,
  ArrowUpRight,
  Bot,
  CircleHelp,
  Globe,
  ListFilter,
  Monitor,
  PanelLeft,
  SlidersHorizontal,
  Settings2,
  ShieldCheck
} from 'lucide-vue-next'
import type { AccessMode } from '@/module/mcp'
import logo from '@/assets/image/logo--wave.svg'
import { useSystemProxy } from '@/renderer/hook/use-system-proxy'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'

defineProps<{ isCompact: boolean; agentMode?: AccessMode }>()
const emit = defineEmits<{ toggle: []; guide: []; agent: [] }>()
const { state, tab, selectTab, rules, run, isBusy, isSettingsOpen } = workbench
const { isSystem, systemTip, toggleSystem } = useSystemProxy()
const { toggle, isAllowed, isStandby, openSites } = useHttps()
const httpsTip = computed(() => {
  const https = state.value?.https
  if (isStandby.value) return '允许 HTTPS · 启动代理后恢复'
  if (!https?.isEnabled) return '允许 HTTPS · 首次开启安装根证书，之后记住开关和调试范围'
  return (
    (https.followsRules ? '跟随代理规则' : '仅手动指定') + ' · 已选 ' + https.activeSites.length + ' 个站点'
  )
})
const tabs = [
  { key: 'rules', label: '代理规则', icon: SlidersHorizontal },
  { key: 'network', label: '网络请求', icon: Activity }
] as const
</script>
<style lang="less" scoped>
.view--side-bar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: clamp(188px, 16vw, 238px);
  border-right: var(--hairline);
  background: var(--rail);
  user-select: none;

  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    height: 56px;
    padding: 0 11px 0 18px;
    -webkit-app-region: drag;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 9px;

    .name {
      font: 650 14px/1 var(--body);
      letter-spacing: 0.24px;
    }
  }

  .fold-btn {
    .icon-btn();
    -webkit-app-region: no-drag;
  }

  .content {
    flex: 1;
    min-height: 0;
    padding: 9px 10px;
    overflow: auto;
  }

  .tab-nav {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .nav-btn {
    .action();
    justify-content: flex-start;
    gap: 10px;
    width: 100%;
    min-height: 36px;
    padding-inline: 11px;
    font-size: 14px;
    font-weight: 400;

    &.is-active {
      background: var(--selected);
      font-weight: 500;
      color: var(--ink);
    }

    .count {
      margin-left: auto;
      font-size: 12px;
      color: var(--muted);
    }
  }

  .browser-btn.is-running {
    .count,
    svg {
      color: var(--recording);
    }
  }

  .agent-btn.is-connected {
    .count,
    svg {
      color: var(--recording);
    }
  }

  .track {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    margin-left: auto;
    width: 33px;
    height: 20px;
    padding: 3px;
    border-radius: 14px;
    background: #bcbcbc;
    transition: background var(--speed);
    &::after {
      content: '';
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--paper);
      box-shadow: var(--segment-shadow);
      transition: transform var(--speed);
    }
    &.is-on {
      background: var(--ink);
      &::after {
        transform: translateX(13px);
      }
    }
  }

  .footer {
    margin: 0 10px;
    border-top: var(--hairline);
    padding: 9px 0 13px;
    display: grid;
    gap: 2px;
  }

  &.is-compact {
    width: 56px;

    .heading,
    .nav-btn {
      justify-content: center;
      padding-inline: 0;
    }

    .switch-btn {
      flex-direction: column;
      gap: 4px;
      padding: 6px 0;
      .compact-label {
        font: 600 10px/1 var(--body);
        color: var(--muted);
      }
    }

    .track {
      margin-left: 0;
    }
  }
}
</style>
