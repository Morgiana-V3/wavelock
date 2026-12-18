/** 侧栏开关控制本机代理的 HTTPS 能力。根证书、最近站点和本次选中的范围各自独立。 */
import { computed, ref } from 'vue'
import { getHttpsSite, getRuleSites, localSite, parseProject, httpsLimit } from '@/module/https'
import { workbench } from '@/renderer/store/workbench'

const { state, rules, isBusy, httpsError, isHttpsOpen, run, runHttps, portError, isSettingsOpen } = workbench
const panel = ref<'root' | 'sites'>('root')
const stage = ref('')
const scopeDraft = ref('')
const followRules = ref(true)
const lastFollow = ref(true)
const isStandby = ref(false)
const isAllowed = computed(() => Boolean(state.value?.https.isEnabled || isStandby.value))
const ruleSites = computed(() => getRuleSites(rules.value))
const scope = computed(() => {
  const manual = parseProject(scopeDraft.value)
  const sites = followRules.value ? [...new Set([...manual.sites, ...ruleSites.value])] : manual.sites
  const error =
    sites.length > httpsLimit.sites
      ? `已选 ${sites.length} 个站点，超过 ${httpsLimit.sites} 个。请关闭跟随，手动选择需要的站点。`
      : manual.error
  return { ...manual, sites, error, manualSites: manual.sites }
})
const lastScope = ref('')
const clientFingerprint = ref('')
const hasClientTrust = computed(
  () => !!clientFingerprint.value && clientFingerprint.value === state.value?.https.certificate?.fingerprint
)
const retryHttps = ref(false)

const close = () => {
  if (isBusy.value) return
  if (isHttpsOpen.value && retryHttps.value) {
    portError.value = ''
    retryHttps.value = false
  }
  isHttpsOpen.value = false
  httpsError.value = ''
}
const show = (next: 'root' | 'sites') => {
  panel.value = next
  isHttpsOpen.value = true
}
/** 工作台重载时按主进程已确认的范围恢复，避免丢掉正在运行的项目。 */
const currentScope = () => {
  const https = state.value?.https
  if (!https?.isEnabled) return lastScope.value
  return https.manualSites
    .map((site) => {
      if (site === localSite && https.preview) return https.preview.target
      return site
    })
    .join('\n')
}
const restore = () => {
  scopeDraft.value = currentScope()
  const https = state.value?.https
  followRules.value = https?.isEnabled ? https.followsRules : lastFollow.value
}
const resetErrors = () => {
  httpsError.value = ''
  portError.value = ''
  retryHttps.value = false
}
const manage = () => {
  if (isBusy.value) return
  resetErrors()
  restore()
  show('root')
}

/** 从规则或请求打开时只回填来源，不带入请求路径或参数，也不会离开原页面。 */
const openSites = (value?: string) => {
  if (isBusy.value) return
  resetErrors()
  restore()
  if (value && !isAllowed.value) followRules.value = false
  const site = getHttpsSite(value ?? '')
  if (site && !scope.value.sites.includes(site)) {
    scopeDraft.value = [scopeDraft.value, site].filter(Boolean).join('\n')
  }
  show('sites')
}

const activate = async () => {
  const current = state.value
  const certificate = current?.https.certificate
  const { manualSites, error, local } = scope.value
  if (!current || !certificate || error) return
  const isRunning = current.proxy.isRunning
  stage.value = '正在启动代理…'
  if (!isRunning) {
    const started = await run({ kind: 'startProxy' }, (message) => {
      portError.value = message
    })
    if (!started) {
      retryHttps.value = true
      isHttpsOpen.value = true
      return
    }
  }
  retryHttps.value = false
  stage.value = local ? '正在连接本地服务…' : '正在开启 HTTPS…'
  const confirmed = await runHttps({
    kind: 'enableHttps',
    fingerprint: certificate.fingerprint,
    clientTrust: hasClientTrust.value && !certificate.isTrusted,
    sites: manualSites,
    followRules: followRules.value,
    project: local?.href
  })
  if (!confirmed) {
    if (!isRunning) await run({ kind: 'stopProxy' })
    const info = state.value?.https.certificate
    const needsTrust = !info || info.expiresAt <= Date.now() || (!info.isTrusted && !hasClientTrust.value)
    show(needsTrust ? 'root' : 'sites')
    return
  }

  lastScope.value = manualSites.map((site) => (site === localSite && local ? local.href : site)).join('\n')
  lastFollow.value = followRules.value
  isStandby.value = false
  close()
}

