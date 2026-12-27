/** 内置 Chromium 与外置 Chrome/Edge 之间的 Cookie 全量同步及当前页 Storage 迁移。 */
import type { Cdp } from './cdp'

type SyncCookie = {
  name: string
  value: string
  domain: string
  path: string
  secure?: boolean
  httpOnly?: boolean
  sameSite?: 'Strict' | 'Lax' | 'None'
  expires?: number
}

type OriginStorage = {
  origin: string
  url: string
  local: Record<string, string>
  session: Record<string, string>
}

type SessionStateSnapshot = {
  cookies: SyncCookie[]
  storage?: OriginStorage
}

type ElectronCookieLike = {
  name: string
  value: string
  domain?: string
  path?: string
  secure?: boolean
  httpOnly?: boolean
  sameSite?: string
  expirationDate?: number
}

const mapElectronSameSite = (value?: string): SyncCookie['sameSite'] => {
  if (!value) return undefined
  const lower = value.toLowerCase()
  if (lower === 'strict') return 'Strict'
  if (lower === 'lax') return 'Lax'
  if (lower === 'no_restriction' || lower === 'none') return 'None'
  return undefined
}

const mapCdpSameSite = (value?: unknown): SyncCookie['sameSite'] => {
  if (value === 'Strict' || value === 'Lax' || value === 'None') return value
  return undefined
}

/** 构造用于写入 CDP Storage.setCookies 的 Cookie 负载，过滤非法字段。 */
const toCdpCookieParams = (cookies: SyncCookie[]) =>
  cookies
    .filter((item) => item.name && item.domain)
    .map((item) => {
      const cleanDomain = item.domain.startsWith('.') ? item.domain.slice(1) : item.domain
      const param: Record<string, unknown> = {
        name: item.name,
        value: item.value,
        domain: item.domain,
        path: item.path || '/',
        secure: Boolean(item.secure),
        httpOnly: Boolean(item.httpOnly),
        url: (item.secure ? 'https://' : 'http://') + cleanDomain + (item.path || '/')
      }
      if (item.sameSite) param.sameSite = item.sameSite
      if (typeof item.expires === 'number' && Number.isFinite(item.expires) && item.expires > 0) {
        param.expires = item.expires
      }
      return param
    })

/** 将 Electron session.cookies.get() 的结果转换为统一同步格式。 */
const fromElectronCookies = (cookies: ElectronCookieLike[]): SyncCookie[] =>
  cookies
    .filter((item) => item.name && item.domain)
    .map((item) => ({
      name: item.name,
      value: item.value,
      domain: item.domain!,
      path: item.path || '/',
      secure: Boolean(item.secure),
      httpOnly: Boolean(item.httpOnly),
      sameSite: mapElectronSameSite(item.sameSite),
      expires: typeof item.expirationDate === 'number' ? item.expirationDate : undefined
    }))

/** 将统一同步格式转换为 Electron session.cookies.set() 参数。 */
const toElectronCookieDetails = (cookie: SyncCookie) => {
  const hostOnly = !cookie.domain.startsWith('.')
  const cleanDomain = hostOnly ? cookie.domain : cookie.domain.slice(1)
  const sameSite: 'unspecified' | 'no_restriction' | 'lax' | 'strict' =
    cookie.sameSite === 'Strict'
      ? 'strict'
      : cookie.sameSite === 'Lax'
        ? 'lax'
        : cookie.sameSite === 'None'
          ? 'no_restriction'
          : 'unspecified'
  return {
    url: (cookie.secure ? 'https://' : 'http://') + cleanDomain + (cookie.path || '/'),
    name: cookie.name,
    value: cookie.value,
    domain: hostOnly ? undefined : cookie.domain,
    path: cookie.path || '/',
    secure: Boolean(cookie.secure),
    httpOnly: Boolean(cookie.httpOnly),
    sameSite,
    expirationDate:
      typeof cookie.expires === 'number' && Number.isFinite(cookie.expires) && cookie.expires > 0
        ? cookie.expires
        : undefined
  }
}

