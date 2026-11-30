// 从 build/icon.png 生成微软商店（MSIX）要求的全套图标资产。
//
// 尺寸依据微软官方「应用图像和资产」规范：
//   StoreLogo            50×50     商店列表图标
//   Square44x44Logo      44×44     任务栏/开始菜单图标
//   Square44x44Logo.targetsize-24_altform-unplated  24×24  任务栏小尺寸
//   Square150x150Logo   150×150    商店详情页主图
//   Wide310x150Logo     310×150    宽幅磁贴
//   SmallTile            71×71     小磁贴
//   LargeTile           310×310    大磁贴
//   SplashScreen        620×300    启动画面
//   LockScreenLogo       24×24     锁屏徽标
//
// 全部为不透明 PNG；非方形资产以品牌深蓝为底居中放置云形图标。
//
// 用法：node store/scripts/generate-assets.mjs
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { decodePng, encodePng, resize, cover } from './png.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..', '..')
const SRC_ICON = join(ROOT, 'build', 'icon.png')
const OUT_DIR = join(ROOT, 'store', 'assets')

/**
 * 资产清单：文件名 → 生成方式
 *   fit    —— 等比缩放到目标尺寸（源图为方形，缩放后仍为方形）
 *   cover  —— 填满宽幅后居中裁切，保留云形 + 四圆点横带
 */
const ASSETS = [
  { file: 'StoreLogo.png', w: 50, h: 50, mode: 'fit' },
  { file: 'Square44x44Logo.png', w: 44, h: 44, mode: 'fit' },
  { file: 'Square44x44Logo.targetsize-24_altform-unplated.png', w: 24, h: 24, mode: 'fit' },
  { file: 'Square44x44Logo.scale-200.png', w: 88, h: 88, mode: 'fit' },
  { file: 'Square150x150Logo.png', w: 150, h: 150, mode: 'fit' },
  { file: 'Square150x150Logo.scale-200.png', w: 300, h: 300, mode: 'fit' },
  { file: 'Wide310x150Logo.png', w: 310, h: 150, mode: 'cover' },
  { file: 'Wide310x150Logo.scale-200.png', w: 620, h: 300, mode: 'cover' },
  { file: 'SmallTile.png', w: 71, h: 71, mode: 'fit' },
  { file: 'LargeTile.png', w: 310, h: 310, mode: 'fit' },
  { file: 'SplashScreen.png', w: 620, h: 300, mode: 'cover' },
  { file: 'SplashScreen.scale-200.png', w: 1240, h: 600, mode: 'cover' },
  { file: 'LockScreenLogo.png', w: 24, h: 24, mode: 'fit' }
]

function main() {
  if (!existsSync(SRC_ICON)) {
    console.error(`✗ 找不到源图标：${SRC_ICON}`)
    console.error('  请确认 build/icon.png 存在后再运行。')
    process.exit(1)
  }

  const src = decodePng(readFileSync(SRC_ICON))
  console.log(`▸ 源图标：${src.width}×${src.height}（RGBA）`)

  mkdirSync(OUT_DIR, { recursive: true })

  for (const a of ASSETS) {
    // fit：等比缩放（源图与目标同为主方形，不存在拉伸）
    // cover：填满后居中裁切，云形横带完整保留，无变形
    const img = a.mode === 'fit' ? resize(src, a.w, a.h) : cover(src, a.w, a.h)
    const out = join(OUT_DIR, a.file)
    writeFileSync(out, encodePng(img))
    console.log(`  ✓ ${a.file.padEnd(52)} ${a.w}×${a.h}`)
  }

  console.log(`\n▸ 共生成 ${ASSETS.length} 个资产 → ${OUT_DIR}`)
}

main()
