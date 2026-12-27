/** 加载工作台（或独立分离的调试浏览器窗口）和统一的桌面视觉样式。 */
import { createApp } from 'vue'
import DetachedBrowser from './page/DetachedBrowser.vue'
import Workbench from './page/Workbench.vue'
import './style/global.less'
import './style/theme.less'
import './style/form.less'
import './style/tooltip.less'

const isDetachedBrowser = new URLSearchParams(window.location.search).get('detached-browser') === '1'
createApp(isDetachedBrowser ? DetachedBrowser : Workbench).mount('#app')
