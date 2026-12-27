/** 将菜单绑定到点击时的请求编号，避免新流量到达后操作落到别的记录上。 */
import { computed, ref, shallowRef, watch } from 'vue'
import {
  ArrowDownWideNarrow,
  ArrowUpDown,
  ArrowUpNarrowWide,
  Check,
  CirclePause,
  Clock3,
  Download,
  EyeOff,
  FilterX,
  Globe,
  Info,
  ListFilter,
  Maximize2,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCw,
  ScanSearch,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  Trash2,
  TriangleAlert
} from 'lucide-vue-next'
import type { Traffic } from '@/type/traffic'
import { displaySource, ruleSchema, type Rule } from '@/module/rule'
import { workbench } from '@/renderer/store/workbench'
import { useHttps } from './use-https'
import { items, openMenu, copyItem, type MenuItem } from '@/renderer/tool/menu'
import {
  byHost,
  sortRows,
  columns,
  type Column,
  type HostFilter,
  type Sort
} from '@/renderer/tool/request-table'
import { moreCopies } from '@/renderer/tool/request-menu'
import { createDraft, type Conditions } from '@/renderer/tool/traffic'

type Options = {
  debug: (row: Traffic, tab: 'compose' | 'frames' | 'pause') => void
  conditions: () => Conditions
  filtered: () => boolean
  reset: () => void
  focusRule: (rule: Rule) => void
  select: (id: string) => void
  show: (tab: 'overview' | 'request' | 'response', expand?: boolean) => void
  edit: (rule: Rule) => void
  locate: (id: string) => void
}

