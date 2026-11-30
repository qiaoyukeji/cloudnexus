# 云枢 CloudNexus（Windows）

> 统一管理 **阿里云 OSS · 腾讯云 COS · 七牛云 Kodo · 又拍云** 的本地桌面客户端：
> 多云文件浏览、上传下载（分片断点续传）、本地目录同步（快照 + 三方对比 + 冲突副本）、
> 定时/监听自动同步、预览、批量外链、碎片清理、临时外链。
>
> 使用文档见 [docs/使用文档.md](docs/使用文档.md)；技术实现见 [docs/技术实现文档.md](docs/技术实现文档.md)。

**当前版本 v0.3.0** · 应用名「云枢 CloudNexus」（枢 = 聚合枢纽），图标为云形 + 四厂商色圆点。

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
| 文件浏览器 | **经典三栏布局**（账号树 / 文件表格 / 属性详情面板）、**拖拽上传（虚线提示）**、分页列表/网格视图、预览（图片/文本）、批量删除、同桶复制/移动、前缀搜索、列表缓存、**每个按钮一句话悬浮提示** |
| 上传 | 文件/文件夹/**拖拽**、分片阈值可配、断点续传（checkpoint 持久化）、冲突三策略、并发可配、完整性校验、**上传限速已接入（四厂商均生效，全局共享令牌桶；分片大文件由厂商 SDK 自行读流，不受限速约束）** |
| 下载 | 单文件/批量/整目录、断点续传、限速、完整性校验 |
| 同步引擎 | 上传/下载/双向三种模式、**快照库 + 三方对比**（three-way merge）、镜像删除（高危开关）、删除传播、**冲突裁决参数化**（较新/较旧/较大/较小/保留双方/仅标记 + 败方副本）、**软删除回收站**、任务互斥与失败锁定、全量校对 |
| 触发方式 | 手动 / **定时周期（错期启动补跑）** / **文件监听自动（chokidar 防抖 + 溢出降级全量校对）** |
| 批量运维 | **批量外链（CSV 导出）**、**分片碎片查看与清理（阿里 OSS / 腾讯云 COS / 又拍云支持）**、**Bucket 统计**（含腾讯云云监控链路）、**批量复制/移动（跨目录）**、**深度模糊搜索**（子串/通配，整前缀扫描）、**文件清单导出 CSV** |
| 回收站 | **管理对话框**：列表 / 一键还原到原始路径 / 彻底删除 / 清空（manifest 记录原始路径） |
| 任务面板 | **常驻底部**（可收起）、上传/下载统一队列、简洁进度条、**失败项红色高亮置顶可见**、暂停/取消/重试、任务持久化重启恢复 |
| 桌面化细节 | **底部状态栏**（当前账号/Bucket、任务运行/失败、聚合速度、版本）、**关于对话框**（版本/开源地址/第三方组件）、**侧栏可折叠**、**首次启动功能导览页**（设置页可重置）、细滚动条（去浏览器感） |
| 厂商能力 | 归档恢复（阿里/腾讯/七牛）、又拍云用量查询（原生 REST）、**腾讯云统计（云监控 GetMonitorData，TC3 签名）**、预签名有效期按厂商上限收敛 |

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

## 质量基线

- `npm run typecheck`：主进程 tsc + 渲染层 vue-tsc 双端严格类型检查
- `npm test`：102 个单元测试（三方对比 / 过滤规则 / qetag / CRC64-XZ 向量 / 账号包加密 / **分页游标透传** / **下载续传基准** / **七牛时间戳量纲** / **IPC 通道白名单** / **日志脱敏** / **限速器令牌桶** / **超时兜底** / **异步扫描排除规则** / **冲突副本命名** / **OSS 响应头读取** / **七牛下载签名** / **版本号单一来源**）
- 应用启动冒烟：窗口、数据库迁移、调度器/监听器加载无报错

## 技术栈与 UI 风格

Electron 45 + TypeScript 5 + **Vue 3.5 + Element Plus 2**（渲染层由 React 迁移至 Vue，主进程与 IPC 契约不变）；
主进程 node:sqlite（零原生编译依赖）；驱动层：ali-oss / cos-nodejs-sdk-v5 / **七牛官方 qiniu SDK** / AWS S3 兼容（又拍云，path-style + SigV4）。

UI 对标 Everything / WinSCP：系统默认无衬线字体、12px 基准字号（贴近 Windows 原生）、低饱和蓝主色、
辅助色仅用于状态（成功绿 / 警告橙 / 失败红）、克制的边框与留白、极少动画——优先信息密度与操作效率，长时间使用不视觉疲劳。

## 安全

- 凭据经 Windows DPAPI（Electron safeStorage，CurrentUser 作用域）加密落盘，明文永不持久化；
- 所有请求直连厂商存储 API，无中转服务；日志与错误信息不含明文 AK/SK；
- 高危操作（批量删除、镜像删除、删除传播）二次确认 + 主进程文件日志留痕；首次同步零删除保护；
- **IPC 通道白名单**：渲染层只能调用 54 个已登记通道，未登记通道在 preload 与主进程两侧均被拒绝；
- **日志脱敏**：写入前统一抹除 AK / SK / 口令 / Token，日志按天分文件、超限轮转、保留 7 天；主进程未捕获异常会留痕并退出。

## 代码结构

```
src/shared/types.ts        统一类型与 IPC 契约（ObjectMeta/IStorageDriver/任务/同步/预览）
src/shared/ipcChannels.ts  IPC 通道白名单（preload 与主进程共用）
src/shared/urlPolicy.ts    外部链接安全策略（仅 http/https，拒绝内网地址）
src/main/
  index.ts                 主进程入口（DB/日志/调度器/监听器/窗口 + 崩溃兜底）
  ipc.ts                   IPC 全量接线（54 通道 + 白名单校验）
  core/drivers/            驱动抽象 + OSS/COS/Kodo(官方SDK)/Upyun(S3) 驱动 + 全量分页工具
  core/store/              node:sqlite（账号/设置/传输任务/同步快照/日志 + 迁移）
  core/transfer/           上传/下载队列（分片断点续传/并发/令牌桶限速）
  core/sync/               同步引擎/快照/三方对比/过滤/调度器/文件监听
  core/logging/            文件日志（分级 / 轮转 / 脱敏）
src/renderer/src/          Vue 3 UI（三栏工作台 + 常驻任务面板；SFC + <script setup>）
  views/                   FilesView / SyncView / SettingsView / WelcomeView
  components/              AccountModal / PreviewModal / LinkModals / TaskPanel / RightPanel / StatusBar
tests/                     纯逻辑与契约单元测试（69 例）
```

## 已知限制

- **尚未做四厂商真机全链路联调**：本版本经类型检查、69 项单元测试与代码级验证，接入真实 AK/SK 后仍需按「列举 → 上传 → 下载 → 校验」清单逐家回归（重点：腾讯云 COS 下载链路、七牛目录结构与时间戳与分片上传、又拍云 REST 上传）；
- 代理设置作用于 Chromium 会话层；SDK 的 Node 直连请求暂不受代理影响（驱动级代理待三期后续评估）；
- 上传限速对四厂商的普通上传均生效，但分片大文件上传由厂商 SDK 自行读流实现，不受限速约束；
- 七牛已接通分片 v2（putFileV2，支持断点续传），但七牛未开放「未完成分片任务」的列举接口，碎片清理对其不可用（OSS / COS / 又拍云可用）；归档恢复仅阿里/腾讯/七牛支持；
- 预签名有效期受厂商上限约束（阿里 V4 ≤7 天；七牛自定义；又拍云 SigV4 ≤7 天）；
- 回收站覆盖本地删除；远端删除仅有日志留痕（无云端回收站）；
- 深度搜索按前缀全量扫描（上限 5 万对象/500 结果），超大桶建议用前缀缩小范围。
