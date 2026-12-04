# 云枢 CloudNexus：多云对象存储聚合管理客户端（含单文件交付）

#### 文章目录

- [一、背景与功能定位](#一背景与功能定位)
- [二、技术栈与架构](#二技术栈与架构)
  - [2.1 整体结构](#21-整体结构)
  - [2.2 技术选型](#22-技术选型)
  - [2.3 请求与数据流](#23-请求与数据流)
  - [2.4 数据与审计](#24-数据与审计)
  - [2.5 跨厂商差异收敛](#25-跨厂商差异收敛)
- [三、源码部署与运行](#三源码部署与运行)
  - [3.1 环境要求](#31-环境要求)
  - [3.2 仓库结构](#32-仓库结构)
  - [3.3 安装与首次启动](#33-安装与首次启动)
  - [3.4 开发模式](#34-开发模式)
  - [3.5 配置与数据](#35-配置与数据)
  - [3.6 自检](#36-自检)
- [四、exe 形态：取舍、打包与使用](#四exe-形态取舍打包与使用)
  - [4.1 为什么要有 exe](#41-为什么要有-exe)
  - [4.2 打包](#42-打包)
  - [4.3 运行 exe](#43-运行-exe)
  - [4.4 一次完整操作的闭环](#44-一次完整操作的闭环)
    - [4.4.1 新建账号](#441-新建账号)
    - [4.4.2 浏览、上传与下载](#442-浏览上传与下载)
    - [4.4.3 创建同步任务](#443-创建同步任务)
    - [4.4.4 自动触发与后台运行](#444-自动触发与后台运行)
    - [4.4.5 复盘与排错](#445-复盘与排错)
  - [4.5 另一种分发形态：MSIX 商店版](#45-另一种分发形态msix-商店版)
- [五、开源地址](#五开源地址)

## 一、背景与功能定位

同时维护阿里云 OSS、腾讯云 COS、七牛 Kodo、又拍云时，最烦的不是哪家 SDK 难用，而是**每家一个控制台、每家一套工具**：换个桶要重新登录，批量传文件要重复操作，本地目录和云端保持一致基本靠人工。聚合类商业工具多是 SaaS，凭据要托管到对方服务器；单厂商开源客户端又管不了跨云。

云枢 CloudNexus 的出发点是把这些都收进**一个 Windows 桌面窗口**：四厂商统一账号树与文件浏览、统一的传输队列、统一的同步引擎，凭据只在本机加密保存，所有请求由客户端直连厂商 API，没有中转服务。分发上提供**单文件便携版 exe**——拷到目标机器双击即用，不装运行时、不写注册表。

![云枢 CloudNexus 总览页：四厂商能力矩阵与快速上手](./blog-assets/overview.png)

| 环节 | 能做什么 | 内置约束 |
| --- | --- | --- |
| 账号接入 | 四厂商多账号、分组、连通性测试、密钥输入框旁官方控制台直达 | Windows DPAPI（safeStorage）加密落盘，明文不写日志；编辑时可一键明文查看 |
| 文件浏览 | 三栏工作台（账号树 / 文件表格 / 属性面板）、列表与网格、拖拽上传、图片与文本预览 | 目录按对象 key 前缀模拟；分页 500/页，「加载更多」续页 |
| 传输 | 分片断点续传、文件级并发、全局限速、批量与整目录下载、完整性校验 | 冲突三策略（覆盖 / 跳过 / 重命名）；上传限速对普通上传生效，分片大文件由 SDK 自行读流，不受限速约束 |
| 同步 | 上传 / 下载 / 双向三种模式，快照库 + 三方对比，定时与文件监听触发 | 首次同步零删除；冲突败方自动留 `.conflict-` 副本；本地删除进回收站 |
| 批量运维 | 批量外链与 CSV、批量复制 / 移动、碎片清理、Bucket 统计、深度搜索、清单导出 | 七牛未开放未完成分片列举，明确提示「不支持」而非伪装成「没有碎片」 |
| 桌面化 | 常驻任务面板、底部状态栏、系统托盘、亮暗主题、首次功能导览 | 关窗口默认最小化到托盘，定时同步与目录监听不中断 |
| 分发 | NSIS 安装包、单文件便携版 exe、Microsoft Store 的 MSIX 包 | `src/` 是共用内核，商店专属差异全部收敛在 `store/` |

面向的场景很具体：多云运维的日常巡检与批量搬运、文档管理员的本地备份、研发团队用双向同步维护工作目录。它不做多租户、不做集群、不做跨平台——**只支持 Windows 10 19045+ / Windows 11 x64**，边界越窄，行为越可预期。

## 二、技术栈与架构

### 2.1 整体结构

```
云枢 CloudNexus（Electron 45，内置 Node 22）
├─ Renderer（Vue 3.5 + Element Plus）
│  FilesView / SyncView / SettingsView / WelcomeView + TaskPanel
│  仅 UI：contextIsolation: true，nodeIntegration: false，无 Node 能力
├─ Preload（contextBridge）
│  invoke / on / getPathForFile —— 只暴露白名单 API
└─ Main（TypeScript 5 strict）
   ├─ ipc.ts              58 个请求通道接线 + 白名单双端校验
   ├─ core/drivers/       驱动抽象 + OSS / COS / Kodo / Upyun + 全量分页工具
   ├─ core/transfer/      上传下载队列（checkpoint / 并发 / 令牌桶限速）
   ├─ core/sync/          同步引擎 / 快照 / 三方对比 / 调度器 / 文件监听
   ├─ core/store/         node:sqlite（账号 / 设置 / 任务 / 快照 / 日志）
   ├─ core/logging/       文件日志（分级 / 轮转 / 脱敏）
   └─ tray.ts             系统托盘与单实例唤醒
```

业务逻辑全部收敛在主进程：凭据与密钥不出主进程，任务队列是单一事实来源，四家厂商 SDK 的 Node API 依赖也天然满足。渲染层只发请求、收事件。

### 2.2 技术选型

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 桌面框架 | Electron 45 | 四家厂商 JS SDK 齐全；`safeStorage` 直接封装 DPAPI；内置 `node:sqlite` 免去原生编译 |
| 语言 | TypeScript 5（strict） | 主进程 / 渲染层 / preload 共享 `src/shared/types.ts` 作为唯一契约源 |
| UI | Vue 3.5 + Element Plus 2 | 由 React 迁移而来，主进程与 IPC 契约零改动；设计令牌集中在 CSS 变量，亮暗主题复用同一套 |
| 构建 | electron-vite 6 + Vite 8 | main / preload / renderer 一体化构建；SDK 外置由主进程运行时 `require` |
| 数据库 | `node:sqlite` | 零原生模块，避免 `better-sqlite3` 的 `electron-rebuild` 问题；按 `PRAGMA` 检测缺失列后补列迁移 |
| 文件监听 | chokidar 3 | `awaitWriteFinish`、ignored 剪枝；防抖 2 秒，事件风暴 (>2000) 降级全量校对 |
| 驱动 | ali-oss 6 / cos-nodejs-sdk-v5 3 / qiniu 8 / 自研又拍云 REST + AWS S3 兜底 | 厂商差异在驱动层收敛，同步引擎只认统一 `ObjectMeta` |
| 打包 | electron-builder（NSIS / portable）+ Windows SDK（MSIX） | 一份源码产出三种分发形态 |

### 2.3 请求与数据流

请求方向是「渲染层 → 主进程」的 `invoke/handle`，事件方向是「主进程 → 渲染层」的 `send/on`，两张白名单表分开登记（`src/shared/ipcChannels.ts`）：58 个请求通道 + 5 个事件通道，preload 与主进程各校验一次，未登记通道直接拒绝。

以上传为例，一次请求的完整链路：

```
UI 选择/拖入文件 → ipc upload:enqueue → UploadManager 落库(pending)
→ kick() 按文件级并发取任务 → 冲突策略解析(headObject)
→ 按大小路由 putObject / multipartUpload → onProgress 节流(300ms)
→ 事件广播 + DB 进度落库 → 完成/失败落库 → kick() 补位
```

`headObject` 这一步看似普通，却踩过坑：它要区分「对象不存在（可以新建）」和「鉴权 / 网络故障」，四家 SDK 的表达方式完全不同，下文 2.5 会展开。

### 2.4 数据与审计

独立分发版的数据目录是 `%APPDATA%\cloud-store-agg\`，核心是 `cloudstore.db` 与同步回收站 `recycle\`。六张表：`accounts`（凭据密文与外链模板）、`settings`（JSON 键值）、`transfer_tasks`（任务与断点 checkpoint）、`sync_tasks`（任务配置与状态）、`sync_snapshots`（三方对比基准）、`sync_logs`（每次运行的明细）。

安全与审计是同一条线：

- 凭据经 DPAPI 加密后只存密文，明文仅驻留驱动实例内存；日志写入前统一抹除 AK / SK / 口令 / Token，按天分文件、保留 7 天；
- 高危操作（批量删除、镜像删除、删除传播）运行前二次确认并落文件日志；同步产生的本地删除先进回收站，设置页可一键还原到原始路径；
- 首次同步快照为空时，差异算法不产出任何删除动作；
- MSIX 版的用户数据由系统包容器接管，卸载即清除；独立分发版则在「设置 → 隐私与数据」提供一键清除全部本地数据。

### 2.5 跨厂商差异收敛

这块是开发过程中最容易被低估的部分，三个差异都必须在驱动层解决：

**① 目录前缀语义。** 统一契约是「目录型 prefix 一律以 `/` 结尾，桶根为空串」，实现点唯一（`src/shared/remotePath.ts`）。又拍云 REST 靠尾斜杠区分目录与文件（`docs` 报 40400001，`docs/` 才是列举），而且目录是实体——未创建的目录列举也报 404，因此上传前要逐级 `POST + folder=true` 建目录；OSS / COS / Kodo 则是字符串前缀语义。又拍云的 **S3 通道不归一化**，否则会改变 S3 侧的匹配结果。

**② SDK 怎么读本地文件。** OSS / Kodo 的 SDK 自己读路径；COS 的 `putObject` 只认 `Body`，传 `FilePath` 会被静默忽略，在发请求前就回调 `missing param Body`——表现是「小文件全挂、大文件正常」，因为只有 `sliceUploadFile` 认 `FilePath`。又拍云 REST 的 `Content-MD5` 要求 **32 位小写 hex**（不是常见的 base64），流式上传还必须显式给 `Content-Length`，否则 chunked 会被拒。

**③ 「对象不存在」怎么判。** OSS 是 `Object not exists` + `status:404`，Kodo 是 `no such file or directory`，COS 是 `code:NoSuchKey`，又拍云是 `HTTP 404`。`isNotFoundError()` 改为结构化字段优先、文本兜底，并先排除 401/403/5xx。这个缺陷的特征很有迷惑性：**同步正常、手动上传失败**——因为同步直传不做 head 探测。

**④ 目录删除的语义差异。** 前三家是虚拟前缀，删目录等价于删掉这个前缀下的所有 key；又拍云目录是**实体**，只能删空目录，必须先删完文件、再自底向上删目录实体。而且又拍云列举目录时会返回一个 `key` 恰等于目录前缀的「目录自身」占位项（size=0），不能被当成普通文件去删——否则同一路径删两次，第二次必报 404。这套差异收敛在 `cloudkit/src/deleteDirectory.ts`，UI 只需把目录 key 传给同一个删除接口。

**⑤ 上传 Content-Type。** 四家驱动把 `mimeType` 交给 SDK，但同步引擎和手动上传两条调用路径最初都没传，云端就全存成 `application/octet-stream`——本地预览却正常，因为读取侧早有按扩展名兜底。修复是在两条上传路径都用 `mimeFromExt(key)` 推断并传入。

这些坑都配了防回归测试，排查过程写在 `docs/故障修复记录-又拍云列举404.md` 与技术文档 §3；按版本归纳见 `docs/版本变更记录.md`。

## 三、源码部署与运行

这一节面向想从源码跑起来的人（二次开发、内网服务器常驻）；只想双击使用的读者可以直接跳到第四节。

### 3.1 环境要求

| 依赖 | 要求 |
| --- | --- |
| Node.js | 22 LTS（与 Electron 45 内置版本对齐；TypeScript 5 / Vite 8 需要较新 Node） |
| npm | 随 Node 安装 |
| 系统 | Windows 10 19045+ / Windows 11 x64；exe 打包仅 Windows |
| 不需要 | 原生编译工具链、数据库服务、Docker、反向代理 |
| 国内网络 | 设置 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/` 后再安装 |

### 3.2 仓库结构

```
cloudnexus/
├─ src/                    应用源码（开源版与商店版共用）
│  ├─ main/core/           drivers / store / transfer / sync / recycle / logging
│  ├─ main/{ipc,tray,index}.ts
│  ├─ preload/             contextBridge 白名单桥接
│  ├─ renderer/src/        Vue 3 UI（views / components / styles）
│  └─ shared/              类型 / IPC 通道 / URL 策略 / 应用信息
├─ store/                  仅商店版使用：清单、配置、素材、打包与自检脚本
├─ scripts/                build-portable.mjs（版本同步 + 打包）、after-pack.cjs
├─ tests/                  node:test 单元测试（不启动应用，可进 CI）
├─ docs/                   使用文档 / 技术实现 / 目录结构 / 故障修复记录
├─ build/                  图标源文件
└─ dist/ / out/            产物与中间构建目录（已 gitignore）
```

仓库最重要的一条结构约定：**`src/` 是共用内核，`store/` 是商店外壳**。`src/` 里不允许出现任何商店专属逻辑，渠道判定统一走 `process.windowsStore`。

### 3.3 安装与首次启动

```bash
git clone https://github.com/qiaoyukeji/cloudnexus.git
cd cloudnexus
npm install
npm run dev        # 开发模式，HMR
```

首次启动会进入「功能导览页」（设置页可重置），点击「开始使用」进入工作区；数据目录在 `%APPDATA%\cloud-store-agg\` 自动生成，右下角托盘出现云形图标。

运行生产构建：

```bash
npm run build      # 输出 main / preload / renderer 到 out/
npx electron .     # 运行生产构建
```

> 注意：`electron.exe .` 加载的是 `out/main/index.js`。改完驱动源码必须重新 `npm run build` 再验证，否则跑的还是旧代码，会误判「修复无效」。

### 3.4 开发模式

```bash
# npm run dev 本身就是 electron-vite 的开发模式，改源码自动热更新
npm run typecheck  # 主进程 tsc + 渲染层 vue-tsc 双端严格检查
npm test           # node:test + tsx 直跑 TS 用例
```

UI 改动后还可以跑一遍实机自检（通过 CDP 驱动真实渲染进程）：

```bash
npm run build
bash store/scripts/verify/run-verify.sh        # 全量：版本 / 版权 / 邮箱 / 渲染 / 托盘
bash store/scripts/verify/run-verify.sh render # 单项
```

### 3.5 配置与数据

| 项 | 位置 / 默认值 |
| --- | --- |
| 数据库 | `%APPDATA%\cloud-store-agg\cloudstore.db` |
| 同步回收站 | `%APPDATA%\cloud-store-agg\recycle\<日期>\`（默认保留 7 天，0 = 直接删除） |
| 账号凭据 | `accounts.credentials_cipher`，DPAPI（CurrentUser）密文 |
| 应用设置 | `settings` 表，JSON 键值，与 `DEFAULT_SETTINGS` 合并 |
| 传输任务 | `transfer_tasks`，checkpoint 为 JSON，重启后自动续传 |
| 同步任务 / 快照 / 日志 | `sync_tasks` / `sync_snapshots` / `sync_logs` |
| 文件日志 | 按天分文件，脱敏写入，保留 7 天 |

![设置页：并发、分片、限速与同步参数集中配置](./blog-assets/settings.png)

### 3.6 自检

```bash
npm run typecheck
npm test          # 235 例，覆盖三方对比 / 过滤规则 / qetag / CRC64-XZ / 断点续传 / IPC 白名单 / 商店契约 / 目录删除 / MIME 类型等
npm run build
```

`npm test` 的用例直接对应历史缺陷：分页游标漏传、续传校验恒失败、七牛时间戳差 1000 倍、限速器令牌耗尽后永久挂起、COS `missing param Body`、又拍云 MD5 格式等。这批契约测试是改动驱动层时最值得先跑的一道闸。

## 四、exe 形态：取舍、打包与使用

### 4.1 为什么要有 exe

源码部署要 `npm install`、一次构建、再起进程，对内网里的目标机器并不现实：那台机器往往没有 Node、没有管理员权限，也可能完全离线。便携版要解决的就是这件事：

- **零依赖安装**：Electron 运行时、四家 SDK、前端资源全部打进一个 exe，拷贝即用，不写注册表；
- **数据随行**：独立分发版的数据都在 `%APPDATA%\cloud-store-agg\`，「设置 → 隐私与数据」可一键清除；
- **后台不中断**：关闭窗口默认最小化到托盘，定时同步与文件监听继续跑；
- **单实例**：再次双击 exe 会唤醒已有窗口，不会开出第二个进程。

代价也很明确：单文件约 103 MB、只支持 Windows、托盘常驻时会占用单实例锁（双击没反应先查托盘）。

### 4.2 打包

| 依赖 | 说明 |
| --- | --- |
| Node.js 22 LTS + npm | 与开发态一致 |
| Windows 10 19045+ x64 | NSIS / portable 产物目标平台 |
| 本地 Electron 发行包（可选） | 脚本优先复用 `%LOCALAPPDATA%\electron\Cache` 里的 zip，省掉 151 MB 下载 |
| Windows SDK（可选） | 仅 MSIX 打包需要 `makeappx.exe` / `signtool.exe` |

```bash
npm run dist:portable                          # 按当前版本打包
node scripts/build-portable.mjs --bump patch   # 升版本 → 同步文档 → 编译 → 打包
node scripts/build-portable.mjs --bump minor
node scripts/build-portable.mjs --bump major
```

流水线六步：

| 步骤 | 动作 |
| --- | --- |
| 1 | 把 `package.json` 的版本同步到窗口标题、页面标题、README 与两份文档，并校验无占位符残留 |
| 2 | 整目录清理 `out/`、`dist/`（避开逐文件删除的批量删除限制） |
| 3 | `electron-vite build` 编译主进程 / preload / 渲染层 |
| 4 | 探测并复用本地 Electron zip 缓存，设置 builder-binaries 镜像 |
| 5 | `electron-builder --win portable`，中间产物落在系统临时目录 |
| 6 | 把最终 exe 拷回 `dist/`，清理临时目录 |

版本号**唯一来源**是 `package.json` 的 `version`；`--bump` 会连 `package-lock.json` 一起改，避免 `npm ci` 报锁文件过期。产物：

```
dist/云枢-1.2.11-便携版.exe    约 102.6 MB   双击即用
```

体积做过一轮瘦身：`electron-builder.yml` 的 `files` 排除已内联进 renderer 的 `vue` / `element-plus`、构建期依赖与 source map，`afterPack` 钩子移除运行时用不到的 `dxcompiler.dll`（24.6 MB，仅 WebGPU 需要）。`app.asar` 从 138.8 MB 降到 22.4 MB，便携版从 114.6 MB 降到 102.6 MB。

> 有一个不能回退的前提：**渲染层不能加 `externalizeDepsPlugin`**。一旦加上，`vue` / `element-plus` 变成运行时 `require`，上述排除规则必须同步放开，否则应用启动即崩。`tests/packageSize.test.ts` 锁定了这条约束。

### 4.3 运行 exe

拷到目标机器双击即可，不安装、不要管理员权限、不写注册表。首次运行自解压到临时目录（解压目录名 `云枢-<版本>`），之后：

- **数据目录**：`%APPDATA%\cloud-store-agg\`；
- **关闭窗口**：默认最小化到托盘，程序继续在后台执行定时同步与文件监听；托盘菜单「退出」才真正结束进程；
- **双击没反应**：先看右下角托盘是否已有实例（图标可能被折叠进「^」），再确认没有残留的旧进程占着单实例锁；如果是在终端里启动，先 `unset ELECTRON_RUN_AS_NODE` —— 这个环境变量会让 Electron 以纯 Node 模式启动，静默退出。

| 环境变量 | 作用 |
| --- | --- |
| `ELECTRON_MIRROR` | 构建期：Electron 二进制下载地址，国内建议 npmmirror |
| `ELECTRON_BUILDER_BINARIES_MIRROR` | 构建期：NSIS 等 builder-binaries 镜像 |
| `ELECTRON_RUN_AS_NODE` | 运行时必须为未设置状态，否则 exe 启动即退 |

### 4.4 一次完整操作的闭环

#### 4.4.1 新建账号

入口：**文件管理 → 左栏「+」**。选厂商、填凭据，保存前先点「测试连接」。每个密钥输入框旁都有官方密钥页直达链接；编辑已有账号时会自动回填已保存的凭据，可用「明文 / 隐藏」开关逐个查看，留空字段保存时保持原值。

| 厂商 | 必填 | 备注 |
| --- | --- | --- |
| 阿里云 OSS | AccessKeyId / AccessKeySecret / Region | 建议最小权限 RAM 子账号 |
| 腾讯云 COS | SecretId / SecretKey | Region 可不填，从 Bucket 列表获取 |
| 七牛 Kodo | AccessKey / SecretKey | 区域自动探测 |
| 又拍云 | 操作员名 / 操作员密码 | 填空间名走 REST 主通道；S3 凭证可选，兜底临时外链与 Range 下载 |

可填「分组标签」归拢账号树；填「自定义外链域名模板」（如 `https://cdn.qiaoyukeji.cn/{key}`）后，公有读桶的批量外链优先生成直链。

#### 4.4.2 浏览、上传与下载

左栏点 Bucket 进入，中栏按前缀逐层浏览，右栏看选中对象属性。工具栏可切列表 / 网格，文件直接拖进中栏即可上传到当前目录（出现虚线提示后松手）；文件夹请用「上传文件夹」按钮。冲突策略在工具栏下拉框选择覆盖 / 跳过 / 自动重命名。

下载支持单文件、多选与整目录，保存路径后保持云端目录结构；分片阈值默认 20 MB、分片 8 MB，断点记录持久化，**客户端重启后未完成任务自动续传**。其他常用动作：图片/文本预览、临时外链（10 分钟 / 1 小时 / 1 天 / 7 天，受厂商上限约束）、批量外链导出 CSV、批量复制 / 移动、深度搜索（`*.log` 这类通配）、导出清单、归档恢复与碎片清理。

![文件管理：左侧账号树、中间对象列表、底部常驻任务面板](./blog-assets/files.png)

#### 4.4.3 创建同步任务

入口：**同步任务 → 新建同步任务**。核心配置：

| 配置 | 说明 |
| --- | --- |
| 本地目录 | 被同步的本地文件夹 |
| 账号 / Bucket / 云端前缀 | 前缀如 `docs/2024/`，留空为桶根；末尾斜杠可省略，保存时自动补全 |
| 同步模式 | 上传同步（本地→云端备份）/ 下载同步 / 双向同步 |
| 排除 / 包含规则 | 每行一个通配符；`*.log` 匹配任意层级，`.git/`、`node_modules/` 整目录剪枝 |
| 镜像删除 / 删除传播 | 单向镜像删除默认关；双向删除传播默认开，运行前强确认 |
| 定时间隔 / 文件监听 | 分钟级周期，0 = 仅手动；监听默认 2 秒防抖 |
| 冲突裁决 | 较新 / 较旧 / 较大 / 较小 / 保留双方 / 仅标记，胜者之外的版本自动留副本 |

![同步任务页：三种触发方式与数据安全语义](./blog-assets/sync.png)

先点「预览」看变更计划（上传 / 下载 / 删云端 / 删本地 / 冲突五类），确认后再「运行」。首次同步没有快照时只做合并，绝不删除；如果任务显示「已锁定」，说明快照校验失败，点「全量校对」重建基准并解锁。

#### 4.4.4 自动触发与后台运行

定时同步由 `SyncScheduler` 每 30 秒 tick，错过周期（睡眠 / 关机）在应用启动后补跑一次；文件监听由 chokidar 驱动，本地变更防抖后触发，引擎忙时把事件暂存续跑，单窗口事件超过 2000 则放弃增量、直接全量校对。

这两条链路都要求程序在后台活着——所以窗口「关闭」默认只是隐藏到托盘。需要「关窗口即退出」时，到 **设置 → 系统与托盘** 关掉对应开关。

#### 4.4.5 复盘与排错

底部常驻任务面板统一显示上传 / 下载进度，失败项红色高亮置顶，可暂停 / 取消 / 重试；单条记录与「清空已结束」只删除界面记录，不影响文件。同步任务点「日志」可看每次运行的路径、动作、状态、字节数与错误原因。

| 现象 | 处理 |
| --- | --- |
| 双击 exe 毫无反应 | 查托盘是否有实例；查残留进程是否占着单实例锁；终端里先 `unset ELECTRON_RUN_AS_NODE` |
| 同步任务「已锁定」 | 点「校对」执行全量校对 |
| 又拍云列举 404 / 上传 MD5 不匹配 | 确认云端前缀以 `/` 结尾、目录已创建；REST 通道 MD5 用 32 位小写 hex |
| COS 报 `missing param Body` | 单文件上传必须传 `Body` + `ContentLength`，不能用 `FilePath` |
| 手动上传失败但同步正常 | 检查 `headObject` 的「对象不存在」识别是否被误判为鉴权错误 |
| 需撤销同步删除 | 设置页「管理回收站」一键还原到原始路径 |

### 4.5 另一种分发形态：MSIX 商店版

仓库同时产出 Microsoft Store 的 MSIX 包：

```bash
npm run dist:msix      # 未签名商店包 → dist/msix/
```

商店相关的一切（包身份、清单模板、图标资源、上架文案、截图与自检脚本）都在 `store/`，与主开源版共用同一份 `src/`。几个关键差异：MSIX 内**不自定义 AUMID**（包身份由清单生成，微软禁止进程自行设置），用户数据由系统包容器接管；能力只声明 `runFullTrust` + `internetClient` + `privateNetworkClientServer`，不申请 `broadFileSystemAccess`；隐私政策放在仓库根目录 `PRIVACY.md`。这样开源版可以自由分发，商店版可以独立迭代，互不污染。

## 五、开源地址

- 项目站点：https://qiaoyukeji.cn
- GitHub：https://github.com/qiaoyukeji/cloudnexus
- Gitee（国内镜像）：https://gitee.com/qiaoyukeji/cloudnexus
- Microsoft Store：Store ID `9NCM3VPR4CKM`
- 文档：仓库 `docs/` 下有使用文档、技术实现文档、目录结构说明与故障修复记录；`store/docs/` 下有商店版转换与上架清单

分支约定：`main` 为稳定分支，`develop` 为开发分支，改动在 `develop` 验证后再合并回 `main`。定制需求与问题反馈欢迎在仓库提 issue，或直接发邮件。

**当前版本 v1.2.11** · 许可 MIT · Copyright © 2026 查文文 · 项目站点：https://qiaoyukeji.cn · 反馈邮箱：qiaoyukeji@gmail.com

<!--
发布提示（不会渲染到博客正文）：
文中图片使用仓库内相对路径 docs/blog-assets/*.png。
粘贴到博客平台时，请在编辑器里逐个上传这 4 张 PNG，并把 ![](...) 里的路径替换成平台返回的图片地址。
-->