/** 通过 CDP 读取全部 Cookie（含 HttpOnly / Secure / 会话 Cookie）。 */
const readCookiesFromCdp = async (cdp: Cdp, sessionId?: string): Promise<SyncCookie[]> => {
  const reply = await cdp
    .send<{ cookies?: Record<string, unknown>[] }>('Storage.getCookies', {}, sessionId, 8000)
    .catch(() =>
      cdp.send<{ cookies?: Record<string, unknown>[] }>('Network.getAllCookies', {}, sessionId, 8000)
    )
    .catch(() => ({ cookies: [] }))
  return (reply.cookies ?? [])
    .filter((item) => typeof item.name === 'string' && typeof item.domain === 'string')
    .map((item) => ({
      name: String(item.name),
      value: String(item.value ?? ''),
      domain: String(item.domain),
      path: String(item.path ?? '/'),
      secure: Boolean(item.secure),
      httpOnly: Boolean(item.httpOnly),
      sameSite: mapCdpSameSite(item.sameSite),
      expires:
        typeof item.expires === 'number' && Number.isFinite(item.expires) && item.expires > 0
          ? item.expires
          : undefined
    }))
}

/** 通过 CDP 批量写入 Cookie。 */
const writeCookiesToCdp = async (cdp: Cdp, cookies: SyncCookie[], sessionId?: string) => {
  const payload = toCdpCookieParams(cookies)
  if (!payload.length) return 0
  let written = 0
  // 分批写入避免单条异常导致整批失败
  for (let i = 0; i < payload.length; i += 40) {
    const batch = payload.slice(i, i + 40)
    try {
      await cdp.send('Storage.setCookies', { cookies: batch }, sessionId, 8000)
      written += batch.length
    } catch {
      for (const single of batch) {
        const ok = await cdp
          .send('Storage.setCookies', { cookies: [single] }, sessionId, 3000)
          .then(() => true)
          .catch(() => false)
        if (ok) written++
      }
    }
  }
  return written
}

/** 读取当前 HTTP/HTTPS 页面的 localStorage 与 sessionStorage。 */
const captureOriginStorage = async (cdp: Cdp, sessionId: string): Promise<OriginStorage | undefined> => {
  try {
    const reply = await cdp.send<{ result?: { value?: OriginStorage | null } }>(
      'Runtime.evaluate',
      {
        expression: `(() => {
          if (!/^https?:$/.test(location.protocol)) return null;
          const dump = (store) => {
            const out = {};
            try {
              for (let i = 0; i < store.length; i++) {
                const k = store.key(i);
                if (k !== null) out[k] = store.getItem(k) ?? '';
              }
            } catch {}
            return out;
          };
          return {
            origin: location.origin,
            url: location.href,
            local: dump(localStorage),
            session: dump(sessionStorage)
          };
        })()`,
        returnByValue: true
      },
      sessionId,
      4000
    )
    return reply.result?.value ?? undefined
  } catch {
    return undefined
  }
}

/** 在目标浏览器打开同一来源后写入 localStorage 与 sessionStorage。 */
const applyOriginStorage = async (cdp: Cdp, sessionId: string, storage: OriginStorage) => {
  const hasLocal = Object.keys(storage.local).length > 0
  const hasSession = Object.keys(storage.session).length > 0
  if (!hasLocal && !hasSession) return false
  try {
    const reply = await cdp.send<{ result?: { value?: boolean } }>(
      'Runtime.evaluate',
      {
        expression: `((expectedOrigin, localData, sessionData) => {
          if (location.origin !== expectedOrigin) return false;
          try {
            for (const [k, v] of Object.entries(localData)) localStorage.setItem(k, v);
            for (const [k, v] of Object.entries(sessionData)) sessionStorage.setItem(k, v);
            return true;
          } catch {
            return false;
          }
        })(${JSON.stringify(storage.origin)}, ${JSON.stringify(storage.local)}, ${JSON.stringify(storage.session)})`,
        returnByValue: true
      },
      sessionId,
      4000
    )
    return reply.result?.value === true
  } catch {
    return false
  }
}

export type { SyncCookie, OriginStorage, SessionStateSnapshot, ElectronCookieLike }
export {
  applyOriginStorage,
  captureOriginStorage,
  fromElectronCookies,
  readCookiesFromCdp,
  toCdpCookieParams,
  toElectronCookieDetails,
  writeCookiesToCdp
}
