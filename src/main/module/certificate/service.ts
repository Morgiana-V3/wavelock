/** 管理本机根证书、HTTPS 开关和调试范围。恢复前重新验证根证书和当前规则。 */
import { randomUUID, X509Certificate } from 'node:crypto'
import { readFile, unlink, lstat, rename } from 'node:fs/promises'
import { file } from '@/main/lib/file'
import { problem, getErrorCode } from '@/main/lib/result'
import { address as formatAddress } from '@/main/module/capture'
import { getLocalProject, localSite, httpsLimit } from '@/module/https'
import type { Destination } from '@/module/export'
import type { HttpsCommand, HttpsState, CertificateInfo } from '@/module/https'
import { createPreference, type Selection } from './preference'
import {
  createRoot,
  addSites,
  getSites,
  issue,
  wipe,
  schema,
  type Vault,
  type SiteIdentity,
  type Bundle
} from './identity'

type CertificatePlatform = {
  path: string
  vault: Vault
  updateTrust: (options: { root: X509Certificate; isTrusted: boolean; signal: AbortSignal }) => Promise<void>
  isTrusted: (root: X509Certificate) => Promise<boolean | null>
  show: (root: X509Certificate) => Promise<void>
  exportRoot: (root: X509Certificate, destination: Destination) => Promise<void>
  showManager: () => Promise<void>
  publicPath: (root: X509Certificate) => string
}

type ConnectionEvents = {
  onSecure: () => void
  onFailure: (site: string) => void
}
type Options = {
  platform: CertificatePlatform
  activate: (
    identity: SiteIdentity[],
    events: ConnectionEvents,
    project?: URL
  ) => Promise<{ close: () => void; preview?: URL; renew: (identities: SiteIdentity[]) => void }>
  getRuleSites?: () => string[]
  onChange: () => void
  notify: (message: string) => void
}

