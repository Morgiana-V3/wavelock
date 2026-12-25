<template>
  <section
    v-if="state"
    class="view--proxy-bar"
    aria-label="代理规则操作"
  >
    <h1 class="title">代理规则</h1>
    <div
      class="profile"
      @contextmenu="profileMenu"
    >
      <Layers
        class="profile-icon"
        :size="15"
      />
      <select
        class="profile-select form--select"
        :value="state.activeId"
        aria-label="切换环境"
        :disabled="isBusy"
        @change="changeProfile"
      >
        <optgroup
          class="group"
          label="当前环境"
        >
          <option
            class="option"
            v-for="item in state.profiles"
            :key="item.id"
            :value="item.id"
          >
            {{ item.name }}
          </option>
        </optgroup>
        <optgroup
          class="group"
          label="管理环境"
        >
          <option
            class="option"
            value="create"
          >
            新建环境
          </option>
          <option
            class="option"
            value="rename"
          >
            重命名环境
          </option>
          <option
            class="option"
            value="export"
            :disabled="!rules.length"
          >
            导出环境规则
          </option>
          <option
            class="option"
            value="remove"
            :disabled="state.profiles.length <= 1"
          >
            删除环境
          </option>
        </optgroup>
      </select>
    </div>

    <div class="tools">
      <button
        class="address-btn"
        @contextmenu="endpointMenu"
        aria-label="复制代理地址"
        :data-tip="(state.proxy.isRunning ? '代理运行中' : '代理未启动') + ' · 点击复制代理地址'"
        @click="copy(address, '已复制代理地址')"
      >
        <span
          class="dot"
          :class="{ 'is-on': state.proxy.isRunning }"
        />
        <code class="endpoint">{{ address }}</code>
        <Copy :size="13" />
      </button>
      <button
        class="connect-btn"
        :class="{ 'is-connected': state.proxy.system || state.proxy.extension }"
        aria-label="接入方式"
        :data-tip="connectionTip"
        :disabled="isBusy"
        @click="isSettingsOpen = true"
      >
        <Cable :size="16" />
        <span class="label">{{ connectionLabel }}</span>
      </button>
      <button
        v-if="state.proxy.isRunning"
        class="stop-btn"
        :disabled="isBusy"
        data-tip="停止本机代理，保留规则"
        @click="stopProxy"
      >
        <Square
          :size="11"
          fill="currentColor"
        />
        {{ isStopping ? '正在停止…' : '停止代理' }}
      </button>
      <button
        v-else
        class="start-btn"
        :class="{ 'is-empty': !rules.length }"
        :disabled="isBusy"
        data-tip="在本机启动代理，应用当前环境已启用的规则"
        @click="startProxy()"
      >
        <Play
          :size="13"
          fill="currentColor"
        />
        启动代理
      </button>
    </div>
    <ProfileDialog
      v-if="profileAction"
      :action="profileAction"
      @close="profileAction = null"
    />
  </section>
</template>
<script lang="ts" setup>
/** 代理规则页的环境选择与启停操作。系统分流与扩展均为可选的接入方式。 */
import { computed, ref } from 'vue'
import { Cable, Copy, Download, Layers, Pencil, Play, Plus, Settings2, Square, Trash2 } from 'lucide-vue-next'
import { useHttps } from '@/renderer/hook/use-https'
import { workbench } from '@/renderer/store/workbench'
import { openMenu, copyItem } from '@/renderer/tool/menu'
import { copy } from '@/renderer/tool/copy'
import ProfileDialog from './ProfileDialog.vue'

