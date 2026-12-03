// 文件管理：左树（分组/账号/Bucket）+ 中表格（勾选/拖拽上传）+ 右详情联动
<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  Upload, Download, FolderAdd, Delete, Link, CopyDocument, Refresh, Plus,
  View, Lightning, PieChart, DeleteFilled, Search, Document, ArrowRight, Edit,
  MoreFilled, ArrowDown, List, Grid, Folder, Picture, Files, FolderOpened
} from '@element-plus/icons-vue'
import { call, fmtSize, fmtTime } from '../api'
import { store } from '../store'
import {
  DEFAULT_SETTINGS, VENDOR_LABELS, previewKindByExt,
  type AccountView, type BatchUrlItem, type BucketInfo, type BucketStat,
  type ConflictPolicy, type ObjectMeta, type ObjectPreview
} from '@shared/types'
import AccountModal from '../components/AccountModal.vue'
import PreviewModal from '../components/PreviewModal.vue'
import LinkModals from '../components/LinkModals.vue'
import RightPanel from '../components/RightPanel.vue'

interface Row { key: string; name: string; isDir: boolean; size?: number; mtime?: string; storageClass?: string }

/** 行类型图标：目录 / 图片 / 归档 / 通用文件，用色彩区分但不喧宾夺主 */
function rowIcon(r: Row): typeof Folder {
  if (r.isDir) return Folder
  if (previewKindByExt(r.key) === 'image') return Picture
  if (r.storageClass === 'Archive' || r.storageClass === 'DeepArchive') return Lightning
  return Document
}
function rowIconClass(r: Row): string {
  if (r.isDir) return 'rk-dir'
  if (previewKindByExt(r.key) === 'image') return 'rk-img'
  if (r.storageClass === 'Archive' || r.storageClass === 'DeepArchive') return 'rk-archive'
  return 'rk-file'
}

const accounts = ref<AccountView[]>([])
const buckets = reactive<Record<string, BucketInfo[]>>({})
const selAccountId = ref<string>()
const selBucket = ref<string>()
const prefix = ref('')
const items = ref<ObjectMeta[]>([])
const dirs = ref<string[]>([])
const nextToken = ref<string>()
const loading = ref(false)
const selection = ref<Row[]>([])
const tableRef = ref()

/**
 * 表格勾选回填（关键）：Element Plus 的 selection 列必须通过 @selection-change 取值。
 * 原实现从未绑定该事件，selection 恒为空数组 → 批量删除/外链/复制/移动/下载全部不可用。
 */
function onSelectionChange(rows: Row[]): void {
  selection.value = rows
}

function clearSelection(): void {
  tableRef.value?.clearSelection()
  selection.value = []
  // 同时清掉详情栏的选中对象：切换 Bucket / 目录后，
  // 详情栏若仍显示上一个空间的对象会造成误导（Key / Bucket 与列表对不上）
  store.selectedObject = null
  store.selectedTask = null
  store.rightPanelCollapsed = true
}
const policy = ref<ConflictPolicy>(DEFAULT_SETTINGS.conflictPolicy)
const viewMode = ref<'list' | 'grid'>('list')
const dragging = ref(false)
const dragDepth = ref(0)
/** 「更多操作」折叠面板的展开状态 */
const moreOpen = ref(false)

const accountOpen = ref(false)
const accountEditing = ref<AccountView | null>(null)
  const preview = ref<(ObjectPreview & { key: string }) | null>(null)
const previewLoading = ref(false)
const linkPayload = ref<{ type: 'single'; key: string; url: string; ttl: number } | { type: 'batch'; items: BatchUrlItem[] } | null>(null)
const mpList = ref<Array<{ key: string; uploadId: string; initiated?: string }> | null>(null)
const stat = ref<{ text: string; ok: boolean } | null>(null)
// 三期：深度搜索 / 批量复制移动 / 导出清单
const searchKeyword = ref('')
const searchMode = ref<'substring' | 'wildcard'>('substring')
const searchResults = ref<ObjectMeta[] | null>(null)
const searching = ref(false)

async function loadAccounts(): Promise<void> {
  accounts.value = await call<AccountView[]>('accounts:list')
  // 预取各账号 Bucket：el-tree 的 lazy 与 :data 混用会导致子节点不渲染，改为数据全量驱动
  await Promise.allSettled(accounts.value.map((a) => loadBuckets(a.id)))
}

function editAccountById(id: string): void {
  const acc = accounts.value.find((a) => a.id === id)
  accountEditing.value = acc ?? null
  accountOpen.value = true
}

