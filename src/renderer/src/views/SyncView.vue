// 同步任务视图：CRUD / 预览变更计划 / 运行 / 全量校对 / 日志（高危确认醒目）
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CaretRight, Document, Edit, Delete, Plus, Refresh, RefreshRight, Sort, Select, Timer, Lock } from '@element-plus/icons-vue'
import { call, fmtSize, fmtTime, subscribe } from '../api'
import { normalizeRemotePrefix } from '@shared/remotePath'
import { VENDOR_LABELS, type AccountView, type BucketInfo, type SyncDiffEntry, type SyncMode, type SyncRunLogEntry, type SyncTaskView } from '@shared/types'

const tasks = ref<SyncTaskView[]>([])
const accounts = ref<AccountView[]>([])
const buckets = reactive<Record<string, BucketInfo[]>>({})
const dialogOpen = ref(false)
const editingId = ref<string | null>(null)
const diff = ref<{ preview: boolean; plan: SyncDiffEntry[] } | null>(null)
const logsTask = ref<SyncTaskView | null>(null)
const logs = ref<SyncRunLogEntry[]>([])
const runningId = ref<string | null>(null)
const formRef = ref()

const form = reactive({
  name: '', localDir: '', accountId: '', bucket: '', remotePrefix: '',
  mode: 'upload' as SyncMode, excludePatterns: '', includePatterns: '',
  mirrorDelete: false, propagateDelete: true,
  scheduleMinutes: 0, autoWatch: false, conflictResolve: ''
})

const rules = {
  name: [{ required: true, message: '必填', trigger: 'blur' }],
  localDir: [{ required: true, message: '必填', trigger: 'blur' }],
  accountId: [{ required: true, message: '必选', trigger: 'change' }],
  bucket: [{ required: true, message: '必选', trigger: 'change' }]
}

const modeLabel: Record<SyncMode, { text: string; color: string }> = {
  upload: { text: '上传同步', color: 'primary' },
  download: { text: '下载同步', color: 'success' },
  bidirectional: { text: '双向同步', color: 'warning' }
}

const resolveOptions = [
  { value: 'newer', label: '保留较新版本（败方存副本）' },
  { value: 'older', label: '保留较旧版本（败方存副本）' },
  { value: 'larger', label: '保留较大文件（败方存副本）' },
  { value: 'smaller', label: '保留较小文件（败方存副本）' },
  { value: 'keep-both', label: '保留双方（云端版本存为本地副本）' },
  { value: 'mark', label: '仅标记，留待人工处理' }
]

async function load(): Promise<void> {
  tasks.value = await call<SyncTaskView[]>('sync:list')
}

async function loadBuckets(id: string): Promise<void> {
  // 参数名必须是 accountId：主进程 buckets:list 读的是 p.accountId，
  // 原实现传 { id } → 主进程拿到 undefined → 同步页的 Bucket 下拉永远为空
  buckets[id] = await call<BucketInfo[]>('buckets:list', { accountId: id })
}

const bucketOptions = computed(() => (form.accountId ? (buckets[form.accountId] ?? []).map((b) => b.name) : []))

async function openDialog(t?: SyncTaskView): Promise<void> {
  editingId.value = t?.id ?? null
  Object.assign(form, {
    name: t?.name ?? '', localDir: t?.localDir ?? '', accountId: t?.accountId ?? '',
    bucket: t?.bucket ?? '', remotePrefix: t?.remotePrefix ?? '', mode: t?.mode ?? 'upload',
    excludePatterns: t?.excludePatterns.join('\n') ?? '', includePatterns: t?.includePatterns.join('\n') ?? '',
    mirrorDelete: t?.mirrorDelete ?? false, propagateDelete: t?.propagateDelete ?? true,
    scheduleMinutes: t?.scheduleMinutes ?? 0, autoWatch: t?.autoWatch ?? false, conflictResolve: t?.conflictResolve ?? ''
  })
  dialogOpen.value = true
}

function buildTask(): Record<string, unknown> {
  return {
    name: form.name, localDir: form.localDir, accountId: form.accountId, bucket: form.bucket,
    remotePrefix: normalizeRemotePrefix(form.remotePrefix), mode: form.mode,
    excludePatterns: form.excludePatterns.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
    includePatterns: form.includePatterns.split(/\r?\n/).map((s) => s.trim()).filter(Boolean),
    mirrorDelete: form.mirrorDelete, propagateDelete: form.propagateDelete,
    scheduleMinutes: form.scheduleMinutes, autoWatch: form.autoWatch,
    conflictResolve: form.conflictResolve || undefined
  }
}