/** 应用本机选择，复用已信任的根证书。连接前不向项目服务器发出请求。 */
const applyScope = async () => {
  if (isBusy.value || !state.value) return
  const { sites, error } = scope.value
  if (error) {
    show('sites')
    return
  }
  try {
    const certificate = state.value.https.certificate
    if (!certificate || certificate.expiresAt <= Date.now()) {
      show('root')
      return
    }
    if (certificate.isTrusted === null && !hasClientTrust.value) await runHttps({ kind: 'checkCertificate' })
    if (!state.value.https.certificate?.isTrusted && !hasClientTrust.value) {
      show('root')
      return
    }

    if (certificate.isLegacy && sites.some((site) => !certificate.sites.includes(site))) {
      show('root')
      return
    }
    await activate()
  } finally {
    stage.value = ''
  }
}

const create = async () => {
  if (isBusy.value) return false
  if (state.value?.https.certificate) return true
  stage.value = '正在生成根证书…'
  try {
    return await runHttps({ kind: 'createRoot' })
  } finally {
    stage.value = ''
  }
}

/** 只有用户点击「安装并继续」才请求修改 Windows 的信任库。 */
const install = async () => {
  if (!(await create())) return
  const fingerprint = state.value?.https.certificate?.fingerprint
  if (!fingerprint) return
  stage.value = '等待 Windows 确认…'
  try {
    if (!(await runHttps({ kind: 'installCertificate', fingerprint }))) return
    clientFingerprint.value = ''
    await applyScope()
  } finally {
    stage.value = ''
  }
}
const useClient = async () => {
  const fingerprint = state.value?.https.certificate?.fingerprint
  if (!fingerprint) return
  clientFingerprint.value = fingerprint
  await applyScope()
}
/** 只恢复已确认的选择。停止代理后可重新启动，显式关掉 HTTPS 则不会再自动开启。 */
const toggle = async () => {
  if (!state.value || isBusy.value) return
  resetErrors()
  if (isStandby.value) {
    isStandby.value = false
    return
  }
  restore()
  if (state.value.https.isEnabled) {
    lastScope.value = scopeDraft.value
    lastFollow.value = followRules.value
    await runHttps({ kind: 'disableHttps' })
    return
  }
  await applyScope()
}
const stopProxy = async () => {
  const previous = state.value?.https
  if (previous?.isEnabled) {
    lastScope.value = currentScope()
    lastFollow.value = previous.followsRules
  }
  if (await run({ kind: 'stopProxy' })) isStandby.value = Boolean(previous?.isEnabled)
}
const startProxy = async (isAutomatic = false) => {
  if (!(await run({ kind: 'startProxy', isAutomatic }))) return false
  isSettingsOpen.value = false
  if (isStandby.value) {
    isStandby.value = false
    restore()
    await applyScope()
  }
  return true
}
const retry = async () => {
  if (isBusy.value) return
  if (
    !(await run({ kind: 'startProxy', isAutomatic: true }, (message) => {
      portError.value = message
    }))
  )
    return
  if (retryHttps.value) await applyScope()
}
const clearRoot = () => {
  lastScope.value = ''
  lastFollow.value = true
  isStandby.value = false
  clientFingerprint.value = ''
  retryHttps.value = false
}

/** 外部操作完成后，以主进程已经生效的范围为准，避免复用上次草稿。 */
const syncAccess = () => {
  isStandby.value = false
  retryHttps.value = false
  const https = state.value?.https
  if (!https?.certificate) return clearRoot()
  if (https.isEnabled) {
    lastScope.value = currentScope()
    lastFollow.value = https.followsRules
  }
}

/** 工作台各视图共用同一组证书和调试范围操作。 */
const useHttps = () => ({
  panel,
  stage,
  scope,
  scopeDraft,
  hasClientTrust,
  manage,
  openSites,
  close,
  create,
  install,
  useClient,
  clearRoot,
  syncAccess,
  toggle,
  followRules,
  ruleSites,
  isAllowed,
  isStandby,
  startProxy,
  stopProxy,
  applyScope,
  retry,
  isRetrying: retryHttps
})
export { useHttps }
