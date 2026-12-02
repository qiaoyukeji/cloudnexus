# Microsoft Store 上架材料

本目录汇集了把「云枢 CloudNexus」发布到 **Microsoft Store** 所需的全部材料与工具链。

> 微软商店只接受 **MSIX** 格式，不接受 NSIS 安装包或单文件 exe。
> 本目录提供的是把 Electron 产物转成 MSIX 的完整流程。

> 📘 **主开源版本升级后如何快速转成商店版**：
> 见 **[docs/微软商店版本修改要求.md](docs/微软商店版本修改要求.md)** —— 逐项核对清单。

---

## 应用身份（已由微软分配）

| 项 | 值 |
|---|---|
| 包身份名 `Identity/Name` | `F5E5ADD0.CloudNexus` |
| 发布者 `Identity/Publisher` | `CN=DAFF72A7-C861-4CA0-A51D-46A21512EF66` |
| 发布者显示名 | `查文文` |
| 包家族名（PFN） | `F5E5ADD0.CloudNexus_cccrbn06xtbny` |
| Store ID | `9NCM3VPR4CKM` |
| 商店链接 | https://apps.microsoft.com/detail/9NCM3VPR4CKM |

这些值已固化在 `store.config.json` 中，**打包脚本会强校验**，与合作伙伴中心不一致时直接拦下。

---

## 目录结构

```
store/
├── README.md              ← 你正在读的这份：总览与快速上手
├── store.config.json      ← 商店配置（包身份、描述、能力、关键词）
├── store.config.schema.json ← 商店配置的 JSON Schema（字段约束）
├── manifest/
│   └── AppxManifest.xml   ← MSIX 清单模板（宏由脚本替换）
├── assets/                ← 微软要求的全套图标（已生成，随仓库提交）
├── scripts/
│   ├── build-msix.mjs     ← 打包脚本（核心）
│   ├── generate-assets.mjs← 图标生成脚本
│   ├── generate-hero-image.mjs ← 超级英雄图合成（1920×1080）
│   ├── screenshot/        ←   商店截图实拍工具（CDP）
│   │   ├── run.sh         ←     一键：启动应用 → 逐页截图 → 收尾
│   │   ├── capture.mjs    ←     切页与截图逻辑
│   │   └── cdp.mjs        ←     CDP 客户端（Node 22 内置 WebSocket）
│   ├── toolchain.mjs      ← 工具链定位（Electron 缓存 / Windows SDK）
│   └── png.mjs            ← 极简 PNG 编解码（无第三方依赖）
├── listing/               ← 商店页面文案
│   ├── 应用描述.md         ←   名称、描述、产品功能、类别、关键词、年龄分级
│   ├── 审核说明.md         ←   认证说明（certification notes）填写内容
│   ├── 隐私政策.md         ←   隐私政策提交指引（正文在仓库根目录 PRIVACY.md）
│   ├── 截图规范.md         ←   截图尺寸要求与取图清单
│   ├── 截图说明.md         ← ★ 实拍截图清单与逐张提交文案（≤200 字符）
│   ├── screenshots/       ← ★ 实拍截图素材（6 张应用截图 + 1 张超级英雄图）
│   └── 更新说明.md         ←   每版提交注释模板
└── docs/
    ├── 上架清单.md           ← ★ 从注册账号到提交通过的逐项打勾手册
    └── 微软商店版本修改要求.md ← ★ 主版本升级后快速转商店版的核对清单
```

---

## 快速上手

### 一次性准备

```bash
# 1) 生成商店图标（从 build/icon.png 派生，已提交，可跳过）
node store/scripts/generate-assets.mjs

# 2) 打包 MSIX
node store/scripts/build-msix.mjs --build
```

产物：`dist/msix/云枢CloudNexus-<版本号>.0.msix`（版本号取自 `package.json`，如 `1.2.8` → `云枢CloudNexus-1.2.8.0.msix`）

### 每次发新版本

```bash
# 1) 改 package.json 的 version
# 2) 重新打包（版本号自动同步进清单，四段式）
node store/scripts/build-msix.mjs --build
```

### 重拍商店截图（改了界面才需要）

```bash
# ① 实拍各功能页面 → store/listing/screenshots/01~06-*.png
bash store/scripts/screenshot/run.sh

# ② 由总览页合成超级英雄图 → 07-超级英雄图-1920x1080.png
node store/scripts/generate-hero-image.mjs
```

> 截图是**实机拍摄**（1920×1080），不是设计稿 —— 商店策略 10.1.1 要求元数据
> 准确反映产品，用概念图属违规。
>
> ⚠️ **CDP 端口只在启动它的那条命令的网络命名空间内监听**，
> 所以「启动 → 等待 → 截图 → 收尾」必须在**同一条命令**内完成
> （已封装在 `run.sh` 里），拆开跑会 `ECONNREFUSED`。
>
> 截图依赖本机已配置的真实云存储账号，否则列表页是空状态。
> 逐张提交文案见 `store/listing/截图说明.md`。

