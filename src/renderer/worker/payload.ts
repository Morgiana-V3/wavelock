/** 只处理用户选中的大段文本。切换记录时由详情页终止工作线程。 */
import { prettyJson } from '@/renderer/tool/payload'

self.onmessage = ({ data }: MessageEvent<{ text: string; allowScalar: boolean }>) => {
  self.postMessage(prettyJson(data.text, data.allowScalar))
}
