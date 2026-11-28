// 偏好设置视图（需求 6.7 + 二期新字段）
<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { FolderOpened } from '@element-plus/icons-vue'
import { call, fmtSize, fmtTime } from '../api'
import { DEFAULT_SETTINGS, type AppSettings, type RecycleEntry } from '@shared/types'

const form = reactive<AppSettings>({ ...DEFAULT_SETTINGS })
const formRef = ref()
const rules = {}
const recycleOpen = ref(false)
const recycleEntries = ref<RecycleEntry[]>([])

onMounted(async () => {
  Object.assign(form, await call<AppSettings>('settings:get'))
})

async function save(): Promise<void> {
  try {
    const merged = await call<AppSettings>('settings:set', { ...form })
    Object.assign(form, merged)
    document.documentElement.classList.toggle('dark', merged.theme === 'dark')
    ElMessage.success('设置已保存')
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}

async function openRecycle(): Promise<void> {
  const dir = await call<string>('app:getRecycleDir')
  await call('app:openPath', { path: dir })
}

async function openRecycleMgr(): Promise<void> {
  recycleOpen.value = true
  recycleEntries.value = await call<RecycleEntry[]>('recycle:list')
}

async function reloadRecycle(): Promise<void> {
  recycleEntries.value = await call<RecycleEntry[]>('recycle:list')
}

async function restoreEntry(e: RecycleEntry): Promise<void> {
  try {
    const p = await call<string>('recycle:restore', e)
    ElMessage.success(`已还原到：${p}`)
    await reloadRecycle()
  } catch (err) {
    ElMessage.error((err as Error).message)
  }
}

async function deleteEntry(e: RecycleEntry): Promise<void> {
  await ElMessageBox.confirm(`彻底删除「${e.relPath}」？不可恢复。`, '彻底删除', {
    type: 'error', confirmButtonText: '删除', confirmButtonClass: 'el-button--danger'
  })
  await call('recycle:delete', { currentAbsList: [e.currentAbs] })
  await reloadRecycle()
}

async function clearAll(): Promise<void> {
  await ElMessageBox.confirm('清空回收站全部内容？不可恢复。', '清空回收站', {
    type: 'error', confirmButtonText: '清空', confirmButtonClass: 'el-button--danger'
  })
  await call('recycle:clear')
  await reloadRecycle()
}

async function resetWelcome(): Promise<void> {
  await call('settings:set', { welcomeSeen: false })
  ElMessage.success('已重置：下次启动将显示功能导览')
}
</script>

<template>
  <div style="padding: 14px; max-width: 660px; overflow: auto; height: 100%; box-sizing: border-box">
    <div class="panel-title" style="padding-left: 0">偏好设置</div>
    <el-form ref="formRef" :model="form" :rules="rules" label-width="180px" size="small">
      <el-form-item label="文件级并发（1–64）">
        <el-input-number v-model="form.concurrentFileTasks" :min="1" :max="64" style="width: 150px" />
        <span class="sub-text" style="margin-left: 8px">海量小文件建议调高</span>
      </el-form-item>
      <el-form-item label="分片上传阈值（MB）"><el-input-number v-model="form.multipartThresholdMB" :min="1" :max="512" style="width: 150px" /></el-form-item>
      <el-form-item label="分片大小（MB）"><el-input-number v-model="form.partSizeMB" :min="1" :max="128" style="width: 150px" /></el-form-item>
      <el-form-item label="上传限速（KB/s，0 不限）"><el-input-number v-model="form.uploadSpeedLimitKbps" :min="0" :max="1048576" style="width: 150px" /></el-form-item>
      <el-form-item label="下载限速（KB/s，0 不限）"><el-input-number v-model="form.downloadSpeedLimitKbps" :min="0" :max="1048576" style="width: 150px" /></el-form-item>
      <el-form-item label="上传同名冲突默认策略">
        <el-select v-model="form.conflictPolicy" style="width: 150px">
          <el-option value="overwrite" label="覆盖" />
          <el-option value="skip" label="跳过" />
          <el-option value="rename" label="自动重命名" />
        </el-select>
      </el-form-item>
      <el-form-item label="双向冲突裁决默认">
        <el-select v-model="form.syncConflictResolve" style="width: 300px">
          <el-option value="newer" label="保留较新版本（败方存副本）" />
          <el-option value="older" label="保留较旧版本（败方存副本）" />
          <el-option value="larger" label="保留较大文件（败方存副本）" />
          <el-option value="smaller" label="保留较小文件（败方存副本）" />
          <el-option value="keep-both" label="保留双方（云端版本存为本地副本）" />
          <el-option value="mark" label="仅标记，留待人工处理" />
        </el-select>
      </el-form-item>
      <el-form-item label="同步回收站保留天数">
        <el-input-number v-model="form.syncRecycleBinDays" :min="0" :max="365" style="width: 150px" />
        <el-button size="small" :icon="FolderOpened" style="margin-left: 8px" @click="openRecycle">打开目录</el-button>
        <el-button size="small" @click="openRecycleMgr">管理回收站</el-button>
        <span class="sub-text" style="margin-left: 8px">0 = 直接删除</span>
      </el-form-item>
      <el-form-item label="文件监听防抖（秒）">
        <el-input-number v-model="form.watchDebounceSeconds" :min="0.5" :max="600" :step="0.5" style="width: 150px" />
      </el-form-item>
      <el-form-item label="主题">
        <el-select v-model="form.theme" style="width: 150px">
          <el-option value="light" label="亮色" />
          <el-option value="dark" label="暗色" />
        </el-select>
      </el-form-item>
      <el-form-item label="HTTP 代理">
        <el-input v-model="form.proxy" placeholder="http://127.0.0.1:7890，留空直连（SOCKS5 视驱动支持）" style="width: 300px" />
      </el-form-item>
    </el-form>
    <div class="sub-text" style="margin: 4px 0 12px">
      安全说明：所有请求直连厂商存储 API，无中转服务；凭据经 Windows DPAPI（CurrentUser）加密落盘；
      日志与错误信息不含明文 AK/SK。同步删除的本地文件默认暂存回收站，可手动恢复。
    </div>
    <div style="display: flex; gap: 8px; align-items: center">
      <el-button type="primary" @click="save">保存设置</el-button>
      <el-button @click="resetWelcome">重置功能导览</el-button>
      <span class="sub-text">下次启动将重新显示功能导览页</span>
    </div>

    <el-dialog v-model="recycleOpen" title="回收站管理（同步删除的本地文件）" width="760px">
      <div style="display: flex; gap: 8px; margin-bottom: 8px">
        <el-button size="small" @click="reloadRecycle">刷新</el-button>
        <el-popconfirm title="清空回收站全部内容？不可恢复。" confirm-button-type="danger" @confirm="clearAll">
          <template #reference>
            <el-button size="small" type="danger" plain>清空全部</el-button>
          </template>
        </el-popconfirm>
        <span class="sub-text" style="align-self: center">还原后回到原始路径；原路径被占用时自动加「(还原)」后缀</span>
      </div>
      <el-table :data="recycleEntries" size="small" max-height="420">
        <el-table-column prop="date" label="日期" width="100" />
        <el-table-column label="原始路径" min-width="260" show-overflow-tooltip>
          <template #default="{ row }">{{ row.originalAbs }}</template>
        </el-table-column>
        <el-table-column label="大小" width="90">
          <template #default="{ row }">{{ fmtSize(row.size) }}</template>
        </el-table-column>
        <el-table-column label="删除时间" width="160">
          <template #default="{ row }">{{ fmtTime(row.mtime) }}</template>
        </el-table-column>
        <el-table-column label="操作" width="130" align="center">
          <template #default="{ row }">
            <el-button size="small" type="primary" text @click="restoreEntry(row)">还原</el-button>
            <el-button size="small" type="danger" text @click="deleteEntry(row)">删除</el-button>
          </template>
        </el-table-column>
        <template #empty>回收站为空</template>
      </el-table>
    </el-dialog>
  </div>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }
</style>
