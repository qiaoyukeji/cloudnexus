// 主进程日志模块（审计 P1-15）
//
// 目标：让主进程异常不再「静默崩溃且不留痕」——
//   · 文件日志：按天分文件、单文件超限自动轮转、保留最近 7 天
//   · 级别过滤：与设置项 logLevel 打通（debug/info/warn/error）
//   · 脱敏：写入前抹掉 AK/SK/口令/Token 等敏感串
//   · 崩溃兜底：uncaughtException / unhandledRejection 记录后带出错误提示
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'

export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }
const MAX_FILE_BYTES = 2 * 1024 * 1024
const RETAIN_DAYS = 7

let logDir = ''
let currentLevel: LogLevel = 'info'

/** 敏感信息脱敏规则（写入前统一处理） */
const SENSITIVE_PATTERNS: Array<[RegExp, string]> = [
  [
    /(accessKeySecret|access_key_secret|secretKey|secret_key|secretAccessKey|password|passwd|pwd|token|authorization|x-upyun-authorization)\s*[:=]\s*"?[^\s,"'}]{3,}/gi,
    '$1=***'
  ],
  [/\b(LTAI[A-Za-z0-9]{10,})\b/g, 'LTAI***'],
  [/\b(AKID[A-Za-z0-9]{8,})\b/g, 'AKID***'],
  [/\bUpYun\s+[A-Za-z0-9_-]+:[a-f0-9]{16,}\b/gi, 'UpYun [已脱敏]'],
  [/(token=)([A-Za-z0-9:_-]{8,})/gi, '$1***']
]

export function redact(text: string): string {
  let out = text
  for (const [re, rep] of SENSITIVE_PATTERNS) out = out.replace(re, rep)
  return out
}

function today(): string {
  return new Date().toISOString().slice(0, 10).replace(/-/g, '')
}

function fileFor(day: string): string {
  return join(logDir, `app-${day}.log`)
}

/** 初始化日志目录；未初始化时仅输出到控制台 */
export function initLogger(dir: string, level: LogLevel = 'info'): void {
  logDir = dir
  currentLevel = level
  try {
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true })
    purgeOldLogs()
  } catch {
    logDir = '' // 目录不可用则退回控制台输出
  }
}

export function setLogLevel(level: LogLevel): void {
  currentLevel = level
}

export function getLogLevel(): LogLevel {
  return currentLevel
}

/** 日志文件路径（供「关于」页展示） */
export function logFilePath(): string {
  return logDir ? fileFor(today()) : ''
}

/** 清理超过保留期的历史日志 */
function purgeOldLogs(): void {
  try {
    const cutoff = Date.now() - RETAIN_DAYS * 86400_000
    for (const name of readdirSync(logDir)) {
      if (!name.startsWith('app-') || !name.endsWith('.log')) continue
      const p = join(logDir, name)
      try {
        if (statSync(p).mtimeMs < cutoff) unlinkSync(p)
      } catch {
        /* 单个文件清理失败不影响主流程 */
      }
    }
  } catch {
    /* 忽略 */
  }
}

/** 单文件超限轮转为 .1（只保留一代，避免磁盘膨胀） */
function rotateIfNeeded(path: string): void {
  try {
    if (!existsSync(path)) return
    if (statSync(path).size < MAX_FILE_BYTES) return
    const backup = `${path}.1`
    if (existsSync(backup)) unlinkSync(backup)
    renameSync(path, backup)
  } catch {
    /* 忽略 */
  }
}

/** 写入一条日志 */
export function log(level: LogLevel, scope: string, message: string, detail?: unknown): void {
  if (LEVEL_ORDER[level] < LEVEL_ORDER[currentLevel]) return
  const ts = new Date().toISOString()
  let line = `${ts} [${level.toUpperCase()}] [${scope}] ${redact(message)}\n`
  if (detail !== undefined) {
    let extra = ''
    try {
      extra = typeof detail === 'string' ? detail : JSON.stringify(detail)
    } catch {
      extra = String(detail)
    }
    line += `${redact(extra).slice(0, 4000)}\n`
  }
  // 控制台始终输出（便于开发期观察），文件按级别落盘
  if (level === 'error') console.error(line.trimEnd())
  else if (level === 'warn') console.warn(line.trimEnd())
  else console.log(line.trimEnd())

  if (!logDir) return
  try {
    const path = fileFor(today())
    rotateIfNeeded(path)
    // 新建文件先写 UTF-8 BOM：Windows 记事本 / PowerShell 5.1 默认按 ANSI 解码，
    // 无 BOM 时中文日志会显示为乱码
    if (!existsSync(path)) appendFileSync(path, '\uFEFF', 'utf-8')
    appendFileSync(path, line, 'utf-8')
  } catch {
    /* 写日志失败不能影响主流程 */
  }
}

export const logger = {
  debug: (scope: string, message: string, detail?: unknown): void => log('debug', scope, message, detail),
  info: (scope: string, message: string, detail?: unknown): void => log('info', scope, message, detail),
  warn: (scope: string, message: string, detail?: unknown): void => log('warn', scope, message, detail),
  error: (scope: string, message: string, detail?: unknown): void => log('error', scope, message, detail)
}
