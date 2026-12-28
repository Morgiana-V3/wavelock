<template>
  <aside
    class="view--side-bar"
    data-tips="right"
    :class="{ 'is-compact': isCompact, 'is-mac': isMac }"
  >
    <header class="heading">
      <div
        v-if="!isCompact"
        class="brand"
      >
        <img
          :src="logo"
          class="logo"
          width="24"
          height="24"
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
          :aria-label="item.ariaLabel"
          :disabled="item.key === 'browser' && isBusy"
          :data-tip="tabTip(item)"
          @click="openTab(item.key)"
        >
          <component
            :is="item.icon"
            :size="17"
          />
          <span
            v-if="!isCompact"
            class="label"
          >
            {{ item.label }}
          </span>
          <span
            v-if="!isCompact && item.key === 'network' && isCapturing"
            class="pulse-dot"
            :class="{ 'is-paused': state?.isPaused }"
          />
          <span
            v-if="!isCompact && item.key === 'browser' && state?.managed"
            class="pulse-dot"
          />
          <span
            v-if="!isCompact && item.key === 'mobile' && state?.usb"
            class="pulse-dot"
          />
        </button>
      </nav>

      <div
        v-if="state"
        class="extra-nav"
      >
        <button
          class="nav-btn launch-btn"
          :class="{ 'is-alert': Boolean(state.proxy.pending) }"
          aria-label="网络工具"
          data-tip="构造请求、消息帧、元素检查、断点和 HAR"
          @click="emit('openTool', 'debug')"
        >
          <Wrench :size="16" />
          <span
            v-if="!isCompact"
            class="label"
          >
            网络工具
          </span>
          <span
            v-if="!isCompact && state.proxy.pending"
            class="badge is-error"
          >
            {{ state.proxy.pending }}
          </span>
        </button>

        <button
          v-if="state.https.preview"
          class="nav-btn launch-btn is-running"
          aria-label="打开项目"
          :data-tip="'用 HTTPS 打开本地项目 ·  ' + state.https.preview.url"
          @click="run({ kind: 'openProject' })"
        >
          <ArrowUpRight :size="16" />
          <span
            v-if="!isCompact"
            class="label"
          >
            打开本地项目
          </span>
        </button>
      </div>

      <OverrideBar :is-compact="isCompact" />
    </div>

    <footer class="footer">
      <div
        v-if="state"
        class="runtime"
      >
        <ProfilePanel :is-compact="isCompact" />
        <div class="https-row">
          <button
            class="nav-btn switch-btn"
            role="switch"
            aria-label="允许 HTTPS"
            :aria-checked="isAllowed"
            :disabled="isBusy"
            :data-tip="httpsTip"
            @click="httpsSwitch.flip"
          >
            <template v-if="!isCompact">
              <ShieldCheck
                :size="16"
                :class="{ 'is-on-icon': isAllowed }"
              />
              <span class="label">允许 HTTPS</span>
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
              :class="{ 'is-on': httpsSwitch.isOn.value, 'is-moving': httpsSwitch.isMoving.value }"
            />
          </button>
          <button
            class="scope-link"
            aria-label="HTTPS 范围"
            :data-tip="
              'HTTPS 范围' +
              (state.https.activeSites.length
                ? ' · 已选 ' + state.https.activeSites.length + ' 个站点'
                : '') +
              (isCompact ? '' : '\n选择要解密的站点，管理根证书')
            "
            :disabled="isBusy"
            @click="openSites()"
          >
            <span
              v-if="!isCompact && state.https.activeSites.length"
              class="count"
            >
              {{ state.https.activeSites.length }}
            </span>
            <ListFilter
              v-else
              :size="15"
            />
          </button>
        </div>
        <button
          class="nav-btn switch-btn"
          role="switch"
          aria-label="系统代理"
          :aria-checked="isSystem"
          :disabled="isBusy"
          :data-tip="systemTip"
          @click="systemSwitch.flip"
        >
          <template v-if="!isCompact">
            <Monitor
              :size="16"
              :class="{ 'is-on-icon': isSystem }"
            />
            <span class="label">系统代理</span>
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
            :class="{ 'is-on': systemSwitch.isOn.value, 'is-moving': systemSwitch.isMoving.value }"
          />
        </button>
      </div>

      <div class="utility-group">
        <button
          class="nav-btn agent-btn"
          :class="{ 'is-connected': agentMode && agentMode !== 'off' }"
          aria-label="Agent 接入"
          :data-tip="
            'Agent 接入 · MCP · ' +
            (agentMode === 'write' ? '可操作' : agentMode === 'read' ? '只读' : '关闭')
          "
          @click="emit('agent')"
        >
          <Bot :size="16" />
          <span
            v-if="!isCompact"
            class="label"
          >
            Agent 接入
          </span>
          <span
            v-if="!isCompact && agentMode && agentMode !== 'off'"
            class="badge is-live"
          >
            {{ agentMode === 'write' ? '可操作' : '只读' }}
          </span>
        </button>

        <div
          class="utility-bar"
          :class="{ 'is-stack': isCompact }"
        >
          <button
            class="util-btn"
            aria-label="代理设置"
            data-tip="代理端口和接入方式"
            :disabled="isBusy"
            @click="isSettingsOpen = true"
          >
            <Settings2 :size="16" />
            <span v-if="!isCompact">设置</span>
          </button>
          <button
            class="util-btn"
            :aria-label="theme === 'dark' ? '切换到亮色主题' : '切换到暗色主题'"
            :data-tip="(theme === 'dark' ? '亮色模式' : '暗色模式') + ' (Ctrl+Shift+L)'"
            @click="toggleTheme"
          >
            <Sun
              v-if="theme === 'dark'"
              :size="16"
            />
            <Moon
              v-else
              :size="16"
            />
          </button>
          <button
            class="util-btn"
            aria-label="使用说明"
            data-tip="使用说明和快捷键"
            @click="emit('guide')"
          >
            <CircleHelp :size="16" />
          </button>
        </div>
      </div>
    </footer>
  </aside>
