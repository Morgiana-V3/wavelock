<template>
  <div class="page--workbench">
    <ContextMenu />
    <SideBar
      :is-compact="isCompact"
      @toggle="isCompact = !isCompact"
      :agent-mode="info?.mode"
      @agent="open"
      @guide="showGuide = true"
      @open-tool="openTool"
    />
    <div class="workspace">
      <TitleBar
        v-if="tab !== 'browser' && tab !== 'mobile'"
        :is-compact="isCompact"
      >
        <ProxyBar
          v-if="state"
          @open-network-dialog="(kind) => networkBar?.open(kind)"
        />
      </TitleBar>
      <p
        v-if="issue"
        class="error-tip"
      >
        {{ issue }}
      </p>
      <main
        v-if="state && !issue"
        class="content"
        :class="{ 'is-flush': tab === 'browser' || tab === 'mobile' }"
      >
        <Network
          ref="network"
          v-show="tab === 'network'"
          :is-compact="isCompact"
          @create="editRule"
          @locate="(ruleId) => navigate({ panel: 'rules', ruleId })"
        />
        <RuleList
          ref="ruleList"
          v-show="tab === 'rules'"
          @edit="editRule"
          @requests="(ruleId) => navigate({ panel: 'network', ruleId })"
        />
        <PageConsole
          v-show="tab === 'console'"
          :active="tab === 'console'"
        />
        <BrowserWorkspace
          v-show="tab === 'browser'"
          surface="embedded"
          :active="tab === 'browser'"
          :show-window-controls="true"
        />
        <MobileWorkspace
          v-show="tab === 'mobile'"
          :active="tab === 'mobile'"
          @create="editRule"
          @open-request="(requestId) => navigate({ panel: 'network', requestId })"
          @open-dialog="(kind) => networkBar?.open(kind)"
        />
        <RulePartsDialog
          v-if="draft?.action.kind === 'native' && draft.row"
          :row="draft.row"
          @close="draft = null"
        />
        <RuleDialog
          v-else-if="draft"
          :draft="draft"
          @close="draft = null"
        />
      </main>
    </div>
    <NetworkBar
      ref="networkBar"
      :visible-ids="network?.visibleIds ?? []"
    />
    <ProxySettings
      v-if="isSettingsOpen"
      @close="isSettingsOpen = false"
    />
    <HttpsDebug v-if="isHttpsOpen" />
    <ExportDialog
      v-if="exportKind"
      :kind="exportKind"
      @close="exportKind = null"
    />
    <AgentDialog
      v-if="isOpen && info"
      :info="info"
      :changing="changing"
      @change="change"
      @close="isOpen = false"
    />
    <ConfirmDialog
      v-if="prompt"
      :title="'Agent 请求 · ' + prompt.title"
      action="允许本次"
      @close="decide(false)"
      @confirm="decide(true)"
    >
      <div
        class="agent-detail"
        :data-copy="prompt.detail"
      >
        {{ prompt.detail }}
      </div>
    </ConfirmDialog>
    <GuideDialog
      v-if="showGuide"
      @close="showGuide = false"
    />
  </div>
</template>
<script lang="ts" setup>
/** 负责全局导航、统一顶栏和内容区布局。所有调试入口和代理控制可在任意页面直接触达。 */
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import ContextMenu from '@/renderer/component/ContextMenu.vue'
import type { Navigation } from '@/module/mcp'
import { useAgent } from '@/renderer/hook/use-agent'
import { useHttps } from '@/renderer/hook/use-https'
import AgentDialog from '@/renderer/view/AgentDialog.vue'
import ConfirmDialog from '@/renderer/component/ConfirmDialog.vue'
import type { Rule } from '@/module/rule'
import { workbench } from '@/renderer/store/workbench'
import { useTooltip } from '@/renderer/hook/use-tooltip'
import { useKeyboard } from '@/renderer/hook/use-keyboard'
import { useTheme } from '@/renderer/hook/use-theme'
import TitleBar from '@/renderer/view/TitleBar.vue'
import SideBar from '@/renderer/view/SideBar.vue'
import HttpsDebug from '@/renderer/view/HttpsDebug.vue'
import ExportDialog from '@/renderer/view/ExportDialog.vue'
import GuideDialog from '@/renderer/view/GuideDialog.vue'
import ProxyBar from '@/renderer/view/ProxyBar.vue'
import ProxySettings from '@/renderer/view/ProxySettings.vue'
import NetworkBar from '@/renderer/view/NetworkBar.vue'
import Network from '@/renderer/view/Network.vue'
import PageConsole from '@/renderer/view/PageConsole.vue'
import RulePartsDialog from '@/renderer/view/RulePartsDialog.vue'
import RuleDialog from '@/renderer/view/RuleDialog.vue'
import RuleList from '@/renderer/view/RuleList.vue'
import BrowserWorkspace from '@/renderer/view/BrowserWorkspace.vue'
import MobileWorkspace from '@/renderer/view/MobileWorkspace.vue'

