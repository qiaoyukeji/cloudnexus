// 同步任务视图：CRUD / 预览变更计划 / 运行 / 全量校对 / 日志（高危确认醒目）
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { CaretRight, Document, Edit, Delete, Plus, RefreshRight, Sort } from '@element-plus/icons-vue'
import { call, fmtSize, fmtTime, subscribe } from '../api'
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
  buckets[id] = await call<BucketInfo[]>('buckets:list', { id })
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
    remotePrefix: form.remotePrefix, mode: form.mode,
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
  <div style="padding: 10px; overflow: auto; height: 100%; box-sizing: border-box">
    <div style="display: flex; gap: 6px; align-items: center; margin-bottom: 8px">
      <el-button size="small" type="primary" :icon="Plus" @click="openDialog()">新建同步任务</el-button>
      <span class="sub-text">首次运行建立快照基准（不删除任何文件）；支持手动 / 定时 / 文件监听三种触发方式。</span>
    </div>

    <el-table :data="tasks" size="small" border>
      <el-table-column label="任务" min-width="220">
        <template #default="{ row }">
          <el-tag size="small" :type="modeLabel[row.mode as SyncMode].color as never">{{ modeLabel[row.mode as SyncMode].text }}</el-tag>
          <span style="margin-left: 6px">{{ row.name }}</span>
          <el-tag v-if="!row.enabled" size="small" type="info">停用</el-tag>
          <el-tag v-if="row.locked" size="small" type="danger">已锁定</el-tag>
          <el-tag v-if="row.mirrorDelete" size="small" type="danger" effect="plain">镜像删除</el-tag>
          <el-tag v-if="row.scheduleMinutes > 0" size="small" type="primary" effect="plain">定时{{ row.scheduleMinutes }}分</el-tag>
          <el-tag v-if="row.autoWatch" size="small" type="primary" effect="plain">监听</el-tag>
        </template>
      </el-table-column>
      <el-table-column label="本地 → 云端" min-width="260">
        <template #default="{ row }">
          <span class="sub-text">{{ row.localDir }} → {{ accounts.find((a) => a.id === row.accountId)?.name ?? row.accountId }}/{{ row.bucket }}/{{ row.remotePrefix }}</span>
        </template>
      </el-table-column>
      <el-table-column label="上次运行" width="190">
        <template #default="{ row }">
          <div v-if="row.lastRunAt">
            <div>{{ fmtTime(row.lastRunAt) }}</div>
            <div class="sub-text">
              上{{ row.lastSummary?.uploaded ?? 0 }} 下{{ row.lastSummary?.downloaded ?? 0 }} 冲{{ row.lastSummary?.conflicts ?? 0 }} 败{{ row.lastSummary?.failed ?? 0 }}
            </div>
          </div>
          <span v-else class="sub-text">未运行</span>
        </template>
      </el-table-column>
      <el-table-column label="操作" width="330">
        <template #default="{ row }">
          <el-button size="small" text type="primary" :icon="Sort" :disabled="runningId === row.id" @click="runTask(row, true)">预览</el-button>
          <el-button size="small" text type="primary" :icon="CaretRight" :disabled="runningId === row.id || row.locked" @click="runTask(row, false)">运行</el-button>
          <el-tooltip content="重建快照基准并解锁（快照异常时使用）" placement="top">
            <el-button size="small" text :icon="RefreshRight" @click="reconcile(row)">校对</el-button>
          </el-tooltip>
          <el-button size="small" text :icon="Edit" @click="openDialog(row)" />
          <el-button size="small" text :icon="Document" @click="showLogs(row)">日志</el-button>
          <el-button size="small" text type="danger" :icon="Delete" @click="remove(row)" />
        </template>
      </el-table-column>
    </el-table>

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
          <el-select v-model="form.accountId" style="width: 100%" @change="loadBuckets($event).catch((e) => ElMessage.error((e as Error).message))">
            <el-option v-for="a in accounts" :key="a.id" :value="a.id" :label="`${VENDOR_LABELS[a.vendor]} · ${a.name}`" />
          </el-select>
        </el-form-item>
        <el-form-item label="Bucket" prop="bucket">
          <el-select v-model="form.bucket" style="width: 100%" filterable>
            <el-option v-for="b in bucketOptions" :key="b" :value="b" :label="b" />
          </el-select>
        </el-form-item>
        <el-form-item label="云端前缀目录"><el-input v-model="form.remotePrefix" placeholder="docs/2024/，留空为桶根" /></el-form-item>
        <el-form-item label="同步模式">
          <el-select v-model="form.mode" style="width: 100%">
            <el-option value="upload" label="上传同步（本地 → 云端，备份场景）" />
            <el-option value="download" label="下载同步（云端 → 本地）" />
            <el-option value="bidirectional" label="双向同步（冲突检测与裁决）" />
          </el-select>
        </el-form-item>
        <el-form-item label="定时间隔（分）">
          <el-input-number v-model="form.scheduleMinutes" :min="0" :max="43200" :step="5" style="width: 160px" />
          <span class="sub-text" style="margin-left: 8px">0 = 仅手动；错过周期启动后补跑一次</span>
        </el-form-item>
        <el-form-item label="文件监听自动同步">
          <el-switch v-model="form.autoWatch" />
          <span class="sub-text" style="margin-left: 8px">本地变更防抖后自动触发</span>
        </el-form-item>
        <el-form-item label="冲突裁决（双向）">
          <el-select v-model="form.conflictResolve" style="width: 100%" clearable placeholder="继承全局默认">
            <el-option v-for="o in resolveOptions" :key="o.value" :value="o.value" :label="o.label" />
          </el-select>
        </el-form-item>
        <el-form-item label="排除规则">
          <el-input v-model="form.excludePatterns" type="textarea" :rows="2" placeholder=".git/&#10;*.log" />
        </el-form-item>
        <el-form-item label="包含规则"><el-input v-model="form.includePatterns" type="textarea" :rows="1" placeholder="留空 = 全部" /></el-form-item>
        <el-form-item label="镜像删除（高危）">
          <el-switch v-model="form.mirrorDelete" />
          <span class="sub-text" style="margin-left: 8px">单向模式删除对侧多余文件；运行前强确认</span>
        </el-form-item>
        <el-form-item label="删除传播（双向）">
          <el-switch v-model="form.propagateDelete" />
          <span class="sub-text" style="margin-left: 8px">关闭时：云端删除的文件恢复回本地</span>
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
</style>