</template>
<script lang="ts" setup>
/** 侧栏从上到下：工作区切换、临时规则、环境与代理开关、接入与设置。 */
import { computed } from 'vue'
import {
  Activity,
  ArrowUpRight,
  Bot,
  CircleHelp,
  Globe,
  ListFilter,
  Monitor,
  Moon,
  PanelLeft,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sun,
  Wrench
} from 'lucide-vue-next'
import type { AccessMode } from '@/module/mcp'
import logo from '@/assets/image/logo--wave.svg'
import { useSystemProxy } from '@/renderer/hook/use-system-proxy'
import { useHttps } from '@/renderer/hook/use-https'
import { useSwitch } from '@/renderer/hook/use-switch'
import { useTheme } from '@/renderer/hook/use-theme'
import { workbench } from '@/renderer/store/workbench'
import { isMac } from '@/renderer/tool/platform'
import OverrideBar from './OverrideBar.vue'
import ProfilePanel from './ProfilePanel.vue'

const { isCompact } = defineProps<{ isCompact: boolean; agentMode?: AccessMode }>()
const emit = defineEmits<{
  toggle: []
  guide: []
  agent: []
  openTool: [kind: 'debug']
}>()
const { state, tab, selectTab, run, isBusy, isSettingsOpen } = workbench
const { isSystem, systemTip, toggleSystem } = useSystemProxy()
const { toggle, isAllowed, isStandby, openSites } = useHttps()
const httpsSwitch = useSwitch(() => isAllowed.value, toggle)
const systemSwitch = useSwitch(() => isSystem.value, toggleSystem)
const { theme, toggleTheme } = useTheme()

const isCapturing = computed(() => Boolean(state.value?.proxy.isRunning))

const httpsTip = computed(() => {
  const https = state.value?.https
  if (isStandby.value) return '允许 HTTPS · 启动代理后自动恢复'
  if (!https?.isEnabled) return '允许 HTTPS · 解密所选站点，查看并修改 HTTPS 请求\n首次开启需要安装根证书'
  return (
    (https.followsRules ? '跟随代理规则' : '仅手动指定') + ' · 已选 ' + https.activeSites.length + ' 个站点'
  )
})

const tabs = [
  {
    key: 'rules',
    label: '代理规则',
    ariaLabel: '代理规则',
    icon: SlidersHorizontal,
    shortcut: 'Ctrl+1',
    tip: ''
  },
  { key: 'network', label: '网络抓取', ariaLabel: '网络抓取', icon: Activity, shortcut: 'Ctrl+2', tip: '' },
  {
    key: 'browser',
    label: '调试浏览器',
    ariaLabel: '调试浏览器',
    icon: Globe,
    shortcut: 'Ctrl+3',
    tip: '打开自动使用当前规则的浏览器，可以分离成窗口，或换成本机的 Chrome / Edge'
  },
  {
    key: 'mobile',
    label: '手机调试',
    ariaLabel: '手机调试',
    icon: Smartphone,
    shortcut: 'Ctrl+4',
    tip: '查看并操作 Android 手机画面，读取控制台和请求'
  }
] as const

const tabTip = (item: (typeof tabs)[number]) => {
  const tip = isCompact ? item.label + ' (' + item.shortcut + ')' : item.tip || item.shortcut
  const mocks = item.key === 'browser' ? state.value?.managed?.mocks : 0
  return mocks ? tip + '\n正在模拟 ' + mocks + ' 条接口' : tip
}

