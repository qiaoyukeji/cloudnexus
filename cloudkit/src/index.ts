/**
 * CloudKit —— 云枢 CloudNexus 的多云对接中间层
 *
 * 分层边界：
 *   · 契约层（contracts）：统一元数据模型与驱动接口
 *   · 路径层（remotePath）：跨厂商云端路径语义归一
 *   · 工具层（util / listAll）：错误识别、校验、分页、限速接口
 *   · 驱动层（drivers）：OSS / COS / Kodo / Upyun 四家实现
 *   · 注册层（registry）：可插拔工厂，接新云只改这一层
 *
 * 本包不依赖 Electron、Vue 或任何应用状态，可独立用于其他 Node 程序。
 */
export * from './contracts'
export * from './remotePath'
export * from './util'
export * from './listAll'
export * from './deleteDirectory'
export * from './registry'

export { OssDriver } from './drivers/oss'
export { CosDriver } from './drivers/cos'
export { KodoDriver } from './drivers/kodo'
export { UpyunDriver } from './drivers/upyun'
