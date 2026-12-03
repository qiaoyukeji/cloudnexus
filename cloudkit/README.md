# CloudKit

云枢 CloudNexus 的**多云对象存储对接中间层**。不依赖 Electron / Vue / 应用状态，任何 Node.js 程序都能直接复用。

## 分层边界

| 层 | 位置 | 职责 |
| --- | --- | --- |
| 展示层 | 应用 `src/renderer/` | Vue 3 UI，只发 IPC、收事件，不碰 SDK 与凭据 |
| **中间层** | `cloudkit/src/` | 统一契约、路径语义、分页、错误识别、四家驱动、可插拔注册表 |
| 系统底层 | 应用 `src/main/core/` | SQLite、DPAPI 凭据、日志、传输队列、同步引擎、调度器、托盘 |

应用侧 `src/main/core/drivers/*` 是薄兼容层，仅保留原有导入路径；实现全部在 `cloudkit/`。

## 复用方式

```ts
import { createDriver, normalizeRemotePrefix, isNotFoundError, listAllObjects } from '@cloudnexus/cloudkit'

const driver = createDriver({
  vendor: 'oss',
  accessKeyId: process.env.OSS_AK!,
  accessKeySecret: process.env.OSS_SK!,
  region: 'cn-hangzhou'
})

const page = await driver.listObjects('my-bucket', { prefix: normalizeRemotePrefix('docs') })
await driver.putObject('my-bucket', 'docs/a.txt', './a.txt')
```

凭据由使用方注入 —— 中间层不读取配置文件、不解密、不落盘，因此不绑定任何特定应用。

## 接入一家新云（只改中间层）

1. 在 `cloudkit/src/contracts.ts` 的 `VendorId` 增加标识。
2. 新建 `cloudkit/src/drivers/<vendor>.ts`，实现 `IStorageDriver` 接口。
3. 在 `cloudkit/src/registry.ts` 的 `registerBuiltinVendors()` 注册工厂。
4. 在 `cloudkit/src/index.ts` 导出驱动类。

展示层、传输层、同步引擎都只依赖 `IStorageDriver` 和 `ObjectMeta`，**一行都不用改**。

外部程序也可运行时注册，无需改包源码：

```ts
import { registerVendor } from '@cloudnexus/cloudkit'
registerVendor('minio', (creds) => new MyS3Driver(creds))
```

## 已固化的跨厂商坑

这一层的主要价值是把踩过的坑变成可复用实现：

- **路径语义**：目录型 prefix 一律 `/` 结尾、桶根为空串；又拍云 REST 依赖尾斜杠，S3 通道不归一化。
- **对象不存在识别**：结构化字段优先（`code`/`status`）+ 四家文本兜底，先排除鉴权/服务端错误。
- **又拍云 REST**：`Content-MD5` 为 32 位小写 hex（非 base64），流式上传必须显式 `Content-Length`；目录是实体，上传前逐级创建，**删除时只允许删空目录**——必须先删文件再自底向上删子目录/父目录。
- **目录删除**：`deleteDirectory(bucket, key)` 统一四家差异（前三家虚拟前缀 + 又拍云实体目录）；`deletePrefixRecursive` 提供通用实现，内置桶根保护与「列举截断即放弃删除」保护。
- **COS**：`putObject` 必须传 `Body` + `ContentLength`，`FilePath` 只有 `sliceUploadFile` 支持。
- **分页**：`listAllObjects` 回传上一页游标，并检测游标不前进，避免无限循环打 API。
- **完整性**：CRC64/XZ 向量、qetag（4MB 分块 SHA1 变体）、MIME 兜底、Windows 长路径。

## 类型来源

`cloudkit/src/contracts.ts` 是驱动契约的**唯一来源**；应用的 `src/shared/types.ts` 从中再导出，避免两边漂移。
