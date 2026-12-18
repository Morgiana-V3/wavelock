/** 批量操作只包含可见且仍在本次记录中的行。排序和插入新请求不会改变已选的编号。 */
import { computed, ref, watch, type ComputedRef, type Ref } from 'vue'
import { Star, StarOff, X } from 'lucide-vue-next'
import type { Traffic } from '@/type/traffic'
import { openMenu, copyItem } from '@/renderer/tool/menu'

const useRequestSelection = (
  rows: ComputedRef<Traffic[]>,
  selected: Ref<string>,
  marks: Ref<Set<string>>
) => {
  const multiple = ref(new Set<string>())
  const batch = computed(() =>
    multiple.value.size ? rows.value.filter((row) => multiple.value.has(row.id)) : []
  )
  let anchor = ''
  const clearSelection = () => {
    multiple.value.clear()
    anchor = ''
  }
  watch(rows, (list) => {
    if (anchor && !list.some((row) => row.id === anchor)) anchor = ''
    if (!multiple.value.size) return
    const ids = new Set(list.map((row) => row.id))
    for (const id of multiple.value) if (!ids.has(id)) multiple.value.delete(id)
    if (!multiple.value.has(selected.value)) selected.value = batch.value[0]?.id ?? ''
    if (multiple.value.size < 2) clearSelection()
  })
  const selectRow = (event: MouseEvent, row: Traffic) => {
    const additive = event.ctrlKey || event.metaKey
    const list = rows.value
    const start = list.findIndex(
      (item) => item.id === (event.shiftKey ? anchor || selected.value : selected.value)
    )
    if (start < 0 || (!event.shiftKey && !additive)) {
      clearSelection()
      selected.value = anchor = row.id
      return
    }
    const ids = multiple.value
    if (event.shiftKey) {
      const end = list.findIndex((item) => item.id === row.id)
      if (!additive) ids.clear()
      if (!anchor) anchor = selected.value
      for (let index = Math.min(start, end); index <= Math.max(start, end); index++) ids.add(list[index].id)
    } else {
      if (!ids.size) ids.add(selected.value)
      if (!ids.delete(row.id)) ids.add(row.id)
      anchor = ids.has(row.id) ? row.id : ''
    }
    selected.value = ids.has(row.id) ? row.id : (batch.value.at(-1)?.id ?? row.id)
    if (ids.size < 2) clearSelection()
  }
  const selectionMenu = (
    event: MouseEvent,
    row: Traffic,
    single: (event: MouseEvent, row: Traffic) => void
  ) => {
    if (!multiple.value.has(row.id)) {
      clearSelection()
      return single(event, row)
    }
    selected.value = row.id
    const entries = batch.value
    const domains = new Set(entries.flatMap((item) => URL.parse(item.url)?.hostname || []))
    const update = (enabled: boolean) => {
      const ids = new Set(rows.value.map((item) => item.id))
      for (const item of entries) {
        if (!ids.has(item.id)) continue
        if (enabled) marks.value.add(item.id)
        else marks.value.delete(item.id)
      }
    }
    openMenu(
      event,
      '已选 ' + entries.length + ' 条请求',
      [
        copyItem('复制选中网址', entries.map((item) => item.url).join('\n')),
        domains.size > 0 && copyItem('复制选中域名', Array.from(domains).join('\n'))
      ],
      [
        entries.some((item) => !marks.value.has(item.id)) && {
          label: '标记所选请求',
          icon: Star,
          run: () => update(true)
        },
        entries.some((item) => marks.value.has(item.id)) && {
          label: '取消所选标记',
          icon: StarOff,
          run: () => update(false)
        }
      ],
      [{ label: '取消多选', icon: X, shortcut: 'Esc', run: clearSelection }]
    )
  }
  return { multiple, selectRow, selectionMenu, clearSelection }
}
export { useRequestSelection }
