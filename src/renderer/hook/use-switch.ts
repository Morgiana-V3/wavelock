/** 开关点下去立刻移动，等主进程完成后再以实际状态为准。失败时自动退回。 */
import { computed, ref } from 'vue'

const useSwitch = (read: () => boolean, act: () => unknown) => {
  const goal = ref<boolean>()
  const isOn = computed(() => goal.value ?? read())
  const isMoving = computed(() => goal.value !== undefined)
  const flip = async () => {
    if (isMoving.value) return
    goal.value = !read()
    try {
      await act()
    } finally {
      goal.value = undefined
    }
  }
  return { isOn, isMoving, flip }
}

export { useSwitch }
