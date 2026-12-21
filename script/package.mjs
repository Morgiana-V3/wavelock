/** 使用当前项目验证过的 Electron 分发包构建离线便携版，不更改系统安装或注册表。 */
import { cp, mkdir, readFile, readdir, realpath, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit'
import pngToIco from 'png-to-ico'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = dirname(require('electron'))
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (!/^\d+\.\d+\.\d+$/.test(manifest.version)) throw new Error('无效的版本号')
const folder = 'WAVELOCK-' + manifest.version
const target = join(root, 'release', folder)
const appPath = join(target, 'resources', 'app')

const buildLauncher = async () => {
  const runtime = NtExecutable.from(await readFile(join(source, 'electron.exe')))
  const resources = NtExecutableResource.from(runtime)
  const icons = Data.IconFile.from(await pngToIco(join(root, 'src/assets/image/logo--wave.png')))
  for (const entry of Resource.IconGroupEntry.fromEntries(resources.entries)) {
    Resource.IconGroupEntry.replaceIconsForResource(
      resources.entries,
      entry.id,
      entry.lang,
      icons.icons.map((item) => item.data)
    )
  }

  const version = Resource.VersionInfo.fromEntries(resources.entries)[0]
  for (const language of version.getAllLanguagesForStringValues()) {
    version.setFileVersion(manifest.version, language.lang)
    version.setProductVersion(manifest.version, language.lang)
    version.setStringValues(language, {
      CompanyName: manifest.productName,
      ProductName: manifest.productName,
      InternalName: manifest.name,
      FileDescription: manifest.description,
      OriginalFilename: 'WAVELOCK.exe'
    })
  }
  version.outputToResourceEntries(resources.entries)
  resources.outputResource(runtime)
  await writeFile(join(target, 'WAVELOCK.exe'), Buffer.from(runtime.generate()))
}

/** Weinre 依赖动态加载的服务模块和 web 目录，按锁文件保留其运行时目录结构。 */
const copyInspector = async () => {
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
const copyNotices = async () => {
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

/** 重复构建只移除指定产物目录里被新版替换的带哈希静态文件。 */
const pruneAssets = async (directory) => {
  const output = join(appPath, 'out', directory)
  const expected = join(await realpath(root), 'release', folder, 'resources', 'app', 'out', directory)
  if ((await realpath(output)) !== expected) throw new Error('资源目录必须位于构建目录内')
  const current = new Set(await readdir(join(root, 'out', directory)))
  const previous = await readdir(output, { withFileTypes: true })
  for (const file of previous) {
    if (!file.isFile() || current.has(file.name)) continue
    if (/^[\w-]+-[\w-]{8}\.(?:js|css|png|ttf)$/.test(file.name)) {
      await unlink(join(output, file.name))
    }
  }
}

const build = async () => {
  if (process.platform !== 'win32') throw new Error('请在 Windows 上构建便携版')
  await mkdir(appPath, { recursive: true })
  if ((await realpath(appPath)) !== join(await realpath(root), 'release', folder, 'resources', 'app')) {
    throw new Error('构建目录必须位于项目内')
  }
  await cp(source, target, {
    recursive: true,
    filter: (path) => !['electron.exe', 'default_app.asar'].includes(basename(path))
  })
  const { name, productName, main, version, description } = manifest
  await writeFile(
    join(appPath, 'package.json'),
    JSON.stringify({ name, productName, main, version, description }, null, 2)
  )
  await cp(join(root, 'out'), join(appPath, 'out'), { recursive: true })
  await copyInspector()
  await pruneAssets('renderer/assets')
  await pruneAssets('main/chunks')
  await cp(join(root, 'extension'), join(target, '浏览器扩展'), { recursive: true })
  await cp(join(root, 'README.md'), join(target, 'README.md'))
  await copyNotices()
  await buildLauncher()
  console.log('已生成', join(target, 'WAVELOCK.exe'))
}

await build()
