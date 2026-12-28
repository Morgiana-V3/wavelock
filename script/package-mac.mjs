/** 在 macOS 上生成 WAVELOCK.app 和 dmg，芯片类型跟随当前电脑。 */
import { execFileSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, realpath, rename, rm, symlink } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { copyApp, copyNotices, manifest, root } from './package-app.mjs'

const require = createRequire(import.meta.url)
const run = (command, ...args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'inherit'] })

const folder = `WAVELOCK-${manifest.version}-mac-${process.arch}`
const target = join(root, 'release', folder)
const bundle = join(target, 'WAVELOCK.app')
const contents = join(bundle, 'Contents')
const resources = join(contents, 'Resources')
/** 默认使用本机临时签名。有 Apple 开发者证书时，用环境变量指定证书名称。 */
const identity = process.env.WAVELOCK_SIGN_IDENTITY || '-'

const buildIcon = async (work) => {
  const iconset = join(work, 'wavelock.iconset')
  await mkdir(iconset)
  const logo = join(root, 'src/assets/image/logo--wave.png')
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`
      const pixels = String(size * scale)
      run('sips', '-z', pixels, pixels, logo, '--out', join(iconset, name))
    }
  }
  run('iconutil', '-c', 'icns', iconset, '-o', join(resources, 'wavelock.icns'))
}

/** 主程序改名后 Electron 才按正式版运行。辅助程序保留原名，Electron 会自动查找。 */
const updateBundle = async () => {
  await rename(join(contents, 'MacOS', 'Electron'), join(contents, 'MacOS', 'WAVELOCK'))
  await rm(join(resources, 'default_app.asar'), { force: true })
  await rm(join(resources, 'electron.icns'), { force: true })
  const values = {
    CFBundleName: manifest.productName,
    CFBundleDisplayName: manifest.productName,
    CFBundleExecutable: 'WAVELOCK',
    CFBundleIdentifier: 'com.wavelock.desktop',
    CFBundleIconFile: 'wavelock.icns',
    CFBundleShortVersionString: manifest.version,
    CFBundleVersion: manifest.version
  }
  for (const [key, value] of Object.entries(values)) {
    run('plutil', '-replace', key, '-string', value, join(contents, 'Info.plist'))
  }
}

const buildDmg = async (work) => {
  const stage = join(work, 'dmg')
  await mkdir(stage)
  run('ditto', bundle, join(stage, 'WAVELOCK.app'))
  await symlink('/Applications', join(stage, 'Applications'))
  const output = join(target, folder + '.dmg')
  run('hdiutil', 'create', '-volname', 'WAVELOCK', '-srcfolder', stage, '-format', 'UDZO', '-ov', output)
  return output
}

const build = async () => {
  if (process.platform !== 'darwin') {
    throw new Error('请在 macOS 上运行 package:mac，签名和 dmg 需要系统自带的工具')
  }
  await mkdir(target, { recursive: true })
  if ((await realpath(target)) !== join(await realpath(root), 'release', folder)) {
    throw new Error('构建目录必须位于项目内')
  }
  await rm(bundle, { recursive: true, force: true })
  // require('electron') 指向 Electron.app/Contents/MacOS/Electron。ditto 会保留框架内的符号链接。
  run('ditto', dirname(dirname(dirname(require('electron')))), bundle)
  await copyApp(join(resources, 'app'))
  await cp(join(root, 'extension'), join(resources, '浏览器扩展'), { recursive: true })
  await copyNotices(resources)

  const work = await mkdtemp(join(tmpdir(), 'wavelock-package-'))
  try {
    await buildIcon(work)
    await updateBundle()
    run('codesign', '--force', '--deep', '--sign', identity, bundle)
    run('codesign', '--verify', '--deep', '--strict', bundle)
    console.log('已生成', bundle)
    console.log('已生成', await buildDmg(work))
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

await build()
