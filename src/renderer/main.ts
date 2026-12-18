/** 加载工作台和统一的桌面视觉样式。 */
import { createApp } from 'vue'
import Workbench from './page/Workbench.vue'
import './style/global.less'
import './style/theme.less'
import './style/form.less'
import './style/tooltip.less'

createApp(Workbench).mount('#app')
