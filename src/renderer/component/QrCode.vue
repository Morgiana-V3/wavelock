<template>
  <img
    v-if="image"
    class="component--qr-code"
    :src="image"
    :alt="'二维码：' + url"
  />
</template>
<script lang="ts" setup>
/** 把网址转成二维码，网址变化时实时更新。只在本机生成，不请求任何网络。 */
import { ref, watch } from 'vue'
import QRCode from 'qrcode'

const props = defineProps<{ url: string }>()
const image = ref('')

watch(
  () => props.url,
  async (value) => {
    const options = { errorCorrectionLevel: 'L', margin: 2, width: 400, color: { dark: '#1d1d1f' } } as const
    const next = value ? await QRCode.toDataURL(value, options).catch(() => '') : ''
    // 继续输入时，较早的结果可能晚到。
    if (value === props.url) image.value = next
  },
  { immediate: true }
)
</script>
<style lang="less" scoped>
.component--qr-code {
  display: block;
  width: 200px;
  height: 200px;
}
</style>
