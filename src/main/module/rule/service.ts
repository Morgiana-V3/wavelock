/** 维护环境、端口和规则。提交时先原子写盘再切换内存中的生效版本。 */
import { randomUUID } from 'node:crypto'
import { limit } from '@/config/limit'
import { file } from '@/main/lib/file'
import { getErrorCode, problem } from '@/main/lib/result'
import {
  legacySchema,
  oldDemo,
  settingsSchema,
  type Mutation,
  type Rule,
  type Settings
} from '@/module/rule/dto'
import { editLine, formatLine, formatRuleText } from '@/module/rule/document'
import { addLogRules } from '@/module/rule/log'
import { createEngine } from '@/main/module/engine'
import { projectRows } from './projection'

type Override = {
  id: string
  label: string
  text: string
  rules: Rule[]
  createdAt: number
  expiresAt: number
}

const initial = (): Settings => {
  const id = randomUUID()
  return {
    profiles: [{ id, name: '默认环境', rules: [], ruleText: '' }],
    activeId: id,
    port: limit.proxyPort,
    isRecordingAll: false
  }
}

/** 旧环境仅首次转换，普通备注、换行与停用状态随原位置保留。 */
const migrateText = (rules: Rule[], layout?: string) => {
  if (!layout) return formatRuleText(rules)
  let index = 0
  const lines = layout.split(/\r?\n/).map((line) => {
    const next = rules[index]
    if (!next || !line.trim() || /^\s*##/.test(line)) return line
    const content = line.replace(/^\s*(?:#|\/\/)?\s*/, '')
    const address = content
      .replace(/^(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+/, '')
      .replace(/^[=+]+/, '')
    if (!address.startsWith(next.site)) return line
    index++
    const note = content.match(/\s+#[^"]*$/)?.[0] ?? ''
    return (line.match(/^\s*/)?.[0] ?? '') + formatLine(next) + note
  })
  return index === rules.length ? lines.join('\n') : formatRuleText(rules)
}

const readSettings = async (path: string, legacyPath?: string, previousPath?: string, firstPath?: string) => {
  for (const location of [path, previousPath, firstPath]) {
    if (!location) continue
    const raw = await file.readJson(location)
    if (raw === undefined) continue
    const stored = settingsSchema.parse(raw)
    // 第三版只存原文。旧引擎写入的格式名不同，按文档结构识别，避免把原文当作空表单迁移。
    const native =
      raw &&
      typeof raw === 'object' &&
      'profiles' in raw &&
      Array.isArray(raw.profiles) &&
      raw.profiles.every((profile) => !('rules' in profile))
    for (const profile of stored.profiles) {
      if (!native) profile.ruleText = migrateText(profile.rules, profile.ruleText)
      else if (profile.ruleText === undefined) throw problem('BAD_SETTINGS', '缺少规则原文。')
    }
    return stored
  }
  const settings = initial()
  const old = legacyPath ? await file.readJson(legacyPath) : undefined
  if (old !== undefined) {
    const legacy = legacySchema.parse(old)
    const profile = settings.profiles[0]
    profile.rules = legacy.rules.map(({ scope, rule }) => ({
      ...rule,
      site: scope === oldDemo.scope ? oldDemo.host : scope
    }))
    profile.ruleText = formatRuleText(profile.rules)
  }
  return settings
}

/** 磁盘只存原文，绝不根据列表重新拼装整个文档。 */
const serialize = (settings: Settings) => ({
  ...settings,
  format: 'wavelock',
  profiles: settings.profiles.map(({ id, name, ruleText }) => ({ id, name, ruleText: ruleText ?? '' }))
})

const createRuleService = async (
  path: string,
  legacyPath?: string,
  previousPath?: string,
  firstPath?: string
) => {
  let settings = initial()
  let warning = ''
  try {
    settings = await readSettings(path, legacyPath, previousPath, firstPath)
  } catch (error) {
    console.error('设置读取失败', getErrorCode(error))
    warning = '设置读取失败。已保留原文件，本次配置仅在内存生效。'
  }
  const engine = createEngine()
  engine.pages.watch(settings.isWatchingPages !== false)
  let revision = 0
  /** 临时覆盖只在内存生效，按新到旧前置于当前环境，重启或到期后自动消失。 */
  let overrides: Override[] = []
  let merged: { base: Rule[]; list: Override[]; rules: Rule[] } | undefined
  const overlay = (list = overrides) => list.map((item) => item.text).join('\n')
  const effective = (text: string, list = overrides) => {
    const head = overlay(list)
    return head ? head + '\n' + text : text
  }
  const getProfile = (value = settings) => value.profiles.find((item) => item.id === value.activeId)!
  const preview = async (text: string, previous: Rule[] = []) => projectRows(engine.project(text), previous)
  try {
    for (const item of settings.profiles) item.rules = await preview(item.ruleText ?? '', item.rules)
    await engine.apply(effective(getProfile().ruleText ?? ''))
  } catch (error) {
    engine.close()
    throw error
  }

  const commit = async (next: Settings) => {
    const output = serialize(next)
    if (Buffer.byteLength(JSON.stringify(output, null, 2)) > limit.settingsBytes)
      throw problem('SETTINGS_TOO_LARGE', '配置超过 8 MB，请缩短规则或移除不用的内容。')
    const previous = getProfile()
    const current = getProfile(next)
    const changed = previous.rules !== current.rules || previous.id !== next.activeId
    if (!warning) await file.writeJson(path, output)
    if (changed) {
      try {
        await engine.apply(effective(current.ruleText ?? ''))
      } catch (error) {
        if (!warning) await file.writeJson(path, serialize(settings))
        throw error
      }
      revision++
    }
    settings = next
    engine.pages.watch(settings.isWatchingPages !== false)
  }
  const saveText = async (text: string, previous = getProfile().rules) => {
    const ruleText = text.replace(/\r\n?/g, '\n')
    if (ruleText === getProfile().ruleText) return
    const rules = await preview(ruleText, previous)
    const profiles = settings.profiles.map((item) =>
      item.id === settings.activeId ? { ...item, rules, ruleText } : item
    )
    await commit({ ...settings, profiles })
  }

  const applyOverrides = async (next: Override[]) => {
    await engine.apply(effective(getProfile().ruleText ?? '', next))
    overrides = next
  }
  /** 校验后前置一段临时规则。不支持的指令、空内容和超出数量都会被拒绝。 */
  const addOverride = async (input: { text: string; label?: string; ttlMs: number }) => {
    const text = input.text.replace(/\r\n?/g, '\n').trim()
    const rules = await preview(text)
    if (!rules.length) throw problem('EMPTY_RULES', '请提供至少一条临时规则。')
    const bad = rules.find((item) => item.row?.unsupported?.length)
    if (bad) throw problem('INVALID_RULES', '第 ' + bad.row?.start + ' 行包含不支持的指令或参数。')
    if (overrides.length >= limit.overrides)
      throw problem('TOO_MANY_OVERRIDES', `最多同时保留 ${limit.overrides} 段临时规则。`)
    const now = Date.now()
    const item: Override = {
      id: randomUUID(),
      label: input.label?.trim().slice(0, 60) || '临时规则',
      text,
      rules,
      createdAt: now,
      expiresAt: now + input.ttlMs
    }
    await applyOverrides([item, ...overrides])
    return item
  }
  /** 省略 ID 时撤销全部临时规则，返回实际移除的数量。 */
  const removeOverrides = async (ids?: string[]) => {
    const next = ids ? overrides.filter((item) => !ids.includes(item.id)) : []
    const removed = overrides.length - next.length
    if (removed) await applyOverrides(next)
    return removed
  }

  /** 执行一个已在桥接层校验过的规则或环境变更。 */
  const update = async (command: Mutation) => {
    const { profiles, activeId } = settings
    const { rules } = getProfile()
    if (command.kind === 'configure') {
      return commit({
        ...settings,
        port: command.port,
        isRecordingAll: command.isRecordingAll,
        isWatchingPages: command.isWatchingPages ?? settings.isWatchingPages
      })
    }
    if (command.kind === 'createProfile' || command.kind === 'renameProfile') {
      if (
        profiles.some(
          (item) => item.name === command.name && (command.kind === 'createProfile' || item.id !== activeId)
        )
      ) {
        throw problem('DUPLICATE_PROFILE', '这个环境名称已存在。')
      }
      if (command.kind === 'renameProfile') {
        return commit({
          ...settings,
          profiles: profiles.map((item) => (item.id === activeId ? { ...item, name: command.name } : item))
        })
      }
      if (profiles.length >= limit.profiles)
        throw problem('TOO_MANY_PROFILES', `最多可以保存 ${limit.profiles} 个环境。`)
      const profile = {
        id: randomUUID(),
        name: command.name,
        ruleText: command.isCopy ? getProfile().ruleText : '',
        rules: command.isCopy ? rules.map((item) => ({ ...item, id: randomUUID() })) : []
      }
      return commit({ ...settings, profiles: [...profiles, profile], activeId: profile.id })
    }
    if (command.kind === 'selectProfile' || command.kind === 'deleteProfile') {
      if (!profiles.some((item) => item.id === command.id)) throw problem('NO_PROFILE', '找不到所选环境。')
      if (command.kind === 'selectProfile') return commit({ ...settings, activeId: command.id })
      if (profiles.length === 1) throw problem('LAST_PROFILE', '至少保留一个环境。')
      const remaining = profiles.filter((item) => item.id !== command.id)
      return commit({
        ...settings,
        profiles: remaining,
        activeId: activeId === command.id ? remaining[0].id : activeId
      })
    }
    if (command.kind === 'editRules') {
      if (command.profileId !== activeId || command.revision !== revision) {
        throw problem('STALE_RULES', '环境或规则已变化，请还原到最新内容后重试。')
      }
      return saveText(command.text)
    }
    const text = getProfile().ruleText ?? ''
    if (command.kind === 'addLogRules') return saveText(addLogRules(text, rules, command.sites))
    if (command.kind === 'importRules') {
      return saveText(formatRuleText(command.rules) + (text ? '\n' + text : ''), [...command.rules, ...rules])
    }
    if (command.kind === 'save') {
      const index = rules.findIndex((item) => item.id === command.rule.id)
      if (index === -1)
        return saveText(formatLine(command.rule) + (text ? '\n' + text : ''), [command.rule, ...rules])
      return saveText(editLine(text, rules[index], command.rule), rules.with(index, command.rule))
    }
    const existing = rules.find((rule) => rule.id === command.id)
    if (!existing) throw problem('RULE_NOT_FOUND', '找不到这条规则，请重新选择。')
    return saveText(editLine(text, existing, command.kind))
  }

  return {
    engine,
    preview,
    refreshPlugins: () => {
      const profile = getProfile()
      profile.rules = projectRows(engine.project(profile.ruleText ?? ''), profile.rules)
      overrides = overrides.map((item) => ({
        ...item,
        rules: projectRows(engine.project(item.text), item.rules)
      }))
      revision++
    },
    close: engine.close,
    update,
    addOverride,
    removeOverrides,
    get overrides(): readonly Override[] {
      return overrides
    },
    getRules: () => getProfile().rules,
    /** 代理、PAC、HTTPS 站点和请求标记使用的完整规则，临时覆盖在前。 */
    getEffectiveRules: (): Rule[] => {
      const base = getProfile().rules
      if (!overrides.length) return base
      if (merged?.base !== base || merged.list !== overrides)
        merged = { base, list: overrides, rules: [...overrides.flatMap((item) => item.rules), ...base] }
      return merged.rules
    },
    /** 引擎按合并后的文本编号，这里换算回当前环境原文的行号。 */
    get ruleIssues() {
      const issues = engine.ruleIssues
      const head = overlay()
      if (!head || !issues) return issues
      const shift = head.split('\n').length
      return Object.fromEntries(
        Object.entries(issues)
          .map(([line, message]) => [Number(line) - shift, message] as const)
          .filter(([line]) => line > 0)
      )
    },
    get ruleText() {
      return getProfile().ruleText ?? ''
    },
    get ruleRevision() {
      return revision
    },
    get activeId() {
      return settings.activeId
    },
    get profiles() {
      return settings.profiles.map(({ id, name, rules }) => ({ id, name, count: rules.length }))
    },
    get port() {
      return settings.port
    },
    get isRecordingAll() {
      return settings.isRecordingAll
    },
    get isWatchingPages() {
      return settings.isWatchingPages !== false
    },
    get warning() {
      return warning
    }
  }
}

export type { Override }
export { createRuleService }
