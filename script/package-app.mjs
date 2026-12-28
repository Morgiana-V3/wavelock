/** Windows 和 macOS 打包共用的步骤：应用清单、构建产物、运行依赖和许可文件。 */
import { cp, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error('无效的版本号')

/** Weinre 依赖动态加载的服务模块和 web 目录，按锁文件保留其运行时目录结构。 */
const copyInspector = async (appPath) => {
  const { packages } = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const copied = new Set()
  const copy = async (path) => {
    if (copied.has(path)) return
    copied.add(path)
    await cp(join(root, path), join(appPath, path), {
      recursive: true,
      filter: (name) => basename(name) !== 'node_modules'
    })
    for (const name of Object.keys(packages[path].dependencies ?? {})) {
      let parent = path
      while (parent && !packages[parent + '/node_modules/' + name])
        parent = parent.replace(/(?:^|\/)node_modules\/(?:@[^/]+\/)?[^/]+$/, '')
      await copy((parent ? parent + '/' : '') + 'node_modules/' + name)
    }
  }
  await copy('node_modules/weinre2')
  await copy('node_modules/ws')
}

/** 汇总运行依赖的许可文件。 */
const copyNotices = async (target) => {
  const lock = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8'))
  const notices = []
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path || pkg.dev) continue
    const files = await readdir(join(root, path))
    const licenses = files.filter((name) => /^licen[sc]e(?:[-_.][a-z0-9-]+)*(?:\.(?:txt|md))?$/i.test(name))
    const texts = await Promise.all(licenses.map((name) => readFile(join(root, path, name), 'utf8')))
    const text = texts.join('\n\n').trim() || pkg.license
    if (!text) throw new Error('缺少运行依赖许可文件 ' + path)
    notices.push(`${path} · ${pkg.version}\n${text}`)
  }
  await writeFile(join(target, 'LICENSE.dependencies.txt'), notices.join('\n\n'))
}

/** 写入应用目录，运行时只需要清单、out 和 Weinre 的依赖。 */
const copyApp = async (appPath) => {
  await mkdir(appPath, { recursive: true })
  const { name, productName, main, version, description } = manifest
  await writeFile(
    join(appPath, 'package.json'),
    JSON.stringify({ name, productName, main, version, description }, null, 2)
  )
  await cp(join(root, 'out'), join(appPath, 'out'), { recursive: true })
  await copyInspector(appPath)
}

export { root, manifest, copyApp, copyNotices }