/** 高危：删除账号（凭据同步清除，醒目二次确认） */
async function delAccountById(id: string): Promise<void> {
  const acc = accounts.value.find((a) => a.id === id)
  await ElMessageBox.confirm(
    `将删除账号「${acc?.name ?? id}」及其加密凭据，不可恢复。确认删除？`,
    '高危操作：删除账号',
    { type: 'error', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
  )
  await call('accounts:delete', { id })
  ElMessage.success('账号已删除')
  resetBuckets()
  await loadAccounts()
}

async function loadBuckets(accountId: string): Promise<BucketInfo[]> {
  const list = await call<BucketInfo[]>('buckets:list', { accountId })
  buckets[accountId] = list
  return list
}

async function listObjects(p: string, token?: string): Promise<void> {
  if (!selAccountId.value || !selBucket.value) return
  loading.value = true
  try {
    const page = await call<{ items: ObjectMeta[]; prefixes: string[]; nextToken?: string }>('objects:list', {
      accountId: selAccountId.value, bucket: selBucket.value, prefix: p, token
    })
    items.value = token ? [...items.value, ...page.items] : page.items
    dirs.value = page.prefixes
    nextToken.value = page.nextToken
  } catch (e) {
    ElMessage.error((e as Error).message)
  } finally {
    loading.value = false
  }
}

async function openBucket(accountId: string, bucket: string): Promise<void> {
  selAccountId.value = accountId
  selBucket.value = bucket
  prefix.value = ''
  clearSelection()
  // 状态栏展示当前账号 / Bucket
  const acc = accounts.value.find((a) => a.id === accountId)
  store.currentAccount = acc ? `${VENDOR_LABELS[acc.vendor]}·${acc.name}` : ''
  store.currentBucket = bucket
  await listObjects('')
}

async function enterDir(dir: string): Promise<void> {
  prefix.value = dir
  clearSelection()
  await listObjects(dir)
}

async function refresh(): Promise<void> {
  await listObjects(prefix.value)
}

const rows = computed<Row[]>(() => {
  if (searchResults.value) {
    return searchResults.value.map((m) => ({
      key: m.key,
      name: m.key.slice(prefix.value.length),
      isDir: false,
      size: m.size,
      mtime: m.lastModified,
      storageClass: m.storageClass
    }))
  }
  return [
    ...dirs.value
      .filter((d) => d !== prefix.value)
      .map((d) => ({ key: `dir:${d}`, name: d.slice(prefix.value.length).replace(/\/$/, '') || '/', isDir: true })),
    ...items.value.map((m) => ({
      key: m.key,
      name: m.key.slice(prefix.value.length),
      isDir: false,
      size: m.size,
      mtime: m.lastModified,
      storageClass: m.storageClass
    }))
  ]
})

// 账号分组（需求 6.1.4）：按 label 分组展示
const groups = computed(() => {  const g = new Map<string, AccountView[]>()
  for (const acc of accounts.value) {
    const k = acc.label?.trim() || '默认分组'
    if (!g.has(k)) g.set(k, [])
    g.get(k)!.push(acc)
  }
  return [...g.entries()].map(([label, accs]) => ({
    label,
    accs,
    children: accs.map((a) => ({
      key: `acc:${a.id}`,
      vendor: a.vendor,
      label: `${VENDOR_LABELS[a.vendor]} · ${a.name}`,
      children: (buckets[a.id] ?? []).map((b) => ({ key: `bucket:${a.id}:${b.name}`, label: b.name, leaf: true }))
    }))
  }))
})

function onNodeClick(data: { key: string }): void {
  const k = data.key
  if (k.startsWith('bucket:')) {
    const [, accountId, ...rest] = k.split(':')
    void openBucket(accountId, rest.join(':'))
  } else if (k.startsWith('acc:') || k.startsWith('grp:')) {
    const ids = k.startsWith('grp:')
      ? (groups.value.find((x) => `grp:${x.label}` === k)?.accs ?? []).map((a) => a.id)
      : [k.slice(4)]
    for (const id of ids) void loadBuckets(id).catch((e) => ElMessage.error((e as Error).message))
  }
}

// ---------- 上传 / 下载 ----------

async function uploadFiles(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  const files = await call<string[] | null>('dialog:pickFiles')
  if (!files?.length) return
  await call('upload:enqueue', {
    entries: files.map((f) => ({ accountId: selAccountId.value, bucket: selBucket.value, key: prefix.value + basenameOf(f), localPath: f })),
    conflictPolicy: policy.value
  })
  ElMessage.success(`已加入上传队列（${files.length} 个文件）`)
}

async function uploadFolder(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  const dir = await call<string | null>('dialog:pickFolder')
  if (!dir) return
  const n = await call<number>('upload:enqueueFolder', {
    dir, accountId: selAccountId.value, bucket: selBucket.value, prefix: prefix.value, conflictPolicy: policy.value
  })
  ElMessage.success(`文件夹已加入上传队列（${n} 个文件）`)
}

/** 拖拽上传：webUtils 解析真实路径，低调虚线提示（需求：拖拽区域虚线） */
function onDrop(e: DragEvent): void {
  dragging.value = false
  dragDepth.value = 0
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  const files = Array.from(e.dataTransfer?.files ?? [])
  if (!files.length) {
    ElMessage.info('请拖拽文件（文件夹上传请用工具栏按钮）')
    return
  }
  const entries = files
    .map((f) => ({ path: window.api.getPathForFile(f), name: f.name }))
    .filter((f) => f.path)
  if (!entries.length) return
  void call('upload:enqueue', {
    entries: entries.map((f) => ({ accountId: selAccountId.value, bucket: selBucket.value, key: prefix.value + f.name, localPath: f.path })),
    conflictPolicy: policy.value
  })
  ElMessage.success(`已加入上传队列（${entries.length} 个文件）`)
}

async function downloadSelected(saveDir?: string): Promise<void> {
  const files = selection.value.filter((r) => !r.isDir)
  if (!files.length) {
    ElMessage.warning(selection.value.length ? '勾选的是目录，请用工具栏的「下载当前目录」' : '请先勾选文件')
    return
  }
  const dir = saveDir ?? (await call<string | null>('dialog:pickFolder'))
  if (!dir || !selAccountId.value || !selBucket.value) return
  await call('download:enqueue', {
    entries: files.map((r) => ({
      accountId: selAccountId.value, bucket: selBucket.value, key: r.key,
      savePath: dir.replace(/[\\/]+$/, '') + '\\' + r.key.replace(/\//g, '\\'), size: r.size ?? 0
    })),
    conflictPolicy: policy.value
  })
  ElMessage.success(`已加入下载队列（${files.length} 个文件）`)
}

async function downloadFolder(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  const dir = await call<string | null>('dialog:pickFolder')
  if (!dir) return
  const n = await call<number>('download:enqueuePrefix', {
    accountId: selAccountId.value, bucket: selBucket.value, prefix: prefix.value, saveDir: dir, conflictPolicy: policy.value
  })
  ElMessage.success(`当前目录已加入下载队列（${n} 个文件）`)
}

// ---------- 对象操作（高危操作醒目确认） ----------

async function mkdir(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  const { value } = await ElMessageBox.prompt('以 0 字节对象模拟目录（`/` 结尾）', '新建虚拟目录', {
    inputPattern: /^\S+$/, inputErrorMessage: '请输入名称', inputPlaceholder: '如 docs/2024/'
  })
  const key = prefix.value + value.replace(/^\/+/, '') + (value.endsWith('/') ? '' : '/')
  await call('objects:mkdir', { accountId: selAccountId.value, bucket: selBucket.value, key })
  await refresh()
}

async function copyMove(row: Row, op: 'copy' | 'move'): Promise<void> {
  const { value } = await ElMessageBox.prompt(op === 'copy' ? '同桶复制到目标 key' : '移动 = 复制 + 删除源对象', '复制 / 移动', {
    inputValue: row.key, inputPattern: /^\S+$/, inputErrorMessage: '目标 key 不能为空'
  })
  if (!value || value === row.key) return
  await call(op === 'copy' ? 'objects:copy' : 'objects:move', {
    accountId: selAccountId.value, bucket: selBucket.value, srcKey: row.key, dstKey: value
  })
  ElMessage.success(op === 'copy' ? '复制完成' : '移动完成（复制+删除）')
  await refresh()
}

/** 高危：批量删除（醒目二次确认，需求：区分高危操作） */
async function deleteSelected(): Promise<void> {
  if (!selection.value.length) {
    ElMessage.warning('请先勾选')
    return
  }
  // 目录行 key 带 dir: 前缀（UI 构造），传给后端前必须去掉；
  // 后端按「/ 结尾」识别目录并递归删除，绝不能把 dir:docs/ 当字面 key 删。
  const dirKeys = selection.value.filter((r) => r.isDir).map((r) => r.key.replace(/^dir:/, ''))
  const fileKeys = selection.value.filter((r) => !r.isDir).map((r) => r.key)
  const keys = [...dirKeys, ...fileKeys]
  const parts: string[] = []
  if (dirKeys.length) parts.push(`${dirKeys.length} 个目录及其全部内容`)
  if (fileKeys.length) parts.push(`${fileKeys.length} 个文件`)
  try {
    await ElMessageBox.confirm(
      `将永久删除${parts.join('和')}（不可恢复）：\n${keys.slice(0, 5).join('\n')}${keys.length > 5 ? `\n... 等 ${keys.length} 项` : ''}${dirKeys.length ? '\n\n注意：删除目录会递归删除其中所有对象和子目录。' : ''}`,
      '高危操作：批量删除',
      { type: 'error', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger', customStyle: { border: '1px solid var(--c-danger)' } as never }
    )
  } catch {
    return // 用户点取消：正常结束，不算失败
  }
  // IPC 失败必须显式提示。此前 call() 抛错变成未捕获的 Promise rejection，
  // 界面既不删除也不报错，用户只看到「点删除没反应」，无从定位。
  try {
    const res = await call<{ files: number; dirs: number; objectsInDirs: number }>('objects:delete', {
      accountId: selAccountId.value, bucket: selBucket.value, keys
    })
    ElMessage.success(
      res.dirs
        ? `已删除 ${res.dirs} 个目录（含 ${res.objectsInDirs} 个对象）和 ${res.files} 个文件`
        : `已删除 ${res.files} 个对象`
    )
    clearSelection()
    await refresh()
  } catch (e) {
    ElMessage.error(`删除失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

/** 详情面板单对象删除：复用批量删除的二次确认与刷新链路 */
async function deleteByKey(key: string): Promise<void> {
  if (!selAccountId.value || !selBucket.value) return
  try {
    await ElMessageBox.confirm(
      `将永久删除「${key}」（不可恢复）。`,
      '高危操作：删除对象',
      { type: 'error', confirmButtonText: '确认删除', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger' }
    )
  } catch {
    return // 用户点取消
  }
  try {
    await call('objects:delete', { accountId: selAccountId.value, bucket: selBucket.value, keys: [key] })
    ElMessage.success('已删除')
    store.selectedObject = null
    store.rightPanelCollapsed = true
    await refresh()
  } catch (e) {
    ElMessage.error(`删除失败：${e instanceof Error ? e.message : String(e)}`)
  }
}

async function genLink(key: string, ttl: number): Promise<void> {
  const url = await call<string>('objects:tempUrl', { accountId: selAccountId.value, bucket: selBucket.value, key, ttlSeconds: ttl })
  linkPayload.value = { type: 'single', key, url, ttl }
}

async function batchLinks(): Promise<void> {
  const files = selection.value.filter((r) => !r.isDir)
  if (!files.length) {
    ElMessage.warning(selection.value.length ? '临时外链仅支持文件，请重新勾选' : '请先勾选文件')
    return
  }
  const keys = files.map((r) => r.key)
  const items = await call<BatchUrlItem[]>('objects:tempUrlBatch', {
    accountId: selAccountId.value, bucket: selBucket.value, keys, ttlSeconds: 3600
  })
  linkPayload.value = { type: 'batch', items }
}

async function openPreview(key: string): Promise<void> {
  preview.value = { kind: 'unsupported', size: 0, key }
  previewLoading.value = true
  try {
    const res = await call<ObjectPreview>('objects:preview', { accountId: selAccountId.value, bucket: selBucket.value, key })
    preview.value = { ...res, key }
  } catch (e) {
    preview.value = null
    ElMessage.error((e as Error).message)
  } finally {
    previewLoading.value = false
  }
}

async function restoreArchive(key: string): Promise<void> {
  await call('objects:restore', { accountId: selAccountId.value, bucket: selBucket.value, key, days: 1 })
  ElMessage.success('已发起归档恢复（异步，耗时视厂商而定）')
}

async function openMultipart(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  try {
    mpList.value = await call<Array<{ key: string; uploadId: string; initiated?: string }>>('objects:multipartList', {
      accountId: selAccountId.value, bucket: selBucket.value
    })
  } catch (e) {
    // 厂商不支持列举时明确提示，避免与「确实没有碎片」混淆
    mpList.value = []
    ElMessage.error(e instanceof Error ? e.message : String(e))
  }
}

async function abortPart(it: { key: string; uploadId: string }): Promise<void> {
  await call('objects:multipartAbort', { accountId: selAccountId.value, bucket: selBucket.value, ...it })
  ElMessage.success('分片任务已清理')
  await openMultipart()
}

async function openStat(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  stat.value = { text: '查询中...', ok: true }
  try {
    const s = await call<BucketStat | null>('objects:bucketStat', { accountId: selAccountId.value, bucket: selBucket.value })
    stat.value = !s || (s.capacityBytes === undefined && s.objectCount === undefined)
      ? { text: '当前厂商暂不支持直接统计（腾讯云需走云监控），详见使用文档。', ok: false }
      : {
          text: `容量：${s.capacityBytes !== undefined ? fmtSize(s.capacityBytes) : '不支持'}\n对象数：${s.objectCount ?? '不支持'}\n数据时间：${s.asOf ? fmtTime(s.asOf) : '-'}（统计接口有延迟与限频）`,
          ok: true
        }
  } catch (e) {
    stat.value = { text: (e as Error).message, ok: false }
  }
}

function selectRow(row: Row): void {
  const meta =
    items.value.find((i) => i.key === row.key) ?? searchResults.value?.find((i) => i.key === row.key)
  store.selectedTask = null
  store.selectedObject = meta
    ? {
        ...meta,
        bucket: selBucket.value ?? '',
        accountId: selAccountId.value ?? '',
        urlTemplate: accounts.value.find((a) => a.id === selAccountId.value)?.urlTemplate
      }
    : null
  // 选中对象即展开详情栏：默认收起以把横向空间让给列表，需要看属性时再拉开
  if (meta) store.rightPanelCollapsed = false
}

// ---------- 三期：深度搜索 / 批量复制移动 / 导出清单 ----------

async function deepSearch(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  if (!searchKeyword.value.trim()) {
    ElMessage.warning('请输入搜索关键字')
    return
  }
  searching.value = true
  try {
    const res = await call<{ items: ObjectMeta[]; scanned: number; truncated: boolean }>('objects:deepSearch', {
      accountId: selAccountId.value,
      bucket: selBucket.value,
      prefix: prefix.value,
      keyword: searchKeyword.value.trim(),
      mode: searchMode.value
    })
    searchResults.value = res.items
    ElMessage.success(`扫描 ${res.scanned} 个对象，命中 ${res.items.length}${res.truncated ? '（已达上限截断）' : ''}`)
  } catch (e) {
    ElMessage.error((e as Error).message)
  } finally {
    searching.value = false
  }
}

function clearSearch(): void {
  searchResults.value = null
  searchKeyword.value = ''
}

async function batchCopyMove(move: boolean): Promise<void> {
  const files = selection.value.filter((r) => !r.isDir)
  if (!files.length) {
    ElMessage.warning(selection.value.length ? '批量复制/移动仅支持文件，请重新勾选' : '请先勾选对象')
    return
  }
  if (!selAccountId.value || !selBucket.value) return
  const { value } = await ElMessageBox.prompt(
    move ? '移动（复制 + 删除源）勾选对象到目标目录前缀' : '复制勾选对象到目标目录前缀',
    move ? '批量移动' : '批量复制',
    { inputPlaceholder: '如 backup/2024/（留空 = 桶根）', inputValue: prefix.value }
  )
  const res = await call<{ total: number; ok: number; skipped: number; failed: string[] }>('objects:batchCopy', {
    accountId: selAccountId.value,
    bucket: selBucket.value,
    srcKeys: files.map((r) => r.key),
    dstPrefix: value.trim(),
    move
  })
  const summary = `完成 ${res.ok}/${res.total}${res.skipped ? `（跳过同名 ${res.skipped}）` : ''}${res.failed.length ? `，失败 ${res.failed.length}：${res.failed.slice(0, 2).join('; ')}` : ''}`
  if (res.failed.length) ElMessage({ type: 'warning', message: summary, duration: 6000 })
  else ElMessage.success(summary)
  clearSearch()
  await refresh()
}

async function exportList(): Promise<void> {
  if (!selAccountId.value || !selBucket.value) {
    ElMessage.warning('请先在左侧选择 Bucket')
    return
  }
  const res = await call<{ count: number; savePath: string }>('objects:exportCsv', {
    accountId: selAccountId.value,
    bucket: selBucket.value,
    prefix: prefix.value
  })
  if (res.count) ElMessage.success(`已导出 ${res.count} 条 → ${res.savePath}`)
}

function onTtl(ttl: number, key: string): void {
  void genLink(key, ttl)
}

/** 概览统计：账号数 / 空间数 / 当前目录对象数 / 已勾选数 */
const bucketCount = computed(() => (selAccountId.value ? (buckets[selAccountId.value] ?? []).length : 0))

function basenameOf(p: string): string {
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return i >= 0 ? p.slice(i + 1) : p
}

function resetBuckets(): void {
  for (const k of Object.keys(buckets)) delete buckets[k]
}

// ---------- 折叠下拉面板（更多操作） ----------

/** 触发「更多操作」中的某项：先收起面板，再执行，避免弹窗叠在面板上 */
async function runMore(fn: () => void | Promise<void>): Promise<void> {
  moreOpen.value = false
  await fn()
}

// ---------- 树节点右键上下文菜单 ----------

interface CtxMenu {
  x: number
  y: number
  key: string
  label: string
}

const ctx = ref<CtxMenu | null>(null)
const ctxEl = ref<HTMLElement | null>(null)

function onNodeContextMenu(event: MouseEvent, data: { key: string; label?: string }): void {
  const k = String(data.key)
  if (!k.startsWith('acc:') && !k.startsWith('bucket:')) return
  event.preventDefault()
  event.stopPropagation()
  // 贴边时收敛位置，避免菜单溢出窗口
  const x = Math.min(event.clientX, window.innerWidth - 232)
  const y = Math.min(event.clientY, window.innerHeight - 300)
  ctx.value = { x, y, key: k, label: String(data.label ?? '') }
}

function closeCtx(): void {
  ctx.value = null
}

function ctxAccountId(): string | null {
  const c = ctx.value
  if (!c) return null
  if (c.key.startsWith('bucket:')) return c.key.split(':')[1] ?? null
  if (c.key.startsWith('acc:')) return c.key.slice(4)
  return null
}

function ctxBucket(): string | null {
  const c = ctx.value
  if (!c || !c.key.startsWith('bucket:')) return null
  return c.key.split(':').slice(2).join(':')
}

/** 定位到右键的 Bucket 并加载其内容（不改变当前已选账号时无需重复加载） */
async function ctxFocusBucket(): Promise<boolean> {
  const aid = ctxAccountId()
  const bucket = ctxBucket()
  if (!aid) return false
  if (bucket) {
    if (selAccountId.value !== aid || selBucket.value !== bucket) await openBucket(aid, bucket)
    return true
  }
  await loadBuckets(aid).catch((e) => ElMessage.error((e as Error).message))
  return true
}

async function ctxOpenBucket(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (!ok) return
}

async function ctxUploadFiles(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (ok) await uploadFiles()
}

async function ctxUploadFolder(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (ok) await uploadFolder()
}

async function ctxDownloadFolder(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (ok) await downloadFolder()
}

async function ctxMkdir(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (ok) await mkdir()
}

async function ctxMultipart(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (ok) await openMultipart()
}

async function ctxStat(): Promise<void> {
  const ok = await ctxFocusBucket()
  closeCtx()
  if (ok) await openStat()
}

function ctxEditAccount(): void {
  const id = ctxAccountId()
  closeCtx()
  if (id) editAccountById(id)
}

async function ctxDeleteAccount(): Promise<void> {
  const id = ctxAccountId()
  closeCtx()
  if (id) await delAccountById(id)
}

/** 点击菜单外部时自动关闭 */
function onDocClick(e: MouseEvent): void {
  if (!ctx.value) return
  const el = ctxEl.value
  if (el && !el.contains(e.target as Node)) closeCtx()
}

onMounted(() => {
  document.addEventListener('click', onDocClick)
  void loadAccounts()
})
onUnmounted(() => document.removeEventListener('click', onDocClick))
</script>

<template>
  <div style="flex: 1; min-width: 0; display: flex; overflow: hidden">
    <!-- 左：分组/账号/Bucket 树（可折叠，需求：侧栏可折叠） -->
    <div class="col-tree" :style="{ width: store.treeCollapsed ? '16px' : '240px' }">
      <template v-if="!store.treeCollapsed">
        <div class="panel-title">
          <span>存储账号</span>
          <span>
            <el-tooltip content="新增存储账号（阿里云OSS / 腾讯云COS / 七牛Kodo / 又拍云）" placement="bottom">
              <el-button size="small" type="primary" :icon="Plus" aria-label="新增存储账号" @click="accountOpen = true; accountEditing = null" />
            </el-tooltip>
            <el-tooltip content="导出/导入账号（换电脑迁移，凭据口令加密）" placement="bottom">
              <el-button size="small" text @click="store.view = 'settings'">⇅</el-button>
            </el-tooltip>
            <el-tooltip content="折叠侧栏" placement="bottom">
              <el-button size="small" text @click="store.treeCollapsed = true">«</el-button>
            </el-tooltip>
          </span>
        </div>
      <el-tree
        :data="groups"
        node-key="key"
        :props="{ label: 'label', children: 'children', isLeaf: 'leaf' }"
        default-expand-all
        @node-click="onNodeClick"
        @node-contextmenu="onNodeContextMenu"
      >
        <template #default="{ data }">
          <span style="display: flex; align-items: center; gap: 6px; min-width: 0">
            <span v-if="data.vendor" class="vendor-dot" :class="data.vendor" :title="data.vendor" />
            <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">{{ data.label }}</span>
            <span
              v-if="String(data.key).startsWith('acc:')"
              class="node-actions"
              @click.stop
            >
              <el-tooltip content="编辑账号（名称/分组/凭据）" placement="top">
                <el-button size="small" text :icon="Edit" aria-label="编辑账号" @click.stop="editAccountById(String(data.key).slice(4))" />
              </el-tooltip>
              <el-tooltip content="删除账号（同时清除凭据）" placement="top">
                <el-button size="small" text type="danger" :icon="Delete" aria-label="删除账号" @click.stop="delAccountById(String(data.key).slice(4))" />
              </el-tooltip>
            </span>
          </span>
        </template>
      </el-tree>
      </template>
      <div v-else class="tree-strip" title="展开侧栏" @click="store.treeCollapsed = false">»</div>
    </div>

    <!-- 中：工具栏 + 表格/网格 -->
    <div
      class="col-main"
      style="position: relative"
      @dragenter.prevent="dragDepth++; dragging = true"
      @dragleave.prevent="dragDepth--; if (dragDepth <= 0) dragging = false"
      @dragover.prevent
      @drop.prevent="onDrop"
    >
      <div v-if="dragging" class="drop-hint">松开鼠标上传到当前目录：{{ prefix || '/' }}（文件夹请用工具栏按钮）</div>

      <!-- 固定主按钮栏：高频传输操作常驻，低频运维功能收进「更多操作」 -->
      <div class="action-bar">
        <el-button size="small" type="primary" :icon="Upload" @click="uploadFiles">上传</el-button>
        <el-tooltip content="递归上传整个文件夹（保留相对路径，自动排除 .git/ 等）" placement="bottom">
          <el-button size="small" :icon="FolderAdd" @click="uploadFolder">上传文件夹</el-button>
        </el-tooltip>
        <span class="action-sep" />
        <el-tooltip content="下载已勾选的对象到本地目录" placement="bottom">
          <el-button size="small" :icon="Download" :disabled="!selection.length" @click="downloadSelected()">
            下载所选
          </el-button>
        </el-tooltip>
        <el-tooltip content="按当前前缀下载整个目录（保持目录结构）" placement="bottom">
          <el-button size="small" :icon="Download" @click="downloadFolder">下载目录</el-button>
        </el-tooltip>

        <span v-if="selection.length" class="sel-chip">已选 {{ selection.length }} 项</span>

        <span class="action-sep" />
        <!-- 低频功能收拢的折叠下拉面板 -->
        <el-popover
          v-model:visible="moreOpen"
          placement="bottom-start"
          :width="248"
          trigger="click"
          popper-class="more-popper"
        >
          <template #reference>
            <el-button size="small" :icon="MoreFilled">
              更多操作
              <el-icon class="more-caret"><ArrowDown /></el-icon>
            </el-button>
          </template>
          <div class="more-panel">
            <div class="more-group-title">文件操作</div>
            <button class="more-item" :disabled="!selBucket" @click="runMore(mkdir)">
              <el-icon><FolderAdd /></el-icon>新建虚拟目录
            </button>
            <button class="more-item" :disabled="!selection.length" @click="runMore(batchLinks)">
              <el-icon><Link /></el-icon>批量生成外链
            </button>
            <button class="more-item" :disabled="!selection.length" @click="runMore(() => batchCopyMove(false))">
              <el-icon><CopyDocument /></el-icon>复制到目标目录
            </button>
            <button class="more-item" :disabled="!selection.length" @click="runMore(() => batchCopyMove(true))">
              <el-icon><ArrowRight /></el-icon>移动到目标目录
            </button>
            <button class="more-item" :disabled="!selBucket" @click="runMore(exportList)">
              <el-icon><Document /></el-icon>导出对象清单 CSV
            </button>

            <div class="more-group-title">空间运维</div>
            <button class="more-item" :disabled="!selBucket" @click="runMore(openMultipart)">
              <el-icon><DeleteFilled /></el-icon>分片碎片管理
            </button>
            <button class="more-item" :disabled="!selBucket" @click="runMore(openStat)">
              <el-icon><PieChart /></el-icon>Bucket 容量与统计
            </button>

            <div class="more-group-title">高危操作</div>
            <button class="more-item danger" :disabled="!selection.length" @click="runMore(deleteSelected)">
              <el-icon><Delete /></el-icon>删除勾选对象
            </button>
          </div>
        </el-popover>

        <div class="action-grow" />
        <el-tooltip content="列表视图" placement="bottom">
          <el-button
            size="small"
            class="view-toggle"
            :class="{ 'view-toggle-active': viewMode === 'list' }"
            aria-label="列表视图"
            @click="viewMode = 'list'"
          >
            <el-icon><List /></el-icon>
          </el-button>
        </el-tooltip>
        <el-tooltip content="网格视图" placement="bottom">
          <el-button
            size="small"
            class="view-toggle"
            :class="{ 'view-toggle-active': viewMode === 'grid' }"
            aria-label="网格视图"
            @click="viewMode = 'grid'"
          >
            <el-icon><Grid /></el-icon>
          </el-button>
        </el-tooltip>
      </div>

      <!-- 路径与检索条：冲突策略与深度搜索同属「参数」，与路径并列 -->
      <div class="crumb-bar">
        <el-breadcrumb separator="/" class="crumb">
          <el-breadcrumb-item>
            <a class="u-pointer" @click="enterDir('')">{{ selBucket ?? '未选择 Bucket' }}</a>
          </el-breadcrumb-item>
          <el-breadcrumb-item v-for="(s, i) in prefix.split('/').filter(Boolean)" :key="i">
            <a class="u-pointer" @click="enterDir(prefix.split('/').filter(Boolean).slice(0, i + 1).join('/') + '/')">{{ s }}</a>
          </el-breadcrumb-item>
        </el-breadcrumb>
        <span class="sub-text">{{ rows.length }} 项</span>
        <div class="action-grow" />
        <el-tooltip content="同名冲突策略：覆盖 / 跳过 / 自动重命名" placement="bottom">
          <el-select v-model="policy" size="small" class="policy-select">
            <el-option value="overwrite" label="冲突：覆盖" />
            <el-option value="skip" label="冲突：跳过" />
            <el-option value="rename" label="冲突：重命名" />
          </el-select>
        </el-tooltip>
        <el-input
          v-model="searchKeyword"
          size="small"
          placeholder="深度搜索关键字"
          class="search-input"
          clearable
          @keyup.enter="deepSearch"
        >
          <template #prefix><el-icon><Search /></el-icon></template>
        </el-input>
        <el-select v-model="searchMode" size="small" class="search-mode">
          <el-option value="substring" label="子串匹配" />
          <el-option value="wildcard" label="通配符" />
        </el-select>
        <el-tooltip content="深度搜索：拉取当前前缀全部对象并匹配（上限 500 条）" placement="bottom">
          <el-button size="small" type="primary" plain :loading="searching" @click="deepSearch">搜索</el-button>
        </el-tooltip>
        <el-button v-if="searchResults" size="small" text @click="clearSearch">清除</el-button>
        <span class="action-sep" />
        <el-tooltip content="刷新当前目录" placement="bottom">
          <el-button size="small" :icon="Refresh" aria-label="刷新当前目录" @click="refresh" />
        </el-tooltip>
      </div>

      <div style="flex: 1; min-height: 0; overflow: auto">
        <el-table
          v-if="viewMode === 'list'"
          ref="tableRef"
          v-loading="loading"
          :data="rows"
          size="small"
          height="100%"
          row-key="key"
          @selection-change="onSelectionChange"
          @row-click="selectRow"
        >
        <el-table-column type="selection" width="34" fixed="left" />
        <el-table-column label="名称" min-width="220" fixed="left" show-overflow-tooltip>
          <template #default="{ row }">
            <span class="row-name">
              <el-icon class="row-kind" :class="rowIconClass(row)" :size="15"><component :is="rowIcon(row)" /></el-icon>
              <a v-if="row.isDir" class="u-pointer" @click.stop="enterDir(row.key.slice(4))">{{ row.name }}</a>
              <span v-else>{{ row.name }}</span>
            </span>
          </template>
        </el-table-column>
        <el-table-column label="大小" width="88">
          <template #default="{ row }">{{ row.isDir ? '-' : fmtSize(row.size) }}</template>
        </el-table-column>
        <el-table-column label="修改时间" width="140">
          <template #default="{ row }">{{ row.mtime ? fmtTime(row.mtime) : '-' }}</template>
        </el-table-column>
        <el-table-column label="存储类型" width="88">
          <template #default="{ row }">{{ row.storageClass ?? '-' }}</template>
        </el-table-column>
        <el-table-column label="操作" width="140" align="center" fixed="right">
            <template #default="{ row }">
              <div v-if="!row.isDir" class="op-cell">
                <el-tooltip content="预览（图片 / 文本）" placement="top">
                  <el-button size="small" text :icon="View" aria-label="预览对象" @click.stop="openPreview(row.key)" />
                </el-tooltip>
                <el-tooltip content="生成临时外链（1 小时）" placement="top">
                  <el-button size="small" text :icon="Link" aria-label="生成临时外链" @click.stop="genLink(row.key, 3600)" />
                </el-tooltip>
                <el-tooltip content="复制 / 移动（同桶）" placement="top">
                  <el-button size="small" text :icon="CopyDocument" aria-label="复制或移动对象" @click.stop="copyMove(row, 'copy')" />
                </el-tooltip>
                <el-tooltip v-if="row.storageClass === 'Archive' || row.storageClass === 'DeepArchive'" content="归档恢复（异步取回）" placement="top">
                  <el-button size="small" text :icon="Lightning" aria-label="归档恢复" @click.stop="restoreArchive(row.key)" />
                </el-tooltip>
              </div>
            </template>
          </el-table-column>
          <template #empty>
            <div class="empty-state">
              <div class="empty-ico"><el-icon :size="34"><FolderOpened /></el-icon></div>
              <div>{{ selBucket ? '当前目录为空' : '请先在左侧选择一个 Bucket 空间' }}</div>
              <div class="sub-text">
                {{ selBucket ? '可把文件直接拖进窗口，或用上方「上传 / 上传文件夹」' : '账号树会列出该账号下的所有空间' }}
              </div>
              <el-button
                v-if="selBucket"
                type="primary"
                size="small"
                :icon="Upload"
                style="margin-top: 10px"
                @click="uploadFiles"
              >
                选择文件上传
              </el-button>
            </div>
          </template>
        </el-table>
        <div v-else class="tile-grid">
          <div
            v-for="r in rows"
            :key="r.key"
            class="tile"
            @click="r.isDir ? enterDir(r.key.slice(4)) : openPreview(r.key)"
          >
            <div class="tile-ico"><el-icon :size="28" :class="rowIconClass(r)"><component :is="rowIcon(r)" /></el-icon></div>
            <div class="tile-name" :title="r.name">{{ r.name }}</div>
            <div class="tile-meta">{{ r.isDir ? '目录' : fmtSize(r.size) }}</div>
          </div>
          <div v-if="!rows.length" class="empty-state u-span-all">
            <div class="empty-ico"><el-icon :size="34"><FolderOpened /></el-icon></div>
            <div>当前目录为空</div>
            <div class="sub-text">可拖拽文件到此处上传，或用上方「上传 / 上传文件夹」</div>
          </div>
        </div>
      </div>
      <div v-if="nextToken && !searchResults" style="padding: 6px; text-align: center; border-top: 1px solid var(--c-border)">
        <el-button size="small" text @click="listObjects(prefix, nextToken)">加载更多（分页 500 条）</el-button>
      </div>
    </div>

    <!-- 右：属性 / 任务详情（操作事件复用本页既有逻辑，不在面板里重复实现） -->
    <RightPanel
      @download="(k: string) => { selection = [{ key: k, name: '', isDir: false }]; void downloadSelected() }"
      @delete="deleteByKey"
      @zoom="openPreview"
    />

    <!-- 树节点右键上下文菜单：按真实操作链路直接给出该账号 / 空间的下一步动作 -->
    <Transition name="panel-drop">
      <div
        v-if="ctx"
        ref="ctxEl"
        class="ctx-menu"
        :style="{ left: ctx.x + 'px', top: ctx.y + 'px' }"
        @click.stop
      >
        <div class="ctx-title">{{ ctx.label }}</div>
        <template v-if="ctx.key.startsWith('bucket:')">
          <button class="more-item" @click="ctxOpenBucket"><el-icon><View /></el-icon>浏览此空间</button>
          <button class="more-item" @click="ctxUploadFiles"><el-icon><Upload /></el-icon>上传文件到此</button>
          <button class="more-item" @click="ctxUploadFolder"><el-icon><FolderAdd /></el-icon>上传文件夹到此</button>
          <button class="more-item" @click="ctxDownloadFolder"><el-icon><Download /></el-icon>下载整个目录</button>
          <button class="more-item" @click="ctxMkdir"><el-icon><FolderAdd /></el-icon>新建虚拟目录</button>
          <div class="more-group-title">空间运维</div>
          <button class="more-item" @click="ctxMultipart"><el-icon><DeleteFilled /></el-icon>分片碎片管理</button>
          <button class="more-item" @click="ctxStat"><el-icon><PieChart /></el-icon>Bucket 容量与统计</button>
        </template>
        <template v-else>
          <button class="more-item" @click="ctxOpenBucket"><el-icon><Refresh /></el-icon>刷新空间列表</button>
          <button class="more-item" @click="ctxEditAccount"><el-icon><Edit /></el-icon>编辑账号与凭据</button>
          <button class="more-item danger" @click="ctxDeleteAccount"><el-icon><Delete /></el-icon>删除账号</button>
        </template>
      </div>
    </Transition>

    <!-- 弹窗 -->
    <AccountModal v-model="accountOpen" :account="accountEditing" @saved="() => { void loadAccounts(); resetBuckets() }" />
    <PreviewModal v-model="preview" :loading="previewLoading" :prefix="prefix" @download="(k) => { selection = [{ key: k, name: '', isDir: false }]; downloadSelected() }" />
    <LinkModals :payload="linkPayload" @close="linkPayload = null" @ttl="onTtl" />

    <el-dialog :model-value="mpList !== null" title="分片碎片管理（进行中/遗留任务）" width="680px" @update:model-value="mpList = null">
      <el-table v-if="mpList?.length" :data="mpList" size="small" max-height="360">
        <el-table-column prop="key" label="对象 key" min-width="200" show-overflow-tooltip />
        <el-table-column prop="uploadId" label="UploadId" width="200" show-overflow-tooltip />
        <el-table-column label="操作" width="80" align="center">
          <template #default="{ row }">
            <el-popconfirm title="清理该分片任务？" @confirm="abortPart(row)">
              <template #reference><el-button size="small" type="danger" plain>清理</el-button></template>
            </el-popconfirm>
          </template>
        </el-table-column>
      </el-table>
      <div v-else class="sub-text">无遗留分片碎片。阿里云 OSS / 腾讯云 COS / 又拍云支持列举与清理；七牛未开放未完成分片任务的列举接口。</div>
    </el-dialog>

    <el-dialog :model-value="stat !== null" title="Bucket 统计" width="480px" @update:model-value="stat = null">
      <div style="white-space: pre-wrap; font-size: 12px" :style="stat?.ok === false ? 'color: var(--c-warning)' : ''">{{ stat?.text }}</div>
    </el-dialog>
  </div>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }

/* 已选数量提示：勾选后出现，给出即时反馈 */
.sel-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  margin-left: 4px;
  border-radius: 999px;
  font-size: 11px;
  color: var(--c-primary);
  background: color-mix(in srgb, var(--c-primary) 12%, transparent);
  white-space: nowrap;
}

/* 控件宽度：scoped 选择器特异性高于 Element Plus 的单类规则 */
.policy-select { width: 118px; }
.search-input { width: 158px; }
.search-mode { width: 88px; }
.crumb { font-size: 12px; }
.more-caret { margin-left: 2px; font-size: 12px; }

/* 视图切换：图标态更紧凑，激活态用主色浅底表达 */
.view-toggle { padding: 0 8px; }
.view-toggle-active {
  color: var(--c-primary);
  background: var(--el-color-primary-light-9);
  border-color: transparent;
}

/* 操作列：图标按钮统一单行水平居中
   Element Plus 的 .el-button + .el-button 默认带 12px 左外边距，
   4 个按钮累计宽度会超出列宽导致换行 —— 这里用 flex + gap 接管间距。 */
.op-cell {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 2px;
  flex-wrap: nowrap;
}
.op-cell :deep(.el-button) {
  margin-left: 0;
  padding: 5px 7px;
}

/* 树节点右键菜单 */
.ctx-menu {
  position: fixed;
  z-index: 3000;
  min-width: 200px;
  padding: 4px;
  border-radius: 10px;
  background: var(--c-panel);
  border: 1px solid var(--c-border);
  box-shadow: var(--shadow-md);
}
.ctx-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--c-text-sub);
  padding: 6px 10px 4px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 文件行：类型图标 + 名称（现代客户端的通用做法，配色沿用云枢令牌） */
.row-name { display: inline-flex; align-items: center; gap: 7px; max-width: 100%; }
.row-name > a, .row-name > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row-kind { flex: 0 0 auto; }
.row-kind.rk-dir { color: var(--c-primary); }
.row-kind.rk-img { color: var(--c-success); }
.row-kind.rk-archive { color: var(--c-warning); }
.row-kind.rk-file { color: var(--c-text-sub); }
</style>