### 本地安装测试（自动自签）

```bash
node store/scripts/build-msix.mjs --build --selfsign
```

`--selfsign` 自动生成与清单 `Publisher` 主题一致的自签证书并签名，
**签名成功之后**再尝试把证书加入受信任的根证书颁发机构。

> ⚠️ MSIX 侧载由 AppX 部署服务在**机器上下文**校验签名链，
> 证书必须位于「**本地计算机** → 受信任的根证书颁发机构」，写入该库需要**管理员权限**。
> 在无桌面交互的自动化环境里，写根证书库要走 CryptoUI 确认流程，
> `certutil` 会挂起、`Import-Certificate` 报「不允许使用 UI」——
> 脚本对此采用「限时执行 + 回读校验」，**导入失败只打印手动命令，不影响已签好的包**。
> 手动导入（管理员 PowerShell）：
> `certutil -f -addstore Root <.cer>`。

安装：

```powershell
Add-AppxPackage -Path ".\云枢CloudNexus-<版本号>.0.msix"
```

也可以用自己的证书：

```bash
export MSIX_CERT_FILE=/path/to/cert.pfx
export MSIX_CERT_PASSWORD=***
node store/scripts/build-msix.mjs --sign
```

> 提交 Microsoft Store **不需要**自备 CA 信任证书 —— 商店认证通过后会用自己的
> 证书重签。自签仅用于本机安装验证。
>
> 📦 **两种包别上传错**：
> `npm run dist:msix`（**不加** `--selfsign`）产出的 **未签名包**才是提交合作伙伴中心的那份；
> `--selfsign` 产出的包仅供本机安装测试。

---

## 关键设计

### 版本号单一来源

`package.json` 的 `version` 是唯一真相。打包时自动转成 MSIX 要求的四段式：

```
1.2.8  →  1.2.8.0
```

改一处即可，代码、文档、MSIX 清单全部同步。

### 能力声明的取舍

只声明三个能力，**刻意不声明 `broadFileSystemAccess`**：

| 能力 | 必要性 |
|---|---|
| `rescap:Capability runFullTrust` | **必需**。Electron 需要完整文件系统与子进程能力，缺失会导致启动即被沙箱拦截 |
| `Capability internetClient` | 必需。连接各云厂商存储 API |
| `Capability privateNetworkClientServer` | 访问自建 / 内网部署的对象存储端点 |

`broadFileSystemAccess` 是给**沙箱化 UWP 应用**用的；本应用以全信任模式运行，
已具备完整文件系统访问，声明它只会平白增加人工审核负担。

### 包内入口用 ASCII 名

electron-builder 产出的 exe 名取自 `productName`（当前为「云枢.exe」）。打包时
脚本会把它改名写入包内的 `app/CloudNexus.exe`，清单写
`Executable="app\CloudNexus.exe"`。中文名「云枢」只作为商店展示名出现在
`DisplayName` —— 避免非 ASCII 路径在包容器中的兼容性问题。

### MSIX 下不自定义 AUMID

MSIX 包的身份由包清单生成 AUMID（`<包家族名>!<应用 ID>`）。微软明确规定
「调用 `SetCurrentProcessExplicitAppUserModelID` 设置自己的 AUMID 的进程，
只能使用包模型环境为其生成的 AUMID，无法定义自定义 AUMID」。

因此应用在 `src/main/core/runtime.ts` 里用 Electron 的 `process.windowsStore`
判定运行环境，MSIX 下自动跳过 `app.setAppUserModelId()`；独立分发版仍照常设置
（否则任务栏会显示为 electron.exe）。

### 离线可打包

默认的 electron-builder 会从 GitHub 下载 Electron（151MB）与
winCodeSign / windows-kits-bundle 工具包，国内网络必然超时。

本目录的做法：

- 复用 `%LOCALAPPDATA%/electron/Cache` 里的 Electron zip 缓存
- 直接调用本机已装 Windows SDK 的 `makeappx.exe` / `signtool.exe`
  （可用 `MSIX_SDK_PATH` 指定路径）
- `electron-builder-binaries`（NSIS 等）走 npmmirror 镜像

### 体积优化

**① 语言包裁剪**：Electron 自带 55 个语言包共约 49MB，脚本只保留 `en-US` / `zh-CN` / `zh-TW`。

**② 生产依赖瘦身**（`electron-builder.yml` 的 `files` 排除规则）：