async function save(): Promise<void> {
  await formRef.value?.validate()
  if (editingId.value) await call('sync:update', { id: editingId.value, patch: buildTask() })
  else await call('sync:create', buildTask())
  ElMessage.success('已保存')
  dialogOpen.value = false
  await load()
}

async function pickDir(): Promise<void> {
  const dir = await call<string | null>('dialog:pickFolder')
  if (dir) form.localDir = dir
}

async function runTask(t: SyncTaskView, preview: boolean): Promise<void> {
  if (runningId.value === t.id) return
  if (!preview) {
    if (t.locked) {
      ElMessage.error('任务已锁定，请先执行全量校对')
      return
    }
    const risky =
      (t.mode === 'upload' || t.mode === 'download') && t.mirrorDelete
        ? '已开启「镜像删除」：对侧多余文件将被删除！'
        : t.mode === 'bidirectional' && t.propagateDelete
          ? '双向同步将传播删除操作（本地 ↔ 云端）。'
          : ''
    if (risky) {
      await ElMessageBox.confirm(risky + '\n确认立即执行同步？', '高危操作确认', {
        type: 'error', confirmButtonText: '确认执行', cancelButtonText: '取消', confirmButtonClass: 'el-button--danger'
      })
    }
  }
  runningId.value = t.id
  try {
    const res = await call<{ plan: SyncDiffEntry[] }>('sync:run', { id: t.id, preview })
    diff.value = { preview, plan: res.plan }
    if (!preview) {
      ElMessage.success('同步完成')
      await load()
    }
  } catch (e) {
    ElMessage.error((e as Error).message)
  } finally {
    runningId.value = null
  }
}

