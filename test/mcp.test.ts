/** MCP 参数边界、转发动作与授权生命周期。所有调用都使用临时实例，不访问用户配置。 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi } from 'vitest'
import { createEngine } from '@/main/module/engine'
import { createPhoneAgent, type UsbInspector } from '@/main/module/mobile'
import { createPhoneMocks } from '@/main/module/mobile/mock'
import { projectRows } from '@/main/module/rule/projection'
import { createAgent } from '@/main/module/mcp'
import { prepareCommand } from '@/main/module/mcp/command'
import { query } from '@/main/module/mcp/query'
import type { Workbench } from '@/main/module/workbench'
import { tools, type AgentTask } from '@/module/mcp'
import { pipeAddress, readFrame, sessionSchema } from '@/module/mcp/pipe'
import type { Snapshot } from '@/module/workbench'
import { clientConfig } from '@/renderer/tool/mcp'

const createPhone = () =>
  createPhoneAgent({
    ports: {
      share: vi.fn(async () => undefined),
      release: vi.fn(async () => undefined),
      size: 0
    },
    getStatus: async () => ({
      adbAvailable: true,
      adbPath: 'adb',
      pcProxy: null,
      devices: [{ serial: 'PHONE1', state: 'device', model: '测试机' }],
      active: null
    }),
    inspector: {
      mocks: createPhoneMocks(),
      state: { mode: 'off', serial: null },
      logs: [],
      listTargets: async () => [
        {
          id: 'A',
          socket: 'chrome_devtools_remote',
          browser: 'Chrome',
          title: '首页',
          url: 'https://a.test/',
          wsUrl: 'ws://x'
        }
      ]
    } as unknown as UsbInspector,
    directory: tmpdir()
  })

const fixture = () => {
  const engine = createEngine()
  const text =
    '## 保留备注\napp.test/ 127.0.0.1:8080 enable://proxyHost excludeFilter://*/shared/*\n# api.test 192.0.2.1\n'
  const preview = async (value: string) => projectRows(engine.project(value))
  const state: Snapshot = {
    isPaused: false,
    isMaximized: false,
    addresses: [],
    profiles: [],
    activeId: randomUUID(),
    proxy: {
      isRunning: true,
      port: 8899,
      isRecordingAll: false,
      isWatchingPages: true,
      system: null,
      extension: null
    },
    ruleRevision: 2,
    ruleText: text,
    rules: projectRows(engine.project(text)),
    requests: [],
    notice: '',
    trace: { active: null, items: [] },
    responseEdits: [],
    https: {
      isDamaged: false,
      certificate: {
        name: 'test',
        fingerprint: 'verified',
        isLegacy: false,
        expiresAt: Date.now() + 60000,
        isTrusted: true,
        sites: []
      },
      activeSites: [],
      manualSites: [],
      isStandby: false,
      selectedSites: [],
      followsRules: false,
      isEnabled: false,
      warning: '',
      connections: 0,
      preview: null,
      startedAt: null
    }
  }
  const workbench: Workbench = {
    pages: engine.pages,
    debug: vi.fn(async () => ({})),
    run: vi.fn(async () => undefined),
    snapshot: () => state,
    inspect: engine.inspect,
    preview,
    detail: async () => ({ requestHeaders: {}, responseHeaders: {}, requestBody: '', responseBody: '' }),
    schedule: () => undefined,
    dispose: () => engine.close(),
    releaseSystem: () => undefined,
    overrides: {
      add: vi.fn(async (input: { text: string; label?: string; ttlMs: number }) => ({
        id: randomUUID(),
        label: input.label ?? '临时规则',
        text: input.text,
        rules: await preview(input.text),
        createdAt: 0,
        expiresAt: input.ttlMs
      })),
      remove: vi.fn(async () => 0),
      list: () => []
    },
    managed: {
      state: () => ({ running: false as const, mocks: 0 }),
      launch: vi.fn(async () => ({ running: false as const, mocks: 0 })),
      evalScript: vi.fn(async () => ({ type: 'number', value: '2' }))
    } as unknown as Workbench['managed'],
    phone: createPhone(),
    traces: {} as Workbench['traces'],
    runTrace: vi.fn(async () => undefined)
  }
  const version = { profileId: state.activeId, revision: state.ruleRevision }
  return { workbench, state, text, version }
}

describe('WAVELOCK MCP', () => {
  it('只公开指定的工作台操作并限制文件名、证书参数和响应字段', () => {
    expect(tools.navigate.inputSchema.safeParse({ panel: 'agent' }).success).toBe(false)
    expect(tools.status.inputSchema.safeParse({ kind: 'window' }).success).toBe(false)
    expect(
      tools.export.inputSchema.safeParse({ content: 'rules', folder: 'desktop', name: '../private' }).success
    ).toBe(false)
    expect(tools.https_set.inputSchema.safeParse({ enabled: true, clientTrust: true }).success).toBe(false)
    expect(
      tools.response_save.inputSchema.safeParse({
        id: randomUUID(),
        fields: [{ path: ['token'], value: 'a' }]
      }).success
    ).toBe(true)
    expect(
      tools.response_save.inputSchema.safeParse({
        id: randomUUID(),
        fields: [{ path: ['__proto__'], value: 'a' }]
      }).success
    ).toBe(false)
    expect(tools.page_hover.access).toBe('write')
    expect(tools.page_drag.access).toBe('write')
    expect(tools.page_scroll.access).toBe('write')
    expect(tools.page_frames.access).toBe('read')
    expect(tools.page_upload.access).toBe('confirm')
    expect(tools.page_drag.inputSchema.safeParse({ from: { selector: '#a' }, dx: 120, dy: 0 }).success).toBe(
      true
    )
    expect(
      tools.page_upload.inputSchema.safeParse({ selector: '#file', files: ['C:/demo.txt'] }).success
    ).toBe(true)
    expect(tools.page_upload.inputSchema.safeParse({ selector: '#file', files: [] }).success).toBe(false)
    expect(tools.page_scroll.inputSchema.safeParse({ dy: 400, position: 'bottom' }).success).toBe(true)
    for (const name of [
      'requests_clear',
      'system_proxy',
      'https_set',
      'certificate',
      'export',
      'profile_delete',
      'rule_delete'
    ] as const)
      expect(tools[name].access).toBe('confirm')
  })
  it('只替换选中行，拒绝过期版本和未完成的指令', async () => {
    const { workbench, state, text, version } = fixture()
    const edit = (value: string, revision = version.revision) =>
      prepareCommand(workbench, state, {
        name: 'rules_write',
        input: { ...version, revision, mode: 'replaceRule', text: value, id: state.rules[0].id }
      })
    const rule = 'app.test 127.0.0.1:9000'
    expect(await edit(rule)).toMatchObject({
      kind: 'editRules',
      text: text.replace(text.split('\n')[1], rule)
    })
    await expect(edit(rule, 1)).rejects.toMatchObject({ code: 'STALE_RULES' })
    await expect(edit('app.test')).rejects.toMatchObject({ code: 'INVALID_RULES' })
    await expect(edit('app.test unsupported://abc')).rejects.toMatchObject({ code: 'INVALID_RULES' })
    expect(
      await prepareCommand(workbench, state, {
        name: 'rule_enabled',
        input: { ...version, id: state.rules[0].id, enabled: true }
      })
    ).toBeUndefined()
  })
  it('规则地址保留完整值，普通摘要不传递请求头值和正文', async () => {
    const { workbench, state } = fixture()
    state.rules = await workbench.preview(
      'app.test/a?token=example-secret reqHeaders://(example-secret) resBody://(example-secret)'
    )
    const list = (await query(workbench, { name: 'rules', input: {} })) as {
      items: { patterns: string[]; operations: string[] }[]
    }
    expect(list.items[0].patterns).toEqual(['app.test/a?token=example-secret'])
    expect(list.items[0].operations).toEqual(['reqHeaders', 'resBody'])
    expect(JSON.stringify(list).match(/example-secret/g)).toHaveLength(1)
    const output = await query(workbench, { name: 'status', input: {} })
    expect(JSON.stringify(output)).not.toContain('example-secret')
  })
  it('请求详情按指定方向读取，图片只在桌面端预览', async () => {
    const { workbench } = fixture()
    const detail = vi.fn(async () => ({
      requestHeaders: {},
      responseHeaders: {},
      requestBody: '',
      responseBody: '图片预览仅在工作台显示',
      responsePreview: { image: 'data:image/png;base64,private-content' }
    }))
    workbench.detail = detail
    const id = 'local-request'
    const first = await query(workbench, { name: 'request_detail', input: { id } })
    expect(detail).toHaveBeenCalledWith(id, 'none')
    expect(first).not.toHaveProperty('responsePreview')
    const second = await query(workbench, { name: 'request_detail', input: { id, body: 'response' } })
    expect(detail).toHaveBeenCalledWith(id, 'response')
    expect(JSON.stringify(second)).not.toContain('private-content')
  })
  it('请求详情分段续读时不拆开代理对，导航可指定响应标签', async () => {
    const { workbench } = fixture()
    const id = randomUUID()
    workbench.detail = async () => ({
      requestHeaders: {},
      requestBody: '',
      responseHeaders: {},
      responseBody: 'AB🌊末段'
    })
    const read = (offset: number) =>
      query(workbench, { name: 'request_detail', input: { id, body: 'response', offset, maxChars: 3 } })
    expect(await read(0)).toMatchObject({ responseBody: { text: 'AB', truncated: true, nextOffset: 2 } })
    expect(await read(2)).toMatchObject({ responseBody: { text: '🌊末', truncated: true, nextOffset: 5 } })
    expect(await read(5)).toMatchObject({ responseBody: { text: '段', truncated: false } })
    expect(tools.request_detail.inputSchema.safeParse({ id, offset: -1 }).success).toBe(false)
    expect(
      tools.navigate.inputSchema.safeParse({
        panel: 'network',
        requestId: id,
        detailTab: 'response',
        expanded: true
      }).success
    ).toBe(true)
  })
  it('HTTPS 复用工作台站点校验，证书指纹不一致时拒绝变更', async () => {
    const { workbench, state } = fixture()
    const input = { enabled: true, sites: ['api.test'], followRules: false, project: 'http://localhost:5173' }
    expect(await prepareCommand(workbench, state, { name: 'https_set', input })).toMatchObject({
      kind: 'https',
      operation: {
        kind: 'enableHttps',
        fingerprint: 'verified',
        clientTrust: false,
        sites: ['https://127.0.0.1', 'https://api.test'],
        project: 'http://localhost:5173/'
      }
    })
    await expect(
      prepareCommand(workbench, state, {
        name: 'certificate',
        input: { action: 'removeTrust', fingerprint: 'old' }
      })
    ).rejects.toMatchObject({ code: 'STALE_CERTIFICATE' })
    await expect(
      prepareCommand(workbench, state, {
        name: 'https_set',
        input: { ...input, project: 'http://other.test' }
      })
    ).rejects.toMatchObject({ code: 'INVALID_PROJECT' })
  })
  it('拒绝错误密钥和未知工具，撤权后迟到的同意不能执行操作', async () => {
    const { workbench } = fixture()
    const dir = await mkdtemp(join(tmpdir(), 'wavelock-session-'))
    const path = join(dir, 'session.json')
    let reply!: (task: AgentTask) => void
    const task = new Promise<AgentTask>((resolve) => {
      reply = resolve
    })
    const agent = createAgent({
      workbench,
      path,
      config: { command: 'node', args: [] },
      sync: () => undefined,
      send: (event) => {
        if (event.type === 'task') reply(event)
      }
    })
    try {
      await agent.control({ kind: 'mode', mode: 'write' })
      const session = sessionSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      const send = async (name: string, token = session.token) => {
        const socket = createConnection(pipeAddress(session.id))
        try {
          const response = readFrame(socket, 3000)
          socket.write(JSON.stringify({ name, token, input: {} }) + '\n')
          return await response
        } finally {
          socket.destroy()
        }
      }
      expect(await send('status', '0'.repeat(64))).toMatchObject({ code: 'DENIED' })
      expect(await send('constructor')).toMatchObject({ code: 'UNKNOWN_TOOL' })
      const pending = send('requests_clear').catch(() => null)
      const question = await task
      await agent.control({ kind: 'mode', mode: 'off' })
      await agent.control({ kind: 'answer', id: question.id, result: 'ok' })
      await pending
      expect(workbench.run).not.toHaveBeenCalled()
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      agent.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('MCP 只按明确选择恢复权限，换新凭据，关闭后不再自动接入', async () => {
    const { workbench } = fixture()
    const dir = await mkdtemp(join(tmpdir(), 'wavelock-mode-'))
    const path = join(dir, 'session.json')
    const open = () =>
      createAgent({ workbench, path, config: { command: 'node', args: [] }, send: () => {}, sync: () => {} })
    let agent = open()
    try {
      await agent.restore()
      expect((await agent.control({ kind: 'state' })).mode).toBe('off')
      await agent.control({ kind: 'mode', mode: 'write', remember: true })
      const previous = sessionSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      const pref = join(dir, 'mcp-access.json')
      expect(JSON.parse(await readFile(pref, 'utf8'))).toEqual({ mode: 'write' })
      agent.dispose()
      agent = open()
      await agent.restore()
      expect(await agent.control({ kind: 'state' })).toMatchObject({ mode: 'write', remember: true })
      const next = sessionSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      expect(next.id).not.toBe(previous.id)
      expect(next.token).not.toBe(previous.token)
      await agent.control({ kind: 'mode', mode: 'read' })
      expect(JSON.parse(await readFile(pref, 'utf8'))).toEqual({ mode: 'read' })
      await agent.control({ kind: 'mode', mode: 'read', remember: false })
      expect(await agent.control({ kind: 'state' })).toMatchObject({ mode: 'read', remember: false })
      await agent.control({ kind: 'mode', mode: 'read', remember: true })
      await agent.control({ kind: 'mode', mode: 'off' })
      agent.dispose()
      agent = open()
      await agent.restore()
      expect(await agent.control({ kind: 'state' })).toMatchObject({ mode: 'off', remember: false })
      await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      agent.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('托管浏览器工具校验参数边界，脚本执行和清除资料需要确认', () => {
    expect(tools.page_eval.access).toBe('confirm')
    expect(tools.browser_profile_clear.access).toBe('confirm')
    for (const name of [
      'page_snapshot',
      'page_console',
      'page_cookies',
      'requests_wait',
      'mock_list'
    ] as const)
      expect(tools[name].access).toBe('read')
    expect(tools.browser_launch.inputSchema.safeParse({ profile: '../evil' }).success).toBe(false)
    expect(tools.browser_launch.inputSchema.safeParse({ bypass: ['a.test;b'] }).success).toBe(false)
    expect(tools.browser_launch.inputSchema.safeParse({ bypass: ['*.a.test', '<-loopback>'] }).success).toBe(
      true
    )
    expect(tools.page_click.inputSchema.safeParse({ ref: 'x1' }).success).toBe(false)
    expect(tools.mock_set.inputSchema.safeParse({ url: '/api', headers: { 'bad name': 'x' } }).success).toBe(
      false
    )
    expect(tools.requests_wait.inputSchema.safeParse({ search: 'a', timeoutMs: 60_000 }).success).toBe(false)
    expect(tools.requests.inputSchema.safeParse({ source: 'managed' }).success).toBe(true)
  })
  it('临时规则、托管浏览器和请求等待直接执行，只读模式下拒绝写入', async () => {
    const { workbench, state } = fixture()
    const dir = await mkdtemp(join(tmpdir(), 'wavelock-direct-'))
    const path = join(dir, 'session.json')
    const tasks: AgentTask[] = []
    const agent = createAgent({
      workbench,
      path,
      config: { command: 'node', args: [] },
      sync: () => undefined,
      send: (event) => {
        if (event.type !== 'task') return
        tasks.push(event)
        void agent.control({ kind: 'answer', id: event.id, result: 'ok' })
      }
    })
    const call = async (name: string, input: Record<string, unknown> = {}) => {
      const session = sessionSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      const socket = createConnection(pipeAddress(session.id))
      try {
        const response = readFrame(socket, 5000)
        socket.write(JSON.stringify({ name, token: session.token, input }) + '\n')
        return (await response) as { success: boolean; code?: string; data?: Record<string, unknown> }
      } finally {
        socket.destroy()
      }
    }
    try {
      await agent.control({ kind: 'mode', mode: 'read' })
      expect(await call('rules_override', { text: 'a.test 127.0.0.1:1' })).toMatchObject({
        code: 'READ_ONLY'
      })
      await agent.control({ kind: 'mode', mode: 'write' })
      const added = await call('rules_override', { text: 'a.test 127.0.0.1:1', ttlMinutes: 2 })
      expect(added).toMatchObject({ success: true, data: { label: '临时规则', expiresAt: 120_000 } })
      expect((added.data?.rules as unknown[]).length).toBe(1)
      expect(tasks).toHaveLength(0)
      expect(await call('page_eval', { expression: '1+1' })).toMatchObject({
        success: true,
        data: { value: '2' }
      })
      expect(tasks.at(-1)).toMatchObject({ action: 'confirm', title: '执行页面脚本' })
      expect(await call('browser_launch', { url: 'https://a.test' })).toMatchObject({ success: true })
      expect(workbench.managed.launch).toHaveBeenCalledWith(
        expect.objectContaining({
          profile: 'default',
          useProxy: true,
          channel: 'auto',
          url: 'https://a.test'
        })
      )
      state.requests = [
        {
          id: randomUUID(),
          source: 'managed',
          method: 'POST',
          url: 'https://a.test/api/submit',
          resource: 'api',
          startedAt: Date.now(),
          status: 201,
          durationMs: 3,
          sizeBytes: 10
        }
      ]
      expect(await call('requests_wait', { search: '/api/submit', method: 'post' })).toMatchObject({
        success: true,
        data: { request: { status: 201 } }
      })
      expect(await call('requests_wait', { search: '/none', timeoutMs: 200 })).toMatchObject({
        code: 'WAIT_TIMEOUT'
      })
    } finally {
      agent.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('USB 手机首次访问需要确认，同次接入不再询问，切换权限后收回授权', async () => {
    const { workbench } = fixture()
    const dir = await mkdtemp(join(tmpdir(), 'wavelock-phone-'))
    const path = join(dir, 'session.json')
    const tasks: AgentTask[] = []
    let result: 'ok' | 'denied' = 'denied'
    const agent = createAgent({
      workbench,
      path,
      config: { command: 'node', args: [] },
      sync: () => undefined,
      send: (event) => {
        if (event.type !== 'task') return
        tasks.push(event)
        void agent.control({ kind: 'answer', id: event.id, result })
      }
    })
    const call = async (name: string, input: Record<string, unknown> = {}) => {
      const session = sessionSchema.parse(JSON.parse(await readFile(path, 'utf8')))
      const socket = createConnection(pipeAddress(session.id))
      try {
        const response = readFrame(socket, 5000)
        socket.write(JSON.stringify({ name, token: session.token, input }) + '\n')
        return (await response) as { success: boolean; code?: string; data?: Record<string, unknown> }
      } finally {
        socket.destroy()
      }
    }
    const serial = 'PHONE1'
    try {
      await agent.control({ kind: 'mode', mode: 'read' })
      expect(await call('phone_connect', { serial })).toMatchObject({ code: 'READ_ONLY' })
      await agent.control({ kind: 'mode', mode: 'write' })
      expect(await call('phone_pages', { serial })).toMatchObject({ code: 'PHONE_NOT_CONNECTED' })
      expect(await call('phone_connect', { serial })).toMatchObject({ code: 'DENIED' })
      expect(await call('phone_pages', { serial })).toMatchObject({ code: 'PHONE_NOT_CONNECTED' })
      result = 'ok'
      expect(await call('phone_connect', { serial })).toMatchObject({
        success: true,
        data: { model: '测试机', items: [{ id: 'A', url: 'https://a.test/' }] }
      })
      expect(tasks.at(-1)?.detail).toContain(serial)
      const asked = tasks.length
      expect((await call('phone_connect', { serial })).success).toBe(true)
      expect((await call('phone_pages', { serial })).success).toBe(true)
      expect(tasks).toHaveLength(asked)
      await agent.control({ kind: 'mode', mode: 'read' })
      expect(await call('phone_pages', { serial })).toMatchObject({ code: 'PHONE_NOT_CONNECTED' })
    } finally {
      agent.dispose()
      await rm(dir, { recursive: true, force: true })
    }
  })
  it('复制的接入配置能处理空格、单引号与 Windows 路径', () => {
    const options = {
      command: "D:\\dev's apps\\WAVELOCK.exe",
      args: ['D:\\App Data\\mcp.js', 'session.json'],
      env: { ELECTRON_RUN_AS_NODE: '1' }
    }
    const config = clientConfig(options)
    expect(JSON.parse(config.json).mcpServers.wavelock).toEqual(options)
    expect(config.toml).toContain('command = ' + JSON.stringify(options.command))
    expect(config.codex).toContain("dev''s apps")
  })
})
