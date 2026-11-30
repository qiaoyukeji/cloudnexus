# Microsoft Store 上架材料

本目录汇集了把「云枢 CloudNexus」发布到 **Microsoft Store** 所需的全部材料与工具链。

> 微软商店只接受 **MSIX** 格式，不接受 NSIS 安装包或单文件 exe。
> 本目录提供的是把 Electron 产物转成 MSIX 的完整流程。

---

## 目录结构

```
store/
├── README.md              ← 你正在读的这份：总览与快速上手
├── store.config.json      ← 商店配置（包身份、描述、能力、关键词）
├── manifest/
│   └── AppxManifest.xml   ← MSIX 清单模板（宏由脚本替换）
├── assets/                ← 微软要求的全套图标（已生成，随仓库提交）
├── scripts/
│   ├── build-msix.mjs     ← 打包脚本（核心）
│   ├── generate-assets.mjs← 图标生成脚本
│   ├── toolchain.mjs      ← 工具链定位（Electron 缓存 / Windows SDK）
│   └── png.mjs            ← 极简 PNG 编解码（无第三方依赖）
├── listing/               ← 商店页面文案
│   ├── 应用描述.md         ←   名称、描述、类别、关键词、年龄分级
│   ├── 隐私政策.md         ←   隐私政策全文（需部署为公开 URL）
│   ├── 截图规范.md         ←   截图尺寸要求与取图清单
│   └── 更新说明.md         ←   每版提交注释模板
└── docs/
    └── 上架清单.md         ← ★ 从注册账号到提交通过的逐项打勾手册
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

产物：`dist/msix/云枢_CloudNexus-0.3.0.0.msix`

### 每次发新版本

```bash
# 1) 改 package.json 的 version
# 2) 重新打包（版本号自动同步进清单，四段式）
node store/scripts/build-msix.mjs --build
```

### 本地安装测试（需证书）

```bash
export MSIX_CERT_FILE=/path/to/cert.pfx
export MSIX_CERT_PASSWORD=***
node store/scripts/build-msix.mjs --sign
```

```powershell
Add-AppxPackage -Path ".\云枢_CloudNexus-0.3.0.0.msix"   # 需管理员
```

---

## 关键设计

### 版本号单一来源

`package.json` 的 `version` 是唯一真相。打包时自动转成 MSIX 要求的四段式：

```
0.3.0  →  0.3.0.0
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

### 离线可打包

默认的 electron-builder 会从 GitHub 下载 Electron（151MB）与
winCodeSign / windows-kits-bundle 工具包，国内网络必然超时。

本目录的做法：

- 复用 `%LOCALAPPDATA%/electron/Cache` 里的 Electron zip 缓存
- 直接调用本机已装 Windows SDK 的 `makeappx.exe` / `signtool.exe`
  （可用 `MSIX_SDK_PATH` 指定路径）
- `electron-builder-binaries`（NSIS 等）走 npmmirror 镜像

### 体积优化

Electron 自带 55 个语言包共约 49MB，脚本只保留 `en-US` / `zh-CN` / `zh-TW`，
打包体积从 184.6MB 降到 172.4MB。

---

## 上架前必须知道的两件事

**① 包身份必须与合作伙伴中心预留的完全一致**

`store.config.json` 的 `identityName` 与 `publisher` 要**逐字符**复制自
合作伙伴中心（产品标识页面），差一个字符都会被拒。

默认填的 `qiaoyukeji.CloudNexus` / `CN=qiaoyukeji.CloudNexus` 是**占位值**，
预留好真实身份后请回填。

**② 隐私政策必须是可公开访问的 URL**

`listing/隐私政策.md` 是源文件，需先发布到 GitHub Pages / Gitee Pages，
再把 URL 填进 `store.config.json` 的 `storeListing.privacyPolicyUrl`。

---

## 完整流程

详见 **[docs/上架清单.md](docs/上架清单.md)** —— 从注册开发者账号、
预留包身份、构建、签名、本地测试，到合作伙伴中心逐项填写与提交，
每一步都有对应的勾选项与常见问题排查。

---

*云枢 CloudNexus · Copyright © 2026 qiaoyukeji · MIT License*