async function reconcile(t: SyncTaskView): Promise<void> {
  try {
    await call('sync:reconcile', { id: t.id })
    ElMessage.success('全量校对完成：快照基准已重建，任务已解锁')
    await load()
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}

async function remove(t: SyncTaskView): Promise<void> {
  await ElMessageBox.confirm('删除任务将清除其快照与日志，确认？', '删除任务', { type: 'warning', confirmButtonText: '删除' })
  await call('sync:delete', { id: t.id })
  await load()
}

async function showLogs(t: SyncTaskView): Promise<void> {
  logsTask.value = t
  logs.value = await call<SyncRunLogEntry[]>('sync:logs', { id: t.id })
}

const actionLabel: Record<string, { l: string; c: string }> = {
  upload: { l: '上传', c: 'primary' },
  download: { l: '下载', c: 'success' },
  deleteRemote: { l: '删云端', c: 'danger' },
  deleteLocal: { l: '删本地', c: 'warning' },
  conflict: { l: '冲突', c: 'danger' }
}

/** 账号展示名 */
function accountName(id: string): string {
  const a = accounts.value.find((x) => x.id === id)
  return a ? `${VENDOR_LABELS[a.vendor]} · ${a.name}` : id
}

/** 顶部统计 */
const taskStats = computed(() => ({
  total: tasks.value.length,
  enabled: tasks.value.filter((t) => t.enabled).length,
  scheduled: tasks.value.filter((t) => t.scheduleMinutes > 0).length,
  locked: tasks.value.filter((t) => t.locked).length
}))

onMounted(async () => {
  void load()
  accounts.value = await call<AccountView[]>('accounts:list')
  subscribe('sync:done', () => void load())
  subscribe('sync:error', (p) => {
    const ev = p as { error?: string }
    if (ev?.error) ElMessage.error(`同步失败：${ev.error}`)
    void load()
  })
})
</script>

<template>
  <div class="page">
    <div class="page-inner">
      <!-- 页头：说明 + 主操作 -->
      <div class="page-head">
        <div>
          <div class="page-title"><el-icon><Refresh /></el-icon>同步任务</div>
          <div class="page-desc">
            让本地目录与云端空间自动保持一致。首次运行只建立快照基准，不会删除任何文件；
            支持手动、定时周期（错过周期启动后补跑）与文件监听（防抖 + 事件风暴降级）三种触发方式。
          </div>
        </div>
        <el-button type="primary" :icon="Plus" @click="openDialog()">新建同步任务</el-button>
      </div>

      <!-- 紧凑指标条 -->
      <div class="metric-strip" style="margin-bottom: var(--sp-4)">
        <div class="metric">
          <div class="metric-ico"><el-icon :size="14"><Refresh /></el-icon></div>
          <div class="metric-body">
            <div class="metric-val">{{ taskStats.total }}</div>
            <div class="metric-lbl">同步任务总数</div>
          </div>
        </div>
        <div class="metric">
          <div class="metric-ico ok"><el-icon :size="14"><Select /></el-icon></div>
          <div class="metric-body">
            <div class="metric-val">{{ taskStats.enabled }}</div>
            <div class="metric-lbl">已启用</div>
          </div>
        </div>
        <div class="metric">
          <div class="metric-ico"><el-icon :size="14"><Timer /></el-icon></div>
          <div class="metric-body">
            <div class="metric-val">{{ taskStats.scheduled }}</div>
            <div class="metric-lbl">定时任务</div>
          </div>
        </div>
        <div class="metric">
          <div class="metric-ico" :class="taskStats.locked ? 'danger' : ''"><el-icon :size="14"><Lock /></el-icon></div>
          <div class="metric-body">
            <div class="metric-val">{{ taskStats.locked }}</div>
            <div class="metric-lbl">已锁定（需校对）</div>
          </div>
        </div>
      </div>

      <!-- 任务卡片 -->
    <div class="task-cards">
      <div v-for="row in tasks" :key="row.id" class="task-card" :class="{ locked: row.locked }">
        <div class="task-card-hd">
          <el-tag size="small" :type="modeLabel[row.mode as SyncMode].color as never">{{ modeLabel[row.mode as SyncMode].text }}</el-tag>
          <span class="task-card-name" :title="row.name">{{ row.name }}</span>
          <el-tag v-if="!row.enabled" size="small" type="info">停用</el-tag>
          <el-tag v-if="row.locked" size="small" type="danger">已锁定</el-tag>
          <el-tag v-if="row.mirrorDelete" size="small" type="danger" effect="plain">镜像删除</el-tag>
          <el-tag v-if="row.scheduleMinutes > 0" size="small" type="primary" effect="plain">定时{{ row.scheduleMinutes }}分</el-tag>
          <el-tag v-if="row.autoWatch" size="small" type="primary" effect="plain">监听</el-tag>
        </div>

        <div class="task-card-path" :title="`${row.localDir} → ${accountName(row.accountId)}/${row.bucket}/${row.remotePrefix}`">
          {{ row.localDir }} → {{ accountName(row.accountId) }}/{{ row.bucket }}/{{ row.remotePrefix || '(桶根)' }}
        </div>

        <div class="task-card-stats">
          <span>上次运行：{{ row.lastRunAt ? fmtTime(row.lastRunAt) : '未运行' }}</span>
          <span v-if="row.lastSummary">
            上 <b>{{ row.lastSummary.uploaded }}</b>
            下 <b>{{ row.lastSummary.downloaded }}</b>
            冲 <b>{{ row.lastSummary.conflicts }}</b>
            败 <b :style="row.lastSummary.failed ? 'color: var(--c-danger)' : ''">{{ row.lastSummary.failed }}</b>
          </span>
        </div>

        <div class="task-card-ops">
          <el-button size="small" text type="primary" :icon="Sort" :disabled="runningId === row.id" @click="runTask(row, true)">预览</el-button>
          <el-button size="small" text type="primary" :icon="CaretRight" :disabled="runningId === row.id || row.locked" @click="runTask(row, false)">运行</el-button>
          <el-tooltip content="重建快照基准并解锁（快照异常时使用）" placement="top">
            <el-button size="small" text :icon="RefreshRight" @click="reconcile(row)">校对</el-button>
          </el-tooltip>
          <el-button size="small" text :icon="Edit" @click="openDialog(row)">编辑</el-button>
          <el-button size="small" text :icon="Document" @click="showLogs(row)">日志</el-button>
          <el-button size="small" text type="danger" :icon="Delete" aria-label="删除同步任务" @click="remove(row)" />
        </div>
      </div>

      <div v-if="!tasks.length" class="sync-empty u-span-all">
        <div class="empty-ico">🔄</div>
        <div class="sync-empty-body">
          <div class="sync-empty-title">还没有同步任务</div>
          <div class="sub-text">新建任务后，本地目录与云端空间将自动保持一致</div>
        </div>
        <el-button type="primary" size="small" :icon="Plus" @click="openDialog()">
          新建同步任务
        </el-button>
      </div>
      </div>

      <!-- 空任务时的机制说明：填补下方留白，同时说明同步引擎的关键行为 -->
      <div v-if="!tasks.length" class="guide-grid">
        <div class="card guide-card">
          <div class="card-hd"><span class="card-title">三种触发方式</span></div>
          <div class="card-body">
            <ul class="guide-list">
              <li><b>手动</b>：随时点「运行」立即同步，或先「预览」查看变更计划再执行。</li>
              <li><b>定时</b>：按分钟数周期自动执行；错过周期会在下次启动后补跑一次。</li>
              <li><b>监听</b>：本地目录变更经防抖与事件风暴降级后自动触发。</li>
            </ul>
          </div>
        </div>
        <div class="card guide-card">
          <div class="card-hd"><span class="card-title">冲突如何裁决</span></div>
          <div class="card-body">
            <ul class="guide-list">
              <li>首次运行只建立<b>快照基准</b>，不会删除任何文件。</li>
              <li>之后每次运行做<b>三方对比</b>（本地 / 云端 / 上次快照）判定新增、修改、删除。</li>
              <li>冲突按全局或任务级策略裁决，默认保留较新版本、败方存为副本。</li>
            </ul>
          </div>
        </div>
        <div class="card guide-card">
          <div class="card-hd"><span class="card-title">删除有多安全</span></div>
          <div class="card-body">
            <ul class="guide-list">
              <li>删除走<b>软删除回收站</b>，可在「偏好设置」里调整保留天数后恢复。</li>
              <li><b>镜像删除</b>与<b>双向删除传播</b>属高危开关，运行前会二次强确认。</li>
              <li>快照异常时任务会被<b>锁定</b>，执行「校对」即可重建基准并解锁。</li>
            </ul>
          </div>
        </div>
      </div>
    </div>

    <el-dialog v-model="dialogOpen" :title="editingId ? '编辑同步任务' : '新建同步任务'" width="600px">
      <el-form ref="formRef" :model="form" :rules="rules" label-width="150px" size="small">
        <el-form-item label="任务名称" prop="name"><el-input v-model="form.name" placeholder="如：文档目录每日备份" /></el-form-item>
        <el-form-item label="本地目录" prop="localDir">
          <div style="display: flex; gap: 4px; width: 100%">
            <el-input v-model="form.localDir" placeholder="如 D:\docs" />
            <el-button @click="pickDir">选择</el-button>
          </div>
        </el-form-item>
        <el-form-item label="存储账号" prop="accountId">
          <el-select v-model="form.accountId" class="u-w-full" @change="loadBuckets($event).catch((e) => ElMessage.error((e as Error).message))">
            <el-option v-for="a in accounts" :key="a.id" :value="a.id" :label="`${VENDOR_LABELS[a.vendor]} · ${a.name}`" />
          </el-select>
        </el-form-item>
        <el-form-item label="Bucket" prop="bucket">
          <el-select v-model="form.bucket" class="u-w-full" filterable>
            <el-option v-for="b in bucketOptions" :key="b" :value="b" :label="b" />
          </el-select>
        </el-form-item>
        <el-form-item label="云端前缀目录">
          <el-input v-model="form.remotePrefix" placeholder="docs/2024/，留空为桶根" />
          <div class="sub-text">留空表示同步整个空间。末尾斜杠可省略，保存时会自动补全。</div>
        </el-form-item>
        <el-form-item label="同步模式">
          <el-select v-model="form.mode" class="u-w-full">
            <el-option value="upload" label="上传同步（本地 → 云端，备份场景）" />
            <el-option value="download" label="下载同步（云端 → 本地）" />
            <el-option value="bidirectional" label="双向同步（冲突检测与裁决）" />
          </el-select>
        </el-form-item>
        <el-form-item label="定时间隔（分）">
          <el-input-number v-model="form.scheduleMinutes" :min="0" :max="43200" :step="5" style="width: 160px" />
          <span class="sub-text u-ml-8">0 = 仅手动；错过周期启动后补跑一次</span>
        </el-form-item>
        <el-form-item label="文件监听自动同步">
          <el-switch v-model="form.autoWatch" />
          <span class="sub-text u-ml-8">本地变更防抖后自动触发</span>
        </el-form-item>
        <el-form-item label="冲突裁决（双向）">
          <el-select v-model="form.conflictResolve" class="u-w-full" clearable placeholder="继承全局默认">
            <el-option v-for="o in resolveOptions" :key="o.value" :value="o.value" :label="o.label" />
          </el-select>
        </el-form-item>
        <el-form-item label="排除规则">
          <el-input v-model="form.excludePatterns" type="textarea" :rows="2" placeholder=".git/&#10;*.log" />
        </el-form-item>
        <el-form-item label="包含规则"><el-input v-model="form.includePatterns" type="textarea" :rows="1" placeholder="留空 = 全部" /></el-form-item>
        <el-form-item label="镜像删除（高危）">
          <el-switch v-model="form.mirrorDelete" />
          <span class="sub-text u-ml-8">单向模式删除对侧多余文件；运行前强确认</span>
        </el-form-item>
        <el-form-item label="删除传播（双向）">
          <el-switch v-model="form.propagateDelete" />
          <span class="sub-text u-ml-8">关闭时：云端删除的文件恢复回本地</span>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogOpen = false">取消</el-button>
        <el-button type="primary" @click="save">保存</el-button>
      </template>
    </el-dialog>

    <el-dialog
      :model-value="diff !== null"
      :title="diff?.preview ? `变更计划（预览，共 ${diff?.plan.length ?? 0} 项，未执行）` : '同步结果'"
      width="720px"
      @update:model-value="diff = null"
    >
      <el-table :data="diff?.plan ?? []" size="small" max-height="400">
        <el-table-column label="动作" width="90">
          <template #default="{ row }">
            <el-tag size="small" :type="actionLabel[row.action]?.c as never">{{ actionLabel[row.action]?.l ?? row.action }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="path" label="路径" min-width="220" show-overflow-tooltip />
        <el-table-column label="本地" width="90">
          <template #default="{ row }">{{ row.localSize !== undefined ? fmtSize(row.localSize) : '-' }}</template>
        </el-table-column>
        <el-table-column label="云端" width="90">
          <template #default="{ row }">{{ row.remoteSize !== undefined ? fmtSize(row.remoteSize) : '-' }}</template>
        </el-table-column>
        <el-table-column prop="detail" label="说明" min-width="140" show-overflow-tooltip />
      </el-table>
      <template #footer><el-button type="primary" @click="diff = null">关闭</el-button></template>
    </el-dialog>

    <el-drawer
      :model-value="logsTask !== null"
      :title="`同步日志 · ${logsTask?.name ?? ''}`"
      size="640px"
      @update:model-value="logsTask = null"
    >
      <el-table :data="logs" size="small" max-height="640">
        <el-table-column label="时间" width="150">
          <template #default="{ row }">{{ fmtTime(row.at) }}</template>
        </el-table-column>
        <el-table-column prop="path" label="路径" min-width="180" show-overflow-tooltip />
        <el-table-column prop="action" label="动作" width="84" />
        <el-table-column label="状态" width="70">
          <template #default="{ row }">
            <el-tag size="small" :type="row.status === 'ok' ? 'success' : row.status === 'failed' ? 'danger' : 'info'">{{ row.status }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="error" label="错误" min-width="140" show-overflow-tooltip />
      </el-table>
    </el-drawer>
  </div>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }

/* 空状态改为紧凑横排，把纵向空间让给下方的机制说明 */
.sync-empty {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  box-sizing: border-box;
  padding: var(--sp-4) var(--sp-5);
  border: 1px dashed var(--c-border-strong);
  border-radius: 12px;
  background: var(--c-panel-sub);
}
.sync-empty .empty-ico { font-size: 26px; opacity: 0.55; flex-shrink: 0; }
.sync-empty-body { flex: 1; min-width: 0; }
.sync-empty-title { font-size: 13px; font-weight: 600; margin-bottom: 2px; }
</style>