const createCertificateService = async ({ platform, activate, onChange, notify, getRuleSites }: Options) => {
  let selection: Selection | undefined
  let bundle: Bundle | undefined
  let info: CertificateInfo | null = null
  let warning = ''
  let connections = 0
  let selectedSites: string[] = []
  let activeSites: string[] = []
  let preview: HttpsState['preview'] = null
  let projectUrl: URL | undefined
  let startedAt: number | null = null
  let active: Awaited<ReturnType<Options['activate']>> | undefined
  let leafExpiry = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let isDamaged = false
  let latestCheck = 0
  const controller = new AbortController()
  const { path, vault } = platform
  const preference = createPreference(path, vault)
  let restoreOnLaunch = false

  const snapshot = (): HttpsState => ({
    certificate: info,
    isDamaged,
    followsRules: selection?.followRules === true,
    manualSites: selection?.sites ?? [],
    selectedSites,
    activeSites,
    preview,
    startedAt,
    isEnabled: Boolean(active),
    isStandby: !active && Boolean(selection),
    standbyProject: !active && selection?.project ? getLocalProject(selection.project)?.origin : undefined,
    warning,
    connections
  })
  const ensureCertificate = (fingerprint?: string) => {
    if (!bundle || !info || (fingerprint !== undefined && info.fingerprint !== fingerprint)) {
      throw problem('CERT_NOT_READY', '调试证书不可用，请重新确认当前证书。')
    }
    return { saved: bundle, summary: info, root: new X509Certificate(bundle.root) }
  }

  const setBundle = (value: Bundle) => {
    const root = new X509Certificate(value.root)
    const isTrusted = info?.fingerprint === root.fingerprint256 ? info.isTrusted : null
    info = {
      name: root.subject.replace(/^CN=/, ''),
      fingerprint: root.fingerprint256,
      sites: getSites(value, vault),
      isLegacy: value.version === 1,
      expiresAt: Date.parse(root.validTo),
      isTrusted
    }
    bundle = value
    warning = ''
  }
  const disable = (standby = false) => {
    clearTimeout(timer)
    active?.close()
    active = undefined
    if (!standby) selection = undefined
    selectedSites = []
    leafExpiry = 0
    activeSites = []
    preview = null
    projectUrl = undefined
    startedAt = null
    connections = 0
    if (bundle) warning = ''
    onChange()
  }

  const check = async () => {
    const { summary, root, saved } = ensureCertificate()
    const checkId = ++latestCheck
    const trusted = await platform.isTrusted(root).catch((error) => {
      console.warn('无法查询调试证书', getErrorCode(error))
      return null
    })
    if (bundle !== saved || checkId !== latestCheck || controller.signal.aborted) return null
    info = { ...summary, isTrusted: trusted }
    onChange()
    return trusted
  }

  try {
    const metadata = await lstat(path)
    if (!metadata.isFile()) throw new Error('证书材料不是普通文件')
    if (metadata.size > 512 * 1024) throw new Error('证书文件过大')
    const data = schema.parse(await file.readJson(path))
    setBundle(data)
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') {
      isDamaged = true
      warning = '本机证书材料无法解密或校验。已保留原文件，请检查登录的系统用户和本机配置。'
    }
  }

  const remember = async (running: boolean) => {
    if (!selection) return
    try {
      await preference.save(selection, running)
    } catch {
      notify('无法保存 HTTPS 开关，请检查本机数据目录。')
    }
  }
  const forget = async () => {
    disable()
    await preference.clear().catch(() => notify('HTTPS 已关闭，但无法清除上次的启动设置。'))
  }
  const loadPreference = async (summary: CertificateInfo) => {
    try {
      const saved = await preference.read(summary.fingerprint)
      if (!saved || summary.expiresAt <= Date.now()) return
      selection = saved.selection
      restoreOnLaunch = saved.running
    } catch {
      notify('无法读取 HTTPS 偏好，请重新打开「允许 HTTPS」。')
    }
  }
  if (bundle) {
    await loadPreference(ensureCertificate().summary)
    if (!restoreOnLaunch) void check()
  }

  /** 先比对当前证书，再由系统决定是否接受变更。只有复查通过才继续。 */
  const updateTrust = async ({
    fingerprint,
    kind
  }: Extract<HttpsCommand, { kind: 'installCertificate' | 'removeTrust' }>) => {
    const trusted = kind === 'installCertificate'
    const { root, summary } = ensureCertificate(fingerprint)
    if (active) throw problem('HTTPS_RUNNING', '请先关闭「允许 HTTPS」，再管理证书信任。')
    if (trusted && Date.now() >= summary.expiresAt) throw problem('CERT_EXPIRED', '证书已过期，请重新生成。')
    const previous = await check()
    if (previous === trusted) {
      if (!trusted) await forget()
      return
    }
    if (previous === null)
      throw problem('STORE_UNAVAILABLE', '无法核对当前用户证书库。请检查权限或手动处理。')
    controller.signal.throwIfAborted()
    try {
      await platform.updateTrust({ root, isTrusted: trusted, signal: controller.signal })
    } catch (error) {
      console.warn('证书信任变更未完成', getErrorCode(error))
    }
    controller.signal.throwIfAborted()
    if ((await check()) !== trusted) {
      if (trusted) throw problem('TRUST_DECLINED', '安装已取消或未获系统许可。可重试或手动安装。')
      throw problem('UNTRUST_FAILED', '未能确认已移除信任，请在系统的证书管理工具中核对。')
    }
    if (!trusted) {
      await forget()
      notify('已移除此证书在当前系统用户下的信任。')
    }
  }

  /** 每天检查到期时间。在会话持续运行时替换 TLS 上下文，已有连接和临时修改保持生效。 */
  const scheduleExpiry = () => {
    clearTimeout(timer)
    if (!info || !active) return
    const deadline = Math.min(info.expiresAt, leafExpiry || Infinity)
    const left = deadline - Date.now()
    if (left <= 0) {
      disable()
      warning = '根证书已过期，「允许 HTTPS」已关闭。'
      onChange()
      return
    }
    timer = setTimeout(renew, Math.min(left, 86_400_000))
    timer.unref()
  }

  const renew = async () => {
    const session = active
    const current = bundle
    if (!info || !session || !current) return
    const threshold = Date.now() + httpsLimit.renewBeforeDays * 86_400_000
    if (
      current.version === 1 ||
      !leafExpiry ||
      threshold < leafExpiry ||
      leafExpiry >= info.expiresAt ||
      Date.now() >= info.expiresAt
    ) {
      scheduleExpiry()
      return
    }
    try {
      const identities = await issue({
        bundle: current,
        sites: selectedSites,
        vault,
        signal: controller.signal
      })
      try {
        if (session !== active || controller.signal.aborted) return
        session.renew(identities)
        leafExpiry = Date.parse(new X509Certificate(identities[0].cert).validTo)
        warning = ''
      } finally {
        wipe(identities)
      }
    } catch (error) {
      if (session !== active || controller.signal.aborted) return
      console.warn('站点证书更新失败', getErrorCode(error))
      warning = '站点证书暂时无法更新，可关闭后重新打开 HTTPS。'
    }
    onChange()
    scheduleExpiry()
  }

  /** 手动指定的站点与当前环境的规则来源去重，始终按具体域名和端口处理。 */
  const resolveSites = (input: Selection) =>
    input.followRules ? [...new Set([...input.sites, ...(getRuleSites?.() ?? [])])] : input.sites

  const enable = async (input: Selection) => {
    const { fingerprint, clientTrust, project: address } = input
    const sites = resolveSites(input)
    if (sites.length > httpsLimit.sites)
      throw problem('TOO_MANY_SITES', `HTTPS 最多同时调试 ${httpsLimit.sites} 个站点，请调整范围。`)
    const { summary, saved } = ensureCertificate(fingerprint)
    const project = address ? getLocalProject(address) : undefined
    if (address && (!project || !input.sites.includes(localSite)))
      throw problem('BAD_PROJECT', '本地项目需要使用回环地址并选中对应证书。')
    const additions = sites.filter((site) => !summary.sites.includes(site))
    if (saved.version === 1 && additions.length)
      throw problem('LEGACY_ROOT', '添加站点前，请先更换旧版根证书。')
    if (Date.now() >= summary.expiresAt) throw problem('CERT_EXPIRED', '证书已过期，请先移除旧证书。')
    if (!clientTrust && !(await check()))
      throw problem('NOT_TRUSTED', '未检测到当前用户信任。请先安装证书，或确认要调试的软件已单独信任它。')
    controller.signal.throwIfAborted()
    // 来源只来自本机工作台的明确选择。代理收到的 CONNECT 请求不能自动扩大范围。
    const next = saved.version === 2 && additions.length ? addSites(saved, vault, additions) : saved
    const identities = await issue({ bundle: next, sites, vault, signal: controller.signal })
    try {
      controller.signal.throwIfAborted()
      const session = await activate(
        identities,
        {
          onSecure: () => {
            connections++
            warning = ''
            onChange()
          },
          onFailure: (site) => {
            warning =
              site +
              ' 握手未完成。请检查客户端证书信任和代理设置。使用固定证书或双向认证的应用需由开发方提供调试配置。'
            onChange()
          }
        },
        project
      )
      if (controller.signal.aborted) {
        session.close()
        return
      }
      if (!active) startedAt = Date.now()
      const scopeChanged =
        sites.length !== selectedSites.length || sites.some((site) => !selectedSites.includes(site))
      if (scopeChanged || projectUrl?.href !== session.preview?.href) connections = 0
      active = session
      selection = { ...input, sites: [...input.sites] }
      selectedSites = [...sites]
      leafExpiry = identities.length
        ? Math.min(...identities.map((item) => Date.parse(new X509Certificate(item.cert).validTo)))
        : 0
      projectUrl = undefined
      preview = null
      if (project && session.preview) {
        projectUrl = session.preview
        preview = { origin: projectUrl.origin, target: project.origin, url: formatAddress(projectUrl) }
      }
      activeSites = identities.map((item) =>
        item.site === localSite && preview ? preview.origin : item.site
      )
      warning = ''
      if (saved !== next) setBundle(next)
      scheduleExpiry()
    } finally {
      wipe(identities)
    }

    // 仅在成功接入后记住新来源。若本地存储暂时不可写，本次会话仍可调试。
    if (saved !== next) {
      try {
        await file.writeJson(path, next)
      } catch (error) {
        console.warn('无法保存最近调试的站点', getErrorCode(error))
        notify('HTTPS 已开启，但站点没能保存，下次启动需要重新选择。')
      }
    }
  }

  const suspend = async () => {
    const temporary = selection?.remember && !selection.clientTrust ? undefined : selection
    disable(true)
    if (temporary) {
      // Agent 的「允许本次」在停止时结束，不能把临时范围带到下次启动。
      try {
        selection = (await preference.read(temporary.fingerprint))?.selection
      } catch {
        selection = undefined
        notify('无法读取原先的 HTTPS 范围，请重新打开「允许 HTTPS」。')
      }
    }
    await remember(false)
  }
  const resume = async () => {
    if (!selection || active) return
    try {
      await enable(selection)
      await remember(true)
    } catch (error) {
      await forget()
      throw error
    }
  }

  /** 只有主动开启跟随时才使用规则来源。切换环境后不能继续解密上一个环境的站点。 */
  const syncRules = async () => {
    if (!active || !selection?.followRules) return
    const next = resolveSites(selection)
    if (next.length === selectedSites.length && next.every((site) => selectedSites.includes(site))) return
    try {
      await enable(selection)
    } catch (error) {
      await forget()
      console.warn('HTTPS 规则同步失败', getErrorCode(error))
      notify(
        next.length > httpsLimit.sites
          ? `已保存规则。站点超过 ${httpsLimit.sites} 个，HTTPS 已关闭，请调整 HTTPS 范围。`
          : '已保存规则。HTTPS 范围更新失败，已关闭 HTTPS，请检查证书后重新开启。'
      )
    }
  }

  /** 写入前校验证书与加密材料的绑定，失败时保留原来的信任和站点范围。 */
  const saveBundle = async (value: Bundle) => {
    getSites(value, vault)
    controller.signal.throwIfAborted()
    await file.writeJson(path, value)
    setBundle(value)
  }

  /** 只有旧格式或已到期的根证书需要更换。更换前先确认用户已撤销旧信任。 */
  const replaceRoot = async (fingerprint: string) => {
    const { summary } = ensureCertificate(fingerprint)
    if (active) throw problem('HTTPS_RUNNING', '请先关闭「允许 HTTPS」再更换根证书。')
    if (!summary.isLegacy && Date.now() < summary.expiresAt)
      throw problem('ROOT_CURRENT', '当前根证书可直接复用。')
    if ((await check()) !== false) throw problem('STILL_TRUSTED', '更换前，请先移除旧证书的信任。')
    const root = await createRoot(vault)
    await forget()
    const keepSites = summary.isLegacy && Date.now() < summary.expiresAt
    await saveBundle(keepSites ? addSites(root, vault, summary.sites) : root)
    await check()
  }

  const remove = async (fingerprint: string) => {
    const { root } = ensureCertificate(fingerprint)
    await forget()
    const status = await check()
    if (status !== false) throw problem('STILL_TRUSTED', '请先在「管理证书」中移除信任，然后重新检测。')
    const publicPath = platform.publicPath(root)
    try {
      if ((await readFile(publicPath)).equals(root.raw)) await unlink(publicPath)
    } catch (error) {
      if (getErrorCode(error) !== 'ENOENT') throw error
    }
    await unlink(path)
    info = null
    bundle = undefined
    warning = ''
    notify('已删除本机根证书、加密密钥和站点记录。')
  }

  const run = async (command: HttpsCommand) => {
    switch (command.kind) {
      case 'archiveDamagedCertificate': {
        if (!isDamaged || bundle || !(await lstat(path)).isFile()) {
          throw problem('CANNOT_ARCHIVE', '当前没有可备份的损坏证书文件。')
        }
        await rename(path, path + '.' + randomUUID() + '.bak')
        isDamaged = false
        warning = ''
        notify('原文件已在数据目录中备份，系统的信任设置未改变。')
        return
      }
      case 'createRoot':
        if (bundle || isDamaged) throw problem('ALREADY_ISSUED', '本机已有根证书，请先检查现有证书。')
        await saveBundle(await createRoot(vault))
        await check()
        return
      case 'replaceRoot':
        return replaceRoot(command.fingerprint)
      case 'installCertificate':
      case 'removeTrust':
        return updateTrust(command)
      case 'showCertificate':
        return platform.show(ensureCertificate().root)
      case 'showCertificateManager':
        return platform.showManager()
      case 'exportCertificate':
        await platform.exportRoot(ensureCertificate().root, command.destination)
        notify('已导出公开证书，不含私钥。')
        return
      case 'checkCertificate':
        await check()
        return
      case 'enableHttps':
        await enable(command)
        return remember(true)
      case 'disableHttps':
        return forget()
      case 'removeCertificate':
        return remove(command.fingerprint)
    }
  }
  /** 只给证书检查用的本机临时证书，不加入调试范围，也不保存。 */
  const issueCheck = async (address = '127.0.0.1') => {
    const { saved } = ensureCertificate()
    if (saved.version === 1) throw problem('LEGACY_ROOT', '检查证书前，请先更换旧版根证书。')
    const site = 'https://' + address
    const [identity] = await issue({
      bundle: addSites(saved, vault, [site]),
      sites: [site],
      vault,
      signal: controller.signal
    })
    return identity!
  }
  const dispose = () => {
    controller.abort()
    disable()
  }
  return {
    issueCheck,
    publicRoot: () => ensureCertificate().root.raw,
    run,
    snapshot,
    syncRules,
    restoreOnLaunch,
    suspend,
    resume,
    disable,
    dispose,
    getProjectUrl: () => projectUrl?.href
  }
}

export type { CertificatePlatform, ConnectionEvents }
export { createCertificateService }
