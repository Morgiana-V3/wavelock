<template>
  <section
    class="view--body-viewer"
    @contextmenu="bodyMenu"
  >
    <header class="bar">
      <div class="label">
        <h3 class="title">{{ title }}</h3>
        <span
          v-if="format"
          class="format"
          :data-tip="mime"
        >
          {{ format }}
        </span>
        <Tooltip
          label="正文预览说明"
          text="大正文按需读取。原文保留排版，敏感字段已遮盖。复制包含全部分段。"
        />
      </div>
      <div class="actions">
        <slot />
        <span
          v-if="formatting"
          class="pending"
        >
          格式化中…
        </span>
        <div
          v-if="json || form"
          class="segments"
        >
          <button
            class="option"
            :aria-pressed="!raw"
            @click="raw = false"
          >
            {{ json ? '格式化' : '参数' }}
          </button>
          <button
            class="option"
            :aria-pressed="raw"
            @click="raw = true"
          >
            原文
          </button>
        </div>
        <button
          v-if="source"
          class="copy-btn"
          aria-label="复制正文"
          :data-tip="script.map ? '复制完整脚本' : '复制完整正文'"
          @click="copy(displayed)"
        >
          <Copy :size="15" />
        </button>
      </div>
    </header>
    <slot name="note" />
    <figure
      v-if="image && !broken"
      class="picture"
    >
      <div
        class="canvas"
        :class="{ 'is-zoomed': zoomed }"
      >
        <button
          class="image-btn"
          :aria-label="zoomed ? '适应窗口' : '查看原图'"
          :aria-pressed="zoomed"
          @click="zoomed = !zoomed"
        >
          <img
            :src="image"
            ref="raster"
            alt="图片预览"
            @load="measure"
            @error="broken = true"
          />
        </button>
      </div>
      <figcaption class="dimensions">
        <span>{{ dimensions }}</span>
        <button
          class="zoom-btn"
          @click="zoomed = !zoomed"
        >
          <component
            :is="zoomed ? ZoomOut : ZoomIn"
            :size="14"
          />
          {{ zoomed ? '适应窗口' : '原始尺寸' }}
        </button>
      </figcaption>
    </figure>
    <div
      v-else-if="!source"
      class="hint"
    >
      <component
        :is="broken ? ImageOff : Inbox"
        :size="15"
      />
      {{ broken ? '图片解码失败' : note }}
    </div>
    <FieldList
      v-else-if="form && !raw"
      :items="form"
      parse
    />
    <template v-else>
      <PagedPayload
        v-if="script.code"
        :text="script.code"
        :formatted="Boolean(json && !raw)"
      />
      <details
        v-if="script.map"
        class="source-map"
        @toggle="toggleMap"
      >
        <summary class="summary">
          <ChevronRight :size="14" />
          Source Map
          <span class="size">{{ formatSize(script.map.length) }}</span>
        </summary>
        <PagedPayload
          v-if="mapOpen"
          :text="script.map"
        />
      </details>
    </template>
  </section>
</template>
<script lang="ts" setup>
/** 详情预览不发起二次网络访问，格式切换和缩放只作用于当前正文。 */
import { computed, ref, watch } from 'vue'
import {
  Braces,
  ChevronRight,
  Copy,
  ImageOff,
  Image as ImageIcon,
  Inbox,
  Pencil,
  Text,
  ZoomIn,
  ZoomOut
} from 'lucide-vue-next'
import type { BodyPreview } from '@/type/traffic'
import FieldList from '@/renderer/component/FieldList.vue'
import PagedPayload from '@/renderer/component/PagedPayload.vue'
import Tooltip from '@/renderer/component/Tooltip.vue'
import { jsonField } from '@/renderer/tool/json-field'
import { openMenu, copyItem, selectedText } from '@/renderer/tool/menu'
import { toast } from '@/renderer/component/Toast'
import { copy } from '@/renderer/tool/copy'
import { formatSize } from '@/renderer/tool/traffic'
import { dataType, hintFor, prettyJson, splitSourceMap } from '@/renderer/tool/payload'