const useRequestMenu = (options: Options) => {
  const { requests, rules, state, isBusy, run, exportKind } = workbench
  const { openSites } = useHttps()
  const marks = ref(new Set<string>())
  const markedOnly = ref(false)
  const host = ref<HostFilter>()
  const sort = ref<Sort>()
  const checking = shallowRef<Traffic>()
  const clearing = ref(false)
  const extraFilters = computed(() => !!host.value || markedOnly.value)
  const clearFilters = () => {
    host.value = undefined
    markedOnly.value = false
  }
  const filterRows = (list: Traffic[]) => {
    const filter = host.value
    if (filter) list = list.filter((item) => byHost(item, filter))
    if (markedOnly.value) list = list.filter((item) => marks.value.has(item.id))
    return sortRows(list, sort.value)
  }
  const toggleMark = (id: string) => {
    if (!marks.value.delete(id)) marks.value.add(id)
  }
  watch(
    () => marks.value.size,
    (count) => {
      if (!count) markedOnly.value = false
    }
  )
  watch(requests, (rows) => {
    if (!marks.value.size) return
    const ids = new Set(rows.map((row) => row.id))
    for (const id of marks.value) if (!ids.has(id)) marks.value.delete(id)
  })
  const clearRecords = async () => {
    if (await run({ kind: 'clear' })) clearing.value = false
  }
  const listMenu = (event: MouseEvent, column?: Column) => {
    const paused = state.value?.isPaused
    const hasSession = paused || state.value?.proxy.isRunning
    const setSort = (direction: 1 | -1): MenuItem => ({
      label: column?.label + (direction === 1 ? '升序' : '降序'),
      icon:
        sort.value?.key === column?.key && sort.value?.direction === direction
          ? Check
          : direction === 1
            ? ArrowUpNarrowWide
            : ArrowDownWideNarrow,
      run: () => {
        if (column) sort.value = { key: column.key, direction }
      }
    })
    openMenu(
      event,
      column ? '按' + column.label + '排序' : '请求列表',
      [
        column && setSort(1),
        column && setSort(-1),
        (column || !!sort.value) && {
          label: '恢复时间顺序',
          icon: Clock3,
          disabled: !sort.value,
          run: () => {
            sort.value = undefined
          }
        }
      ],
      [
        marks.value.size > 0 && {
          label: markedOnly.value ? '取消标记筛选' : '只看标记',
          icon: Star,
          run: () => {
            markedOnly.value = !markedOnly.value
          }
        },
        {
          label: options.conditions().hasError ? '取消错误筛选' : '只看错误',
          icon: TriangleAlert,
          run: () => {
            const current = options.conditions()
            current.hasError = !current.hasError
          }
        },
        { label: '重置筛选', icon: FilterX, disabled: !options.filtered(), run: options.reset }
      ],
      [
        !!hasSession && {
          label: paused ? '继续记录' : '暂停记录',
          icon: paused ? Play : Pause,
          disabled: isBusy.value,
          run: () => run({ kind: 'pause' })
        },
        {
          label: '导出全部请求摘要',
          icon: Download,
          disabled: !requests.value.length,
          run: () => {
            exportKind.value = 'requests'
          }
        },
        {
          label: '清空记录…',
          icon: Trash2,
          danger: true,
          disabled: isBusy.value || !requests.value.length,
          run: () => {
            clearing.value = true
          }
        }
      ]
    )
  }
  const rowMenu = (event: MouseEvent, row: Traffic) => {
    const id = row.id
    options.select(id)
    const url = URL.parse(row.url)
    const clicked = event.target instanceof Element ? event.target.closest('.request-item > span') : null
    const column = columns.find((item) => clicked?.classList.contains(item.className))
    const cell = clicked?.textContent?.trim()
    const matched = rules.value.filter((rule) => rule.id === row.ruleId || row.ruleIds?.includes(rule.id))
    const primary = matched.find((rule) => rule.id === row.ruleId) ?? matched[0]
    const chooseRule = (rule: Rule): MenuItem => ({
      label: (rule.row ? '第 ' + rule.row.start + ' 行 · ' : '') + displaySource(rule),
      icon: SlidersHorizontal,
      run: () => options.locate(rule.id)
    })
    const filters = items(
      url?.hostname
        ? {
            label: '只看此域名',
            icon: Globe,
            run: () => {
              host.value = { hostname: url.hostname, exclude: false }
            }
          }
        : false,
      url?.hostname
        ? {
            label: '隐藏此域名',
            icon: EyeOff,
            run: () => {
              host.value = { hostname: url.hostname, exclude: true }
            }
          }
        : false,
      primary && {
        label: '只看命中同一规则的请求',
        icon: SlidersHorizontal,
        run: () => options.focusRule(primary)
      },
      marks.value.size > 0 && {
        label: markedOnly.value ? '取消标记筛选' : '只看标记',
        icon: Star,
        run: () => {
          markedOnly.value = !markedOnly.value
        }
      },
      options.filtered() && { label: '重置筛选', icon: FilterX, run: options.reset }
    )
    const canCheck =
      !!url &&
      /^(https?|wss?):$/.test(url.protocol) &&
      row.method !== '*' &&
      ruleSchema.shape.method.safeParse(row.method).success
    const tunnel = row.method === 'CONNECT'
    openMenu(
      event,
      '请求操作',
      [
        column && cell && cell !== '…' ? copyItem('复制' + column.label, cell) : false,
        copyItem('复制网址', row.url),
        moreCopies(row),
        !tunnel && {
          label: row.status === 101 ? '查看消息帧' : '编辑并重放',
          icon: row.status === 101 ? ArrowUpDown : RotateCw,
          run: () => options.debug(row, row.status === 101 ? 'frames' : 'compose')
        },
        !tunnel && { label: '设置断点', icon: CirclePause, run: () => options.debug(row, 'pause') }
      ],
      [
        {
          label: '查看详情',
          icon: Info,
          children: items(
            { label: '概览', run: () => options.show('overview') },
            !tunnel && { label: '请求', run: () => options.show('request') },
            !tunnel && { label: '响应', run: () => options.show('response') },
            {
              label: '展开详情',
              icon: Maximize2,
              run: () => options.show(tunnel ? 'overview' : 'response', true)
            }
          )
        },
        { label: marks.value.has(id) ? '取消标记' : '标记请求', icon: Star, run: () => toggleMark(id) },
        filters.length > 0 && { label: '筛选请求', icon: ListFilter, children: filters }
      ],
      [
        primary &&
          (matched.length === 1
            ? { label: '定位命中规则', icon: SlidersHorizontal, run: () => options.locate(primary.id) }
            : { label: '定位命中规则', icon: SlidersHorizontal, children: matched.map(chooseRule) }),
        canCheck && {
          label: '检查规则匹配',
          icon: ScanSearch,
          run: () => {
            checking.value = row
          }
        },
        tunnel && { label: '把此站点加入 HTTPS 范围', icon: ShieldCheck, run: () => openSites(row.url) },
        primary && {
          label: '编辑命中规则',
          icon: Pencil,
          disabled: isBusy.value,
          run: () => options.edit(primary)
        },
        url && {
          label: '从请求创建规则',
          icon: Plus,
          disabled: isBusy.value,
          run: () => options.edit(createDraft(row, tunnel ? 'host' : 'forward'))
        }
      ]
    )
  }
  return {
    marks,
    markedOnly,
    host,
    sort,
    checking,
    clearing,
    extraFilters,
    clearFilters,
    filterRows,
    clearRecords,
    listMenu,
    rowMenu
  }
}

export { useRequestMenu }