| 排除项 | 未压缩体积 | 为什么运行时不需要 |
|---|---|---|
| `typescript/**` | 22.5 MB | devDependency，只在开发机上有用 |
| `element-plus/**` | 42.8 MB | 渲染层未被外部化，已由 vite 全量打包进 `out/renderer/assets/*.js` |
| `vue/**`、`@vue/**`、`@vueuse/**`、`@element-plus/**` | 9.8 MB | 同上，组件均为静态 import |
| `@babel/**`、`@vue/compiler-sfc/**` | 11.2 MB | 构建期依赖 |
| `**/*.map`、`**/*.d.ts` | 40.4 MB | source map 与类型声明仅供开发期调试 |
| `.vite/**`、`.cache/**` | 5.3 MB | 工具缓存 |

**③ 移除 Electron 自带的 `dxcompiler.dll`**（24.6 MB）—— D3D12 的 HLSL 着色器编译器，
仅 WebGPU/Dawn 编译着色器时才加载；本应用不使用 WebGPU。
由 `scripts/after-pack.cjs`（electron-builder 的 `afterPack` 钩子）执行，
**只允许删白名单内的文件**，且删失败只警告不影响打包。

> ⚠️ **安全前提**：若将来给渲染层加上 `externalizeDepsPlugin`，
> element-plus / vue 会变成运行时 require，此时**必须同步放开**②里的排除规则，
> 否则应用启动即崩。`tests/packageSize.test.ts` 已锁定该前提。

**效果**：`app.asar` 138.8 MB → 22.4 MB；MSIX 商店包 172.4 MB → **138.9 MB**（-19.4%）；
便携版 114.6 MB → **102.6 MB**（-10.5%）。

---

## 上架前必须知道的几件事

**① 包身份已由微软分配，勿手改**

`store.config.json` 的 `identityName` 与 `publisher` **已写入合作伙伴中心分配的真实值**：

```
identityName : F5E5ADD0.CloudNexus
publisher    : CN=DAFF72A7-C861-4CA0-A51D-46A21512EF66
publisherDisplayName : 查文文
```

与合作伙伴中心不一致时上传会被拒（`package identity does not match`）。
若将来更换发布者账号，只需同步修改这三个字段；打包脚本会硬校验格式，
并在填成全零占位 GUID 时直接拦下。

> 主版本升级后如何转商店版：见 [`docs/微软商店版本修改要求.md`](docs/微软商店版本修改要求.md)。

**② 隐私政策必须是可公开访问的 URL**

策略 10.5.1：桌面应用**始终**需要可公开访问的隐私政策地址，即使不收集任何
个人信息。正式政策正文在仓库根目录的 [`PRIVACY.md`](../PRIVACY.md)，随开源仓库
维护，公开地址：

```
https://github.com/qiaoyukeji/cloudnexus/blob/main/PRIVACY.md
```

该地址已填入 `store.config.json` 的 `storeListing.privacyPolicyUrl`。
应用内「设置 → 隐私与数据」与「关于」对话框也提供该入口。

**③ 声明的语言必须是真正本地化过的**

应用当前只有**中文界面**，因此 `languages` 只有 `zh-CN`、清单 `<Resources>` 也只
声明 `zh-CN`、商店页面只提交中文文案与截图。声明了未本地化的语言属于「元数据与
实际不符」（策略 10.1.1），会被驳回。英文文案已备好，待完成英文本地化后启用。

**④ 最低系统版本三处必须一致**

Chromium 156（Electron 45 内核）已不支持 Windows 10 1809/1903/1909，
最低为 **Windows 10 版本 22H2（10.0.19045.0）**。以下三处必须完全一致
（策略 10.1.1 / 10.4.1）：

| 位置 | 值 |
|---|---|
| 商店页面「系统要求」 | 10.0.19045.0 |
| MSIX 清单 `MinVersion` | 10.0.19045.0 |
| 应用内「支持平台」文案 | `src/shared/appInfo.ts` 的 `MIN_WINDOWS_BUILD` |

**⑤ 认证说明（certification notes）是必填项**

策略 10.3.1 要求应用可被测试；若需要登录凭据必须在认证说明中提供演示账户。
本应用**无需登录**即可浏览全部界面，认证说明须写清「云端功能需审核方自备
任意云存储账号」，否则容易被判为「无法测试」。内容见
[`listing/审核说明.md`](listing/审核说明.md)。

---

## 完整流程

详见 **[docs/上架清单.md](docs/上架清单.md)** —— 从注册开发者账号、
预留包身份、构建、签名、本地测试，到合作伙伴中心逐项填写与提交，
每一步都有对应的勾选项与常见问题排查。

---

*云枢 CloudNexus · Copyright © 2026 查文文 · MIT License*