const emit = defineEmits<{ edit: [] }>()
const { title, body, preview, mime, hint, url, editLabel } = defineProps<{
  title: string
  url: string
  editLabel?: string
  body: string
  preview?: BodyPreview
  mime: string
  hint: string
}>()
const raw = ref(false)
const zoomed = ref(false)
const broken = ref(false)
const dimensions = ref('')
const measure = (event: Event) => {
  const img = event.target as HTMLImageElement
  dimensions.value = img.naturalWidth + ' × ' + img.naturalHeight + ' px'
}
const image = computed(() => (preview && 'image' in preview ? preview.image : ''))
const source = computed(() => (preview ? '' : body))
const note = computed(() => (preview && 'reason' in preview ? hintFor(preview.reason) : hint))
const mapOpen = ref(false)
const toggleMap = (event: Event) => {
  mapOpen.value = (event.target as HTMLDetailsElement).open
}
const json = ref<string>()
const formatting = ref(false)
watch(
  [source, () => mime],
  ([text, type], _, cleanup) => {
    const allowScalar = /json/i.test(type)
    json.value = undefined
    raw.value = false
    formatting.value = false
    if (!text || (!allowScalar && !/^\s*[[{"]/.test(text))) return
    if (text.length <= 128 * 1024) {
      json.value = prettyJson(text, allowScalar)
      return
    }
    formatting.value = true
    try {
      const worker = new Worker(new URL('../worker/payload.ts', import.meta.url), { type: 'module' })
      const stop = () => {
        worker.terminate()
        formatting.value = false
      }
      cleanup(stop)
      worker.onmessage = (event: MessageEvent<string | undefined>) => {
        json.value = event.data
        stop()
      }
      worker.onerror = stop
      worker.postMessage({ text, allowScalar })
    } catch {
      formatting.value = false
    }
  },
  { immediate: true }
)
const form = computed(() => {
  if (
    !source.value ||
    source.value.length > 128 * 1024 ||
    json.value ||
    !/^application\/x-www-form-urlencoded/i.test(mime)
  )
    return
  const params = new URLSearchParams(source.value)
  // 大批量表单保留原文，避免一次创建过多表格节点。
  if (params.size && params.size <= 500) return [...params.entries()]
})
const format = computed(() => (json.value ? 'JSON' : dataType(mime)))
const displayed = computed(() => (raw.value ? source.value : (json.value ?? source.value)))
const script = computed(() =>
  ['JS', 'CSS'].includes(format.value) ? splitSourceMap(displayed.value) : { code: displayed.value, map: '' }
)
const raster = ref<HTMLImageElement>()
const copyImage = async () => {
  const img = raster.value
  if (!img || !img.naturalWidth || !img.naturalHeight) return
  const canvas = document.createElement('canvas')
  canvas.width = img.naturalWidth
  canvas.height = img.naturalHeight
  const context = canvas.getContext('2d')
  if (!context) return toast('无法复制图片，请复制 Data URL')
  context.drawImage(img, 0, 0)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) return toast('无法复制图片，请复制 Data URL')
  await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
  toast('已复制图片')
}
const bodyMenu = (event: MouseEvent) => {
  if (event.target instanceof HTMLInputElement) return
  if (image.value && !broken.value) {
    const img = raster.value
    // 控制转换成 PNG 时的临时像素内存。Data URL 始终保留采集到的原始图片。
    const canCopy = img?.naturalWidth && img.naturalHeight && img.naturalWidth * img.naturalHeight <= 16777216
    return openMenu(
      event,
      '图片',
      [
        Boolean(canCopy) && { label: '复制图片', icon: ImageIcon, run: copyImage },
        copyItem('复制图片地址', url),
        copyItem('复制 Data URL', image.value)
      ],
      [
        {
          label: zoomed.value ? '适应窗口' : '原始尺寸',
          icon: zoomed.value ? ZoomOut : ZoomIn,
          run: () => {
            zoomed.value = !zoomed.value
          }
        }
      ]
    )
  }
  if (!source.value) return
  const selection = selectedText(event)
  const token = event.target instanceof HTMLElement ? event.target.dataset.jsonOffset : undefined
  const field = json.value && token !== undefined ? jsonField(displayed.value, Number(token)) : undefined
  openMenu(
    event,
    title,
    [
      selection ? copyItem('复制选中内容', selection, 'Ctrl+C') : false,
      field?.name !== undefined ? copyItem('复制字段名', field.name) : false,
      field && { label: '复制字段值', icon: Copy, run: () => copy(field.read()) }
    ],
    [
      json.value ? copyItem('复制格式化 JSON', json.value) : false,
      copyItem('复制完整原文', source.value),
      script.value.map ? copyItem('仅复制脚本', script.value.code) : false,
      script.value.map ? copyItem('复制 Source Map', script.value.map) : false
    ],
    [
      !!(json.value || form.value) && {
        label: raw.value ? (json.value ? '格式化 JSON' : '查看参数') : '查看原文',
        icon: raw.value ? Braces : Text,
        run: () => {
          raw.value = !raw.value
        }
      },
      editLabel ? { label: editLabel, icon: Pencil, run: () => emit('edit') } : false
    ]
  )
}
</script>
<style lang="less" scoped>
.view--body-viewer {
  .bar,
  .label,
  .actions,
  .segments,
  .dimensions,
  .hint,
  .source-map .summary {
    display: flex;
    align-items: center;
  }
  .bar {
    flex-wrap: wrap;
    gap: 6px;
    min-height: 28px;
    margin-bottom: 8px;
  }
  .label {
    gap: 6px;
  }
  .title {
    font: 600 13px/20px var(--body);
  }
  .format {
    font: 500 11px/17px var(--mono);
    color: var(--muted);
    background: var(--soft);
    padding: 0 5px;
    border-radius: 4px;
    max-width: 110px;
    .ellipsis();
  }
  .actions {
    gap: 6px;
    margin-left: auto;
    flex-wrap: wrap;
  }
  .pending {
    font: 12px/20px var(--body);
    color: var(--muted);
  }
  .segments {
    padding: 2px;
    gap: 2px;
    background: var(--soft);
    border-radius: 7px;
  }
  .option {
    .action();
    padding: 2px 8px;
    min-height: 22px;
    font: 12px/18px var(--body);
    color: var(--muted);
    border-radius: 5px;
    &[aria-pressed='true'] {
      background: white;
      color: var(--ink);
      box-shadow: var(--segment-shadow);
    }
  }
  .copy-btn {
    .icon-btn();
    width: 26px;
    min-height: 26px;
  }
  .picture {
    border: var(--hairline);
    border-radius: 10px;
    overflow: hidden;
  }
  .canvas {
    overflow: auto;
    max-height: min(48vh, 520px);
    background: repeating-conic-gradient(#f1f1f1 0 25%, #fff 0 50%) 0 0/20px 20px;
    .image-btn {
      display: flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      min-height: 125px;
      padding: 16px;
      cursor: zoom-in;
      img {
        display: block;
        max-width: 100%;
        max-height: min(38vh, 400px);
        object-fit: contain;
      }
    }
    &.is-zoomed .image-btn {
      width: max-content;
      min-width: 100%;
      cursor: zoom-out;
      img {
        max-height: none;
        max-width: none;
      }
    }
  }
  .dimensions {
    justify-content: space-between;
    padding: 4px 6px 4px 12px;
    font: 12px/18px var(--mono);
    color: var(--muted);
    border-top: var(--hairline);
  }
  .zoom-btn {
    .action();
    min-height: 24px;
    font-size: 12px;
    padding: 2px 7px;
  }
  .hint {
    gap: 7px;
    padding: 6px 0;
    color: var(--muted);
    font: 12px/18px var(--body);
  }
  .source-map {
    margin-top: 5px;
    .summary {
      cursor: pointer;
      gap: 5px;
      color: var(--muted);
      font: 12px/22px var(--body);
      width: max-content;
      user-select: none;
      &:hover {
        color: var(--ink);
      }
    }
    &[open] .summary {
      margin-bottom: 4px;
      svg {
        transform: rotate(90deg);
      }
    }
    .size {
      color: var(--subtle);
      font: 11px/18px var(--mono);
    }
  }
}
</style>
