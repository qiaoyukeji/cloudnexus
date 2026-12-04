# 云枢 CloudNexus（Windows）

> 统一管理 **阿里云 OSS · 腾讯云 COS · 七牛云 Kodo · 又拍云** 的本地桌面客户端：
> 多云文件浏览、上传下载（分片断点续传）、本地目录同步（快照 + 三方对比 + 冲突副本）、
> 定时/监听自动同步、预览、批量外链、碎片清理、临时外链。
>
> 使用文档见 [docs/使用文档.md](docs/使用文档.md)；技术实现见 [docs/技术实现文档.md](docs/技术实现文档.md)；
> 目录结构与开发约定见 [docs/目录结构说明.md](docs/目录结构说明.md)；
> **各版本新增/修复内容见 [docs/版本变更记录.md](docs/版本变更记录.md)**。

**当前版本 v1.2.11** · 应用名「云枢 CloudNexus」（枢 = 聚合枢纽），图标为云形 + 四厂商色圆点。

> Copyright © 2026 查文文 · 问题反馈：wenwenzha@outlook.com

> 版本号以 `package.json` 的 `version` 字段为唯一来源。执行 `node scripts/build-portable.mjs` 时会自动同步到本文档与使用文档；手动升版请用 `node scripts/build-portable.mjs --bump patch|minor|major`。

## 代码仓库

双托管，内容保持一致：

- GitHub：https://github.com/qiaoyukeji/cloudnexus
- Gitee：https://gitee.com/qiaoyukeji/cloudnexus

分支约定：`main` 为稳定分支，`develop` 为开发分支；改动在 `develop` 完成并验证后再合并回 `main`。

## 功能总览（一期 + 二期已全部落地）