const { state, rules, run, isBusy, isSettingsOpen, exportKind } = workbench
const { startProxy, stopProxy, isStopping } = useHttps()
const address = computed(() => '127.0.0.1:' + state.value?.proxy.port)
const connectionLabel = computed(() => {
  if (state.value?.proxy.system) return '系统代理已开'
  const mode = state.value?.proxy.extension
  if (mode === 'https') return '仅接入 HTTPS'
  return mode ? '扩展已连接' : '接入方式'
})
const connectionTip = computed(() => {
  if (state.value?.proxy.system) return '按当前规则分流 · 点此查看接入方式'
  const extension = state.value?.proxy.extension
  if (extension === 'https') return '扩展仅接入已选 HTTPS 站点 · 自动同步中'
  if (extension) return '扩展已连接 · 自动同步规则和 HTTPS 站点'
  return '侧栏「系统代理」可直接接入浏览器和游戏内网页'
})
const profileAction = ref<'create' | 'rename' | 'remove' | null>(null)
const profileMenu = (event: MouseEvent) => {
  if (!state.value) return
  openMenu(
    event,
    '当前环境',
    [
      {
        label: '新建环境',
        icon: Plus,
        disabled: isBusy.value,
        run: () => {
          profileAction.value = 'create'
        }
      },
      {
        label: '重命名环境',
        icon: Pencil,
        disabled: isBusy.value,
        run: () => {
          profileAction.value = 'rename'
        }
      },
      {
        label: '导出环境规则',
        icon: Download,
        disabled: isBusy.value || !rules.value.length,
        run: () => {
          exportKind.value = 'rules'
        }
      }
    ],
    [
      {
        label: '删除环境…',
        icon: Trash2,
        danger: true,
        disabled: isBusy.value || state.value.profiles.length <= 1,
        run: () => {
          profileAction.value = 'remove'
        }
      }
    ]
  )
}
const endpointMenu = (event: MouseEvent) =>
  openMenu(
    event,
    '本机代理',
    [
      copyItem('复制代理地址', address.value),
      copyItem('复制 PAC 地址', 'http://' + address.value + '/proxy.pac')
    ],
    [
      {
        label: '代理设置',
        icon: Settings2,
        run: () => {
          isSettingsOpen.value = true
        }
      }
    ]
  )
const changeProfile = (event: Event) => {
  const select = event.target as HTMLSelectElement
  const id = select.value
  select.value = state.value?.activeId ?? ''
  if (id === 'create' || id === 'rename' || id === 'remove') {
    profileAction.value = id
    return
  }
  if (id === 'export') {
    exportKind.value = 'rules'
    return
  }
  return run({ kind: 'selectProfile', id })
}
</script>
<style lang="less" scoped>
.view--proxy-bar {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  gap: 12px;
  .title {
    flex-shrink: 0;
    margin-left: 6px;
    .page-title();
  }
  .profile,
  .tools {
    display: flex;
    align-items: center;
    -webkit-app-region: no-drag;
  }
  .profile {
    position: relative;
    max-width: 200px;

    .profile-icon {
      position: absolute;
      left: 9px;
      color: var(--muted);
      pointer-events: none;
    }

    .profile-select {
      min-width: 0;
      max-width: 100%;
      padding: 6px 10px 6px 31px;
      overflow: hidden;
      border-radius: 8px;
      font: 500 13px/20px var(--body);
      color: var(--text);
      white-space: nowrap;
      text-overflow: ellipsis;
      field-sizing: content;
      transition: background var(--speed);

      &:hover,
      &:open {
        background: var(--soft);
        color: var(--ink);
      }

      &::picker(select) {
        min-width: 192px;
      }
    }
  }

  .tools {
    margin-left: auto;
    gap: 8px;
  }
  .address-btn,
  .connect-btn {
    .action();
    padding-inline: 8px;
    color: var(--muted);
  }
  .address-btn {
    gap: 8px;
    .endpoint {
      font: 12px/18px var(--mono);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--subtle);
      &.is-on {
        background: var(--recording);
      }
    }
  }
  .connect-btn.is-connected {
    color: var(--recording);
  }
  .stop-btn {
    .secondary();
  }
  .start-btn {
    .primary();
    &.is-empty {
      .secondary();
    }
  }
  @media (max-width: 1120px) {
    .profile {
      max-width: 130px;
    }
    .tools {
      gap: 4px;
    }
  }
  @media (max-width: 985px) {
    gap: 6px;
    .address-btn .endpoint,
    .connect-btn .label {
      display: none;
    }
    .profile {
      max-width: 110px;
    }
    .tools {
      gap: 2px;
    }
  }
  @media (max-width: 880px) {
    .profile {
      max-width: 94px;
    }
    .address-btn {
      display: none;
    }
  }
}
</style>
