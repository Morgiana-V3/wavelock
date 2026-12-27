<template>
  <section
    v-if="state"
    class="view--profile-panel"
    :class="{ 'is-compact': isCompact }"
    aria-label="当前环境与代理"
  >
    <div class="head">
      <button
        v-if="isCompact"
        ref="profileBtn"
        class="compact-btn"
        aria-label="切换环境"
        aria-haspopup="menu"
        :data-tip="'当前环境 · ' + (active?.name ?? '')"
        :disabled="isBusy"
        @click="profilePicker"
        @contextmenu="profileMenu"
      >
        <Layers :size="17" />
      </button>
      <div
        v-else
        class="profile"
        @contextmenu="profileMenu"
      >
        <Layers
          class="profile-icon"
          :size="16"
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

      <button
        class="power-btn"
        :class="state.proxy.isRunning ? 'stop-btn' : 'start-btn'"
        :aria-label="state.proxy.isRunning ? '停止代理' : '启动代理'"
        :disabled="isBusy"
        :data-tip="powerTip"
        @click="power.flip"
      >
        <span
          v-if="isCompact"
          class="compact-label"
          aria-hidden="true"
        >
          代理
        </span>
        <span
          class="track"
          :class="{ 'is-on': power.isOn.value, 'is-moving': power.isMoving.value }"
        />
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
/** 环境切换与代理启停对每个页面都生效，和系统代理、HTTPS 开关放在一组。 */
import { computed, ref } from 'vue'
import { Check, Download, Layers, Pencil, Plus, Trash2 } from 'lucide-vue-next'
import { useHttps } from '@/renderer/hook/use-https'
import { useSwitch } from '@/renderer/hook/use-switch'
import { workbench } from '@/renderer/store/workbench'
import { openDropdown, openMenu, type MenuItem } from '@/renderer/tool/menu'
import ProfileDialog from './ProfileDialog.vue'

const { isCompact } = defineProps<{ isCompact: boolean }>()
const { state, rules, run, isBusy, exportKind } = workbench
const { startProxy, stopProxy, isStopping } = useHttps()
const power = useSwitch(
  () => Boolean(state.value?.proxy.isRunning),
  () => (state.value?.proxy.isRunning ? stopProxy() : startProxy())
)

const active = computed(() => state.value?.profiles.find((item) => item.id === state.value?.activeId))
const powerTip = computed(() => {
  if (isStopping.value) return '正在停止代理…'
  const { isRunning, port } = state.value!.proxy
  return isRunning
    ? '代理运行中 · 127.0.0.1:' + port + '\n关闭后停止代理，规则会保留'
    : '启动本机代理，应用当前环境的规则'
})

const profileBtn = ref<HTMLElement>()
const profileAction = ref<'create' | 'rename' | 'remove' | null>(null)
const manageItems = (): MenuItem[][] => [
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
      disabled: isBusy.value || (state.value?.profiles.length ?? 0) <= 1,
      run: () => {
        profileAction.value = 'remove'
      }
    }
  ]
]
const profileMenu = (event: MouseEvent) => openMenu(event, '当前环境', ...manageItems())
/** 侧栏收起后宽度放不下选择框，改用同一套菜单。它弹出时内置浏览器会让出画面，不会挡住菜单。 */
const profilePicker = () => {
  if (!profileBtn.value || !state.value) return
  const { profiles, activeId } = state.value
  openDropdown(
    profileBtn.value,
    '切换环境',
    [
      profiles.map((item) => ({
        label: item.name,
        icon: item.id === activeId ? Check : undefined,
        run: () => (item.id === activeId ? undefined : run({ kind: 'selectProfile', id: item.id }))
      })),
      ...manageItems()
    ],
    'right'
  )
}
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
.view--profile-panel {
  .head {
    display: flex;
    align-items: center;
    flex-shrink: 0;
    gap: 2px;
  }

  .profile {
    position: relative;
    display: flex;
    align-items: center;
    flex: 1;
    min-width: 0;
  }

  .profile-icon {
    position: absolute;
    left: 9px;
    color: var(--muted);
    pointer-events: none;
  }

  .profile-select {
    width: 100%;
    min-width: 0;
    min-height: 32px;
    padding: 4px 8px 4px 35px;
    overflow: hidden;
    border-radius: 6px;
    font: 500 13px/20px var(--body);
    color: var(--text);
    text-overflow: ellipsis;
    transition: background var(--speed);

    &:hover,
    &:open {
      background: var(--hover);
      color: var(--ink);
    }

    // 不超出侧栏，避免被内置浏览器的原生画面盖住。
    &::picker(select) {
      min-width: 196px;
      max-width: 196px;
    }
  }

  .power-btn {
    .action();
    flex-shrink: 0;
    min-height: 34px;
    padding: 0 9px;
  }

  .track {
    .switch-track();
  }

  &.is-compact {
    .head {
      flex-direction: column;
    }

    .compact-btn {
      .icon-btn();
      width: 100%;
      min-height: 34px;
    }

    .power-btn {
      flex-direction: column;
      gap: 4px;
      width: 100%;
      padding: 6px 0;
    }

    .compact-label {
      font: 500 11px/1 var(--body);
      color: var(--muted);
    }

    .track {
      margin-left: 0;
    }

    @media (max-height: 640px) {
      .compact-btn {
        min-height: 28px;
      }

      .power-btn {
        padding: 3px 0;
      }
    }
  }
}
</style>
