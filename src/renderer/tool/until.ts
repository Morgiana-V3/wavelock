import { watch } from 'vue'

/** 等到条件成立。条件已经成立时立即继续。 */
const until = (check: () => boolean) =>
  new Promise<void>((resolve) => {
    const stop = watch(
      check,
      (isReady) => {
        if (!isReady) return
        resolve()
        queueMicrotask(() => stop())
      },
      { immediate: true }
    )
  })

export { until }