useTheme()

const { state, issue, tab, subscribe, exportKind, isHttpsOpen, isSettingsOpen } = workbench
const narrow = window.matchMedia('(max-width: 1100px)')
const isCompact = ref(narrow.matches)
const showGuide = ref(false)
const ruleList = ref<InstanceType<typeof RuleList>>()
const network = ref<InstanceType<typeof Network>>()
const networkBar = ref<InstanceType<typeof NetworkBar>>()
const { openSites, manage } = useHttps()

const openTool = (kind: 'debug') => {
  networkBar.value?.open(kind)
}

watch(
  () => state.value?.managed?.docked,
  (docked, prev) => {
    if (prev === false && docked === true) {
      tab.value = 'browser'
    }
  }
)

const navigate = async (input: Navigation) => {
  const { panel } = input
  if (panel === 'proxySettings') isSettingsOpen.value = true
  else if (panel === 'https') openSites()
  else if (panel === 'certificates') manage()
  else if (panel === 'guide') showGuide.value = true
  else if (panel === 'console' || panel === 'browser' || panel === 'mobile') tab.value = panel
  else if (panel === 'network' || panel === 'record' || panel === 'edits') {
    tab.value = 'network'
    await nextTick()
    if (panel === 'network') return (await network.value?.navigate(input)) ?? false
    networkBar.value?.open(panel)
  } else {
    tab.value = 'rules'
    await nextTick()
    return (await ruleList.value?.navigate(input)) ?? false
  }
  await nextTick()
  return true
}
const current = () => ({
  panel: document.querySelector('dialog[open]:last-of-type')?.getAttribute('aria-label') ?? tab.value,
  hasDraft: ruleList.value?.hasDraft ?? false,
  view: tab.value === 'rules' ? ruleList.value?.mode : undefined,
  requestId: tab.value === 'network' ? network.value?.current?.id : undefined,
  detailTab: tab.value === 'network' && network.value?.current ? network.value.detailTab : undefined,
  expanded: tab.value === 'network' && network.value?.current ? network.value.expanded : undefined
})
const { info, isOpen, open, change, changing, prompt, decide } = useAgent(current, navigate)
const draft = ref<Rule | null>(null)
const editRule = (rule: Rule) => {
  if (rule.action.kind === 'native' && rule.row && rule.row.start !== rule.row.end) {
    tab.value = 'rules'
    void ruleList.value?.locate(rule.row.start)
    return
  }
  draft.value = rule
}
const resetLayout = () => {
  isCompact.value = narrow.matches
}

narrow.addEventListener('change', resetLayout)
onBeforeUnmount(() => narrow.removeEventListener('change', resetLayout))
onBeforeUnmount(subscribe())
useKeyboard()
useTooltip()
</script>
<style lang="less" scoped>
.page--workbench {
  display: flex;
  height: 100%;
  background: var(--paper);

  .workspace {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
  }

  .agent-detail {
    white-space: pre-wrap;
    max-height: 45vh;
    overflow: auto;
  }

  .error-tip {
    margin: auto;
    color: var(--danger);
  }

  .content {
    display: flex;
    flex: 1;
    min-height: 0;
    border-top: var(--hairline);

    &.is-flush {
      border-top: none;
    }

    // 切换页面时轻微淡入，不移动位置。
    > :not(dialog) {
      animation: page-in var(--speed) ease-out;
    }
  }
}

@keyframes page-in {
  from {
    opacity: 0.35;
  }
}
</style>
