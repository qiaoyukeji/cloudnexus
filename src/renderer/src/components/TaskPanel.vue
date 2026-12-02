// 常驻底部任务面板：上传/下载统一队列，进度条简洁，失败项醒目（需求：任务面板常驻底部）
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RefreshLeft, VideoPause, VideoPlay, CircleClose, Delete } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { call, fmtSize, fmtSpeed, subscribe } from '../api'
import { store } from '../store'
import type { TaskKind, TransferTask } from '@shared/types'

const tasks = ref<TransferTask[]>([])
const speeds = ref<Record<string, number>>({})
const kind = ref<'all' | TaskKind>('all')
const collapsed = computed({
  get: () => store.taskPanelCollapsed,
  set: (v: boolean) => (store.taskPanelCollapsed = v)
})

async function load(): Promise<void> {
  tasks.value = await call<TransferTask[]>('tasks:list', {})
}

const FINISHED = ['success', 'failed', 'canceled', 'skipped']
const rows = computed(() => (kind.value === 'all' ? tasks.value : tasks.value.filter((t) => t.kind === kind.value)))
const failCount = computed(() => tasks.value.filter((t) => t.status === 'failed').length)
const runningCount = computed(() => tasks.value.filter((t) => t.status === 'running').length)
const finishedCount = computed(() => tasks.value.filter((t) => FINISHED.includes(t.status)).length)

function rowClass(r: { row: TransferTask }): string {
  return r.row.status === 'failed' ? 'task-row-failed' : ''
}

function selectTask(t: TransferTask): void {
  store.selectedTask = t
}

async function control(id: string, action: 'pause' | 'resume' | 'cancel' | 'retry'): Promise<void> {
  await call('task:control', { id, action })
  await load()
}

/** 删除单条已结束的传输记录（只删本地记录，不动云端文件） */
async function removeTask(id: string): Promise<void> {
  try {
    await call('task:delete', { id })
    delete speeds.value[id]
    await load()
  } catch (e) {
    ElMessage.error(e instanceof Error ? e.message : String(e))
  }
}

/** 一键清除所有已结束的传输记录（只删本地记录，不动云端文件） */
async function clearFinished(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      `将清除 ${finishedCount.value} 条已结束的传输记录（成功 / 失败 / 已取消 / 跳过）。\n仅删除界面记录，不会删除云端或本地文件。`,
      '清空已结束任务',
      { type: 'warning', confirmButtonText: '清除', cancelButtonText: '取消' }
    )
  } catch {
    return // 用户取消
  }
  const n = await call<number>('tasks:clearFinished')
  speeds.value = {}
  await load()
  ElMessage.success(`已清除 ${n} 条记录`)
}

const statusTag: Record<string, { c: string; l: string }> = {
  pending: { c: 'info', l: '排队' },
  running: { c: 'primary', l: '传输中' },
  paused: { c: 'warning', l: '暂停' },
  success: { c: 'success', l: '成功' },
  failed: { c: 'danger', l: '失败' },
  canceled: { c: 'info', l: '已取消' },
  skipped: { c: 'info', l: '跳过' }
}

onMounted(async () => {
  void load()
  window.setInterval(() => void load(), 2000)
  subscribe('task:progress', (p) => {
    const ev = p as { taskId: string; speedBps: number }
    speeds.value[ev.taskId] = ev.speedBps
  })
  subscribe('task:update', () => void load())
})
</script>