| 模块 | 能力 |
| --- | --- |
| 存储账号管理 | 四厂商多账号、连通性测试、账号分组、DPAPI 加密落盘、自定义外链域名模板、**密钥输入框旁官方控制台直达链接**、**编辑账号时可见已保存的密钥（一键明文 / 隐藏切换）** |
| 文件浏览器 | **经典三栏布局**（账号树 / 文件表格 / 属性详情面板）、**拖拽上传（虚线提示）**、分页列表/网格视图、预览（图片/文本）、**批量删除（含目录递归删除，四家语义已统一）**、同桶复制/移动、前缀搜索、列表缓存、**每个按钮一句话悬浮提示** |
| 上传 | 文件/文件夹/**拖拽**、分片阈值可配、断点续传（checkpoint 持久化）、冲突三策略、并发可配、完整性校验、**按扩展名自动设置 Content-Type（云端不再全是 application/octet-stream）**、**上传限速已接入（四厂商均生效，全局共享令牌桶；分片大文件由厂商 SDK 自行读流，不受限速约束）** |
| 下载 | 单文件/批量/整目录、断点续传、限速、完整性校验 |
| 同步引擎 | 上传/下载/双向三种模式、**快照库 + 三方对比**（three-way merge）、镜像删除（高危开关）、删除传播、**冲突裁决参数化**（较新/较旧/较大/较小/保留双方/仅标记 + 败方副本）、**软删除回收站**、任务互斥与失败锁定、全量校对 |
| 触发方式 | 手动 / **定时周期（错期启动补跑）** / **文件监听自动（chokidar 防抖 + 溢出降级全量校对）** |
| 批量运维 | **批量外链（CSV 导出）**、**分片碎片查看与清理（阿里 OSS / 腾讯云 COS / 又拍云支持）**、**Bucket 统计**（含腾讯云云监控链路）、**批量复制/移动（跨目录）**、**深度模糊搜索**（子串/通配，整前缀扫描）、**文件清单导出 CSV** |
| 回收站 | **管理对话框**：列表 / 一键还原到原始路径 / 彻底删除 / 清空（manifest 记录原始路径） |
| 任务面板 | **常驻底部**（可收起）、上传/下载统一队列、简洁进度条、**失败项红色高亮置顶可见**、暂停/取消/重试、任务持久化重启恢复 |
| 桌面化细节 | **底部状态栏**（当前账号/Bucket、任务运行/失败、聚合速度、版本）、**系统托盘常驻**（Windows 右下角通知区域：单击显示/隐藏窗口、右键菜单「关于 / 问题反馈 / 退出」；关闭窗口默认最小化到托盘，后台定时同步与文件监听不中断）、**关于对话框**（版本/开源地址/版权/问题反馈邮箱）、**侧栏可折叠**、**首次启动功能导览页**（设置页可重置）、细滚动条（去浏览器感） |
| 厂商能力 | 归档恢复（阿里/腾讯/七牛）、又拍云用量查询（原生 REST）、**腾讯云统计（云监控 GetMonitorData，TC3 签名）**、预签名有效期按厂商上限收敛 |
| 界面与架构 | **科技感双主题界面**（玻璃拟态 / 冷色光晕 / 渐变标题 / 克制动效）、**右侧详情图片缩略预览 + 就近操作**、**cloudkit 可复用多云中间层**（接新云只改一层，外部程序可复用） |

## 快速开始

```bash
npm install
npm run dev        # 开发模式（HMR）
```

生产构建与打包：

```bash
npm run build      # 构建到 out/
npx electron .     # 运行生产构建
npm run dist       # NSIS 安装包（dist/）
```

### 便携版单文件 exe（免安装）

```bash
npm run dist:portable            # 按当前版本打包
node scripts/build-portable.mjs --bump patch   # 升版本号 → 同步文档 → 编译 → 打包
node scripts/build-portable.mjs --bump minor
node scripts/build-portable.mjs --bump major
```

产出 `dist/云枢-<版本>-便携版.exe`：**单个 exe 文件，双击即用，无需安装**（NSIS 自解压封装，运行时不写注册表、不落安装目录）。

版本号以 `package.json` 的 `version` 为唯一来源。脚本会把它同步到窗口标题、页面标题、状态栏、关于对话框、总览页，以及 README / 使用文档 / 技术实现文档——**代码与文档永远不会版本号打架**。

> 中国大陆网络若 Electron 二进制下载失败：设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 后重装。

### 微软商店版（MSIX）

```bash
npm run dist:msix      # 未签名商店包 → dist/msix/云枢CloudNexus-<版本>.msix
```

商店相关的一切（包身份、清单模板、打包脚本、上架文案）都收敛在 [`store/`](store/) 目录，
**主开源版的 `src/` 不含任何商店专属逻辑**，两份源码共用同一份 `src/`。

> 📘 **主开源版本升级后如何快速转成商店版** → [`store/docs/微软商店版本修改要求.md`](store/docs/微软商店版本修改要求.md)
> 里面有 5 步快速路径、逐项核对清单、「主版本改了什么 → 商店侧动哪里」对照表与产物自检命令。

## 系统托盘与退出行为

程序启动后会在 **Windows 右下角通知区域（系统托盘）** 常驻一个云形图标：

| 操作 | 行为 |
| --- | --- |
| 单击托盘图标 | 显示 / 隐藏主窗口 |
| 双击托盘图标 | 显示主窗口并置前 |
| 右键托盘图标 | 弹出菜单：显示/隐藏主窗口 · 关于 · 问题反馈 · 版权 · 退出 |
| 点击窗口「关闭」 | **默认最小化到托盘**（程序继续在后台运行，定时同步与文件监听不中断） |
| 双击桌面快捷方式 / 再次运行 exe | 唤醒已有实例并显示窗口（不会开出第二个进程） |
| 托盘菜单「退出」 | 真正结束进程 |

需要「关窗口即退出」的行为时，在 **设置 → 系统与托盘** 里关闭「关闭窗口时最小化到托盘」。

> 托盘常驻意味着程序退出前会占用一次单实例锁；若双击 exe 后程序毫无反应，先检查右下角托盘（图标可能已隐藏到「^」折叠区）。

## 版权与反馈

- 版权：Copyright © 2026 查文文（同时写入 exe 文件属性，可在「属性 → 详细信息」查看）
- 许可：**MIT**（开源，可自由使用、修改与再分发）
- 问题反馈：**wenwenzha@outlook.com**（关于对话框 / 欢迎页 / 设置页均可点击唤起系统邮件客户端，也可一键复制）
- 隐私政策：[PRIVACY.md](PRIVACY.md)（应用内「设置 → 隐私与数据」与「关于」对话框均有入口）

## 隐私与数据

- 不收集、不上传、不共享任何用户数据：无账号系统、无遥测、无崩溃上报、无广告、无应用内购买
- 所有请求由客户端直连云厂商 API，不经过任何第三方中转
- 凭据仅在本机以 Windows DPAPI（CurrentUser）加密保存，明文不落盘、不写日志
- 应用内「设置 → 隐私与数据」可查看数据目录并**一键清除全部本地数据**；
  Microsoft Store 版卸载时由系统包容器连同数据一并清除

## 质量基线

- `npm run typecheck`：主进程 tsc + 渲染层 vue-tsc 双端严格类型检查
- `npm test`：**235 个单元测试**（三方对比 / 过滤规则 / qetag / CRC64-XZ 向量 / 账号包加密 / **分页游标透传** / **下载续传基准** / **七牛时间戳量纲** / **IPC 通道白名单** / **日志脱敏** / **限速器令牌桶** / **超时兜底** / **异步扫描排除规则** / **冲突副本命名** / **OSS 响应头读取** / **七牛下载签名** / **版本号单一来源** / **托盘与版权信息** / **商店合规契约** / **上架材料合规契约** / **cloudkit 分层契约** / **又拍云目录与 MD5** / **COS putObject Body** / **又拍云删目录与目录自身伪项** / **上传 MIME 类型** / **跨厂商 headObject 误判**）
- 应用启动冒烟：窗口、数据库迁移、调度器/监听器加载无报错；实机 UI 自检 5/5（版本 / 版权 / 邮箱 / 渲染 / 托盘）
- **四厂商真机全链路闭环**：OSS / COS / Kodo / 又拍云均完成列举 → 上传 → 下载 MD5 校验 → 删除实测，同步任务 preview 无差异

## 技术栈与 UI 风格

Electron 45 + TypeScript 5 + **Vue 3.5 + Element Plus 2** + **TailwindCSS 4**（utility 层，仅 theme + utilities，
不启用 preflight 以保留 Element Plus 深度定制）；主进程 node:sqlite（零原生编译依赖）；
驱动层：ali-oss / cos-nodejs-sdk-v5 / **七牛官方 qiniu SDK** / 又拍云原生 REST。

UI 是「高密度工作台 + 克制科技感」：12px 基准字号贴近 Windows 原生，深空网格背景与冷色光晕做底，
玻璃拟态卡片、辉光描边、渐变标题与状态点脉冲做点缀；动效只用于入场错落与状态反馈，
导航与按钮保留即时响应。明暗双主题可切换，长时间使用不视觉疲劳。右侧详情面板支持图片缩略预览与就近操作。

## 安全

- 凭据经 Windows DPAPI（Electron safeStorage，CurrentUser 作用域）加密落盘，明文永不持久化；
- 所有请求直连厂商存储 API，无中转服务；日志与错误信息不含明文 AK/SK；
- 高危操作（批量删除、镜像删除、删除传播）二次确认 + 主进程文件日志留痕；首次同步零删除保护；
- **IPC 通道白名单**：渲染层只能调用 **58 个请求通道 + 5 个事件通道**，未登记通道在 preload 与主进程两侧均被拒绝；
- **日志脱敏**：写入前统一抹除 AK / SK / 口令 / Token，日志按天分文件、超限轮转、保留 7 天；主进程未捕获异常会留痕并退出。

## 代码结构

```
cloudkit/src/              【多云对接中间层】可独立复用，不依赖 Electron / Vue / 应用状态
  contracts.ts             驱动契约类型与常量（唯一来源）
  remotePath.ts            云端路径语义（目录 prefix 以 / 结尾，桶根为空串）
  util.ts / listAll.ts     错误识别（跨厂商 404）/ 全量分页 / MIME 推断
  deleteDirectory.ts       四家目录递归删除（又拍云先删文件再自底向上删目录实体）
  drivers/                 OSS / COS / Kodo / Upyun 四家驱动 + 可插拔注册表
src/shared/types.ts        统一类型与 IPC 契约；驱动契约从 cloudkit 再导出
src/shared/ipcChannels.ts  IPC 通道白名单（preload 与主进程共用）
src/shared/urlPolicy.ts    外部链接安全策略（仅 http/https，拒绝内网地址）
src/main/
  index.ts                 主进程入口（DB/日志/调度器/监听器/窗口 + 崩溃兜底）
  ipc.ts                   IPC 全量接线（58 请求 + 5 事件通道 + 白名单校验）
  core/drivers/            薄兼容层（实现已迁至 cloudkit，保留原导入路径）
  core/store/              node:sqlite（账号/设置/传输任务/同步快照/日志 + 迁移）
  core/transfer/           上传/下载队列（分片断点续传/并发/令牌桶限速）
  core/sync/               同步引擎/快照/三方对比/过滤/调度器/文件监听
  core/logging/            文件日志（分级 / 轮转 / 脱敏）
src/renderer/src/          Vue 3 UI（三栏工作台 + 常驻任务面板；SFC + <script setup>）
  views/                   OverviewView / FilesView / SyncView / SettingsView / WelcomeView
  components/              AccountModal / PreviewModal / LinkModals / TaskPanel / RightPanel / StatusBar
  styles/tech.css          Tailwind utility 层 + 科技感视觉令牌与动效
tests/                     纯逻辑与契约单元测试（235 例，含 cloudkit 分层契约）
```

三层分工：**展示层** `src/renderer/` 只发 IPC；**中间层** `cloudkit/` 收敛四家驱动的共性契约与踩坑
（又拍云目录实体 / MD5 hex、COS putObject Body、跨厂商 headObject 误判、路径尾斜杠），外部程序可直接
`import { createDriver } from '@cloudnexus/cloudkit'` 复用；**系统层** `src/main/core/` 负责 SQLite、
DPAPI、传输队列、同步引擎与日志。接入新云只需在 cloudkit 实现 `IStorageDriver` 并注册一行。

## 已知限制

- **四厂商已完成真实闭环验证**：OSS / COS / Kodo / 又拍云均按「列举 → 上传 → 下载 MD5 校验 → 删除」实测通过，同步任务 preview 无差异；后续新增厂商需按同一清单回归；
- 代理设置作用于 Chromium 会话层；SDK 的 Node 直连请求暂不受代理影响（驱动级代理待三期后续评估）；
- 上传限速对四厂商的普通上传均生效，但分片大文件上传由厂商 SDK 自行读流实现，不受限速约束；
- 七牛已接通分片 v2（putFileV2，支持断点续传），但七牛未开放「未完成分片任务」的列举接口，碎片清理对其不可用（OSS / COS / 又拍云可用）；归档恢复仅阿里/腾讯/七牛支持；
- 预签名有效期受厂商上限约束（阿里 V4 ≤7 天；七牛自定义；又拍云 SigV4 ≤7 天）；
- 回收站覆盖本地删除；远端删除仅有日志留痕（无云端回收站）；
- 深度搜索按前缀全量扫描（上限 5 万对象/500 结果），超大桶建议用前缀缩小范围。