const openTab = (key: (typeof tabs)[number]['key']) => {
  selectTab(key)
  if (key === 'browser') {
    if (!state.value?.managed) {
      void run({ kind: 'managed', action: 'open', engine: 'embedded' })
    } else if (!state.value.managed.docked || state.value.managed.engine === 'external') {
      void run({ kind: 'managed', action: 'show' })
    }
  }
}
</script>
<style lang="less" scoped>
.view--side-bar {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  width: 212px;
  border-right: var(--hairline);
  background: var(--rail);
  user-select: none;
  transition: width var(--speed-slow) var(--ease);

  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    height: var(--title-bar);
    padding: 0 9px 0 16px;
    -webkit-app-region: drag;
  }

  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    min-width: 0;

    .logo {
      flex-shrink: 0;
      border-radius: 6px;
    }

    .name {
      font: 700 13px/1 var(--body);
      letter-spacing: 0.4px;
      color: var(--ink);
    }
  }

  .fold-btn {
    .icon-btn();
    -webkit-app-region: no-drag;
  }

  .content {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    padding: 6px 8px;
    overflow: auto;
  }

  .tab-nav,
  .extra-nav {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
    gap: 2px;
  }

  .tab-nav {
    .sliding-mark(6px);
    &::before {
      background: var(--selected);
    }
  }

  .extra-nav {
    padding-top: 8px;
    margin-top: 8px;
    border-top: var(--hairline);
  }

  .nav-btn {
    .action();
    position: relative;
    justify-content: flex-start;
    gap: 10px;
    width: 100%;
    min-height: 34px;
    padding-inline: 9px;
    font-weight: 400;
    color: var(--text);

    svg {
      color: var(--muted);
    }

    .label {
      .ellipsis();
    }

    &.is-active {
      .sliding-target();
      background: transparent;
      font-weight: 600;
      color: var(--ink);

      svg {
        color: var(--ink);
      }
    }

    &.is-running svg,
    &.is-connected svg,
    svg.is-on-icon {
      color: var(--recording);
    }

    &.is-alert svg {
      color: var(--danger);
    }
  }

  .badge {
    padding: 0 6px;
    margin-left: auto;
    border-radius: 99px;
    background: var(--soft);
    font: 500 11px/18px var(--body);
    font-variant-numeric: tabular-nums;
    color: var(--muted);

    &.is-live {
      background: var(--recording-soft);
      color: var(--recording);
    }

    &.is-error {
      background: var(--alert);
      color: var(--danger);
    }
  }

  .pulse-dot {
    width: 6px;
    height: 6px;
    margin: 0 4px 0 auto;
    border-radius: 50%;
    background: var(--recording);

    &.is-paused {
      background: var(--warning);
    }
  }

  .footer {
    padding: 8px;
    border-top: var(--hairline);
  }

  .runtime {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .https-row {
    position: relative;
  }

  .scope-link {
    .icon-btn();
    position: absolute;
    top: 4px;
    right: 48px;
    width: 26px;
    min-height: 26px;

    .count {
      min-width: 18px;
      padding: 0 5px;
      border-radius: 99px;
      background: var(--selected);
      font: 500 11px/18px var(--body);
      font-variant-numeric: tabular-nums;
      color: var(--text);
    }
  }

  .utility-group {
    padding-top: 8px;
    margin-top: 8px;
    border-top: var(--hairline);
  }

  .utility-bar {
    display: flex;
    align-items: center;
    gap: 2px;
    margin-top: 2px;

    .util-btn {
      .tool();
      min-height: 32px;

      &:first-child {
        gap: 10px;
        margin-right: auto;
        font-weight: 400;
        color: var(--text);

        svg {
          color: var(--muted);
        }
      }
    }
  }

  .track {
    .switch-track();
  }

  // macOS 的窗口按钮在左上角，标题下移一行，收起后也要留出按钮的宽度。
  &.is-mac .heading {
    height: calc(var(--title-bar) + 28px);
    padding-top: 28px;
  }

  &.is-compact {
    width: 56px;

    &.is-mac {
      width: 80px;
    }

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
        font: 500 11px/1 var(--body);
        color: var(--muted);
      }
    }

    .https-row {
      display: flex;
      flex-direction: column;
      align-items: center;
    }

    .scope-link {
      position: static;
      width: 100%;
    }

    .track {
      margin-left: 0;
    }

    .utility-bar {
      flex-direction: column;

      .util-btn {
        width: 100%;
        padding-inline: 0;

        &:first-child {
          margin-right: 0;
        }
      }
    }

    .content {
      scrollbar-width: none;
    }

    // 窗口较矮时压缩行高，让收起的侧栏不用滚动就能看全。
    @media (max-height: 640px) {
      .content,
      .footer {
        padding-block: 4px;
      }

      .nav-btn:not(.switch-btn),
      .utility-bar .util-btn {
        min-height: 28px;
      }

      .switch-btn {
        padding: 3px 0;
      }

      .extra-nav,
      .utility-group {
        padding-top: 4px;
        margin-top: 4px;
      }
    }
  }
}
</style>