<template>
  <div class="taskpanel" :style="{ height: collapsed ? '28px' : '196px' }">
    <div class="panel-title" style="cursor: pointer" @click="collapsed = !collapsed">
      <span>
        任务队列
        <span class="sub-text u-ml-8">
          运行 {{ runningCount }} · 失败 <span :style="failCount ? 'color: var(--c-danger); font-weight: 600' : ''">{{ failCount }}</span>
        </span>
      </span>
      <span class="sub-text">{{ collapsed ? '▲ 展开' : '▼ 收起' }}</span>
    </div>
    <div v-if="!collapsed" style="height: calc(100% - 28px); padding: 0 6px 4px">
      <div style="display: flex; gap: 6px; margin: 2px 0 4px">
        <el-radio-group v-model="kind" size="small">
          <el-radio-button value="all">全部</el-radio-button>
          <el-radio-button value="upload">上传</el-radio-button>
          <el-radio-button value="download">下载</el-radio-button>
        </el-radio-group>
        <span class="sub-text u-self-center">任务持久化，重启后自动续传；点击行可在右侧查看详情</span>
        <el-tooltip content="清除所有成功 / 失败 / 已取消的记录（仅删记录，不动文件）" placement="top">
          <el-button
            size="small"
            text
            :icon="Delete"
            :disabled="finishedCount === 0"
            aria-label="清空已结束任务"
            @click="clearFinished"
          >清空已结束</el-button>
        </el-tooltip>
      </div>
      <el-table
        :data="rows"
        size="small"
        height="calc(100% - 30px)"
        :row-class-name="rowClass"
        highlight-current-row
        @row-click="selectTask"
      >
        <el-table-column prop="kind" label="类型" width="56">
          <template #default="{ row }">{{ row.kind === 'upload' ? '上传' : '下载' }}</template>
        </el-table-column>
        <el-table-column prop="key" label="对象 key" min-width="180" show-overflow-tooltip />
        <el-table-column label="进度" min-width="200">
          <template #default="{ row }">
            <el-progress
              :percentage="row.size ? Math.min(100, Math.round((row.transferred / row.size) * 100)) : 0"
              :stroke-width="6"
              :status="row.status === 'failed' ? 'exception' : row.status === 'success' ? 'success' : undefined"
            />
            <span class="sub-text">{{ fmtSize(row.transferred) }} / {{ fmtSize(row.size) }} · {{ fmtSpeed(speeds[row.id] ?? row.speedBps) }}</span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="80">
          <template #default="{ row }">
            <el-tag size="small" :type="(statusTag[row.status]?.c as never) ?? 'info'">{{ statusTag[row.status]?.l ?? row.status }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="错误" min-width="140" show-overflow-tooltip>
          <template #default="{ row }">
            <span v-if="row.error" style="color: var(--c-danger); font-size: 11px">{{ row.error }}</span>
          </template>
        </el-table-column>
        <el-table-column label="操作" width="118" align="center">
          <template #default="{ row }">
            <el-tooltip v-if="FINISHED.includes(row.status)" content="删除这条记录（不动文件）" placement="top">
              <el-button
                size="small"
                text
                :icon="Delete"
                aria-label="删除任务记录"
                @click.stop="removeTask(row.id)"
              />
            </el-tooltip>
            <el-tooltip v-if="row.status === 'running'" content="暂停（保留断点）" placement="top">
              <el-button
                size="small"
                text
                :icon="VideoPause"
                aria-label="暂停任务"
                @click.stop="control(row.id, 'pause')"
              />
            </el-tooltip>
            <el-tooltip v-if="['paused', 'canceled', 'failed'].includes(row.status)" content="继续 / 重试" placement="top">
              <el-button
                size="small"
                text
                :icon="VideoPlay"
                aria-label="继续任务"
                @click.stop="control(row.id, 'resume')"
              />
            </el-tooltip>
            <el-tooltip v-if="row.status === 'running'" content="取消任务" placement="top">
              <el-button
                size="small"
                text
                :icon="CircleClose"
                aria-label="取消任务"
                @click.stop="control(row.id, 'cancel')"
              />
            </el-tooltip>
            <el-tooltip v-if="row.status === 'failed'" content="重试失败任务" placement="top">
              <el-button
                size="small"
                text
                :icon="RefreshLeft"
                aria-label="重试任务"
                @click.stop="control(row.id, 'retry')"
              />
            </el-tooltip>
          </template>
        </el-table-column>
      </el-table>
    </div>
  </div>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }
</style>
