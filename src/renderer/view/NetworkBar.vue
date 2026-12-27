<template>
  <RecordOptions
    v-if="dialog === 'record'"
    @close="dialog = null"
  />
  <FieldChanges
    v-if="dialog === 'edits'"
    @close="dialog = null"
  />
  <UsbMobileDialog
    v-if="dialog === 'usb'"
    @close="dialog = null"
  />
  <DebugDialog
    v-if="dialog === 'lan' || dialog === 'debug'"
    :initial="dialog === 'lan' ? 'lan' : 'compose'"
    :ids="visibleIds"
    @close="dialog = null"
  />
</template>
<script lang="ts" setup>
/** 集中管理 USB 代理、Wi-Fi 代理、记录范围、响应修改与调试工具弹窗。 */
import { ref } from 'vue'
import FieldChanges from './FieldChanges.vue'
import DebugDialog from './DebugDialog.vue'
import RecordOptions from './RecordOptions.vue'
import UsbMobileDialog from './UsbMobileDialog.vue'

defineProps<{ visibleIds: string[] }>()
type Panel = 'record' | 'edits' | 'lan' | 'usb' | 'debug'
const dialog = ref<Panel | null>(null)
const open = (value: Panel) => {
  dialog.value = value
}

defineExpose({ open })
</script>
