// 偏好设置视图（需求 6.7 + 二期新字段）
<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import {
  FolderOpened,
  Upload,
  Download,
  Cpu,
  Refresh,
  Monitor,
  Key,
  Setting,
  Document,
  Delete
} from '@element-plus/icons-vue'
import { call, fmtSize, fmtTime } from '../api'
import { DEFAULT_SETTINGS, type AppSettings, type RecycleEntry } from '@shared/types'
import {
  COPYRIGHT_SHORT,
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO,
  PRIVACY_POLICY_URL,
  SUPPORT_URL,
  openExternal,
  store
} from '../store'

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

// ---------- 隐私与数据（Microsoft Store 策略 10.2.7 彻底删除数据 / 10.5.1 隐私政策入口） ----------
/** 打开应用数据目录（凭据、设置、日志、回收站都落在这里） */
async function openUserData(): Promise<void> {
  try {
    const dir = await call<string>('app:openUserData')
    ElMessage.success(`已打开数据目录：${dir}`)
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}

/** 清除本机全部本地数据（不可恢复；不影响云端对象） */
async function clearLocalData(): Promise<void> {
  try {
    await ElMessageBox.confirm(
      '将清除本机保存的全部数据：存储账号与凭据、偏好设置、传输与同步任务记录、同步回收站、应用日志。' +
        '此操作不可恢复，也不会删除云端对象（云端内容请在文件视图或厂商控制台自行删除）。确定继续？',
      '清除本地数据',
      {
        type: 'warning',
        confirmButtonText: '清除全部本地数据',
        confirmButtonClass: 'el-button--danger'
      }
    )
  } catch {
    return // 用户取消
  }
  try {
    const res = await call<{ ok: boolean; removed: string[]; failed: string[] }>('app:clearLocalData')
    if (res.ok) {
      ElMessage.success('本地数据已全部清除，建议重启应用使界面完全复位')
    } else {
      ElMessage.warning(`部分项目清除失败：${res.failed.join('；')}`)
    }
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}

// ---------- 账号导出 / 导入（跨设备迁移） ----------
const transferOpen = ref(false)
const transferMode = ref<'export' | 'import'>('export')
const transferPwd = ref('')
const transferPwd2 = ref('')

function openTransfer(mode: 'export' | 'import'): void {
  transferMode.value = mode
  transferPwd.value = ''
  transferPwd2.value = ''
  transferOpen.value = true
}

async function doTransfer(): Promise<void> {
  const pwd = transferPwd.value
  if (pwd.length < 8) {
    ElMessage.warning('口令至少 8 位')
    return
  }
  if (transferMode.value === 'export' && pwd !== transferPwd2.value) {
    ElMessage.warning('两次输入的口令不一致')
    return
  }
  try {
    if (transferMode.value === 'export') {
      const res = await call<{ saved: boolean; count: number; savePath?: string }>('accounts:export', { password: pwd })
      if (res.saved) ElMessage.success(`已导出 ${res.count} 个账号 → ${res.savePath}`)
    } else {
      const res = await call<{ imported: number; names: string[] }>('accounts:import', { password: pwd })
      if (res.imported) ElMessage.success(`已导入 ${res.imported} 个账号：${res.names.join('、')}`)
      else ElMessage.info('未导入任何账号')
    }
    transferOpen.value = false
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}
</script>

<template>
  <div class="settings-page">
    <div class="settings-scroll">
      <div class="page-inner settings-inner">
        <div class="page-head">
          <div>
            <div class="page-title"><el-icon><Setting /></el-icon>偏好设置</div>
            <div class="page-desc">
              传输并发与限速、同步与冲突策略、外观与网络、账号迁移。
              修改后需点击底部「保存设置」才会生效。
            </div>
          </div>
        </div>
        <el-form ref="formRef" :model="form" :rules="rules" label-width="180px" size="small">
      <!-- 传输与并发 -->
      <div class="form-card">
        <div class="form-card-hd"><span class="ico"><el-icon><Cpu /></el-icon></span>传输与并发</div>
        <div class="form-card-body">
          <el-form-item label="文件级并发（1–64）">
            <el-input-number v-model="form.concurrentFileTasks" :min="1" :max="64" class="u-ctrl" />
            <span class="sub-text u-ml-8">海量小文件建议调高</span>
          </el-form-item>
          <el-form-item label="分片上传阈值（MB）">
            <el-input-number v-model="form.multipartThresholdMB" :min="1" :max="512" class="u-ctrl" />
          </el-form-item>
          <el-form-item label="分片大小（MB）">
            <el-input-number v-model="form.partSizeMB" :min="1" :max="128" class="u-ctrl" />
          </el-form-item>
          <el-form-item label="下载限速（KB/s，0 不限）">
            <el-input-number v-model="form.downloadSpeedLimitKbps" :min="0" :max="1048576" class="u-ctrl" />
            <span class="sub-text u-ml-8">全局总速率，所有下载任务共享一个令牌桶</span>
          </el-form-item>
          <el-form-item label="上传限速（KB/s，0 不限）">
            <el-input-number v-model="form.uploadSpeedLimitKbps" :min="0" :max="1048576" class="u-ctrl" />
            <span class="sub-text u-ml-8">全局总速率，所有上传任务共享一个令牌桶；分片大文件上传由厂商 SDK 自行读流，不受此限速约束</span>
          </el-form-item>
          <el-form-item label="上传同名冲突默认策略">
            <el-select v-model="form.conflictPolicy" class="u-ctrl">
              <el-option value="overwrite" label="覆盖" />
              <el-option value="skip" label="跳过" />
              <el-option value="rename" label="自动重命名" />
            </el-select>
          </el-form-item>
        </div>
      </div>

      <!-- 同步与冲突 -->
      <div class="form-card">
        <div class="form-card-hd"><span class="ico"><el-icon><Refresh /></el-icon></span>同步与冲突</div>
        <div class="form-card-body">
          <el-form-item label="双向冲突裁决默认">
            <el-select v-model="form.syncConflictResolve" class="u-ctrl-wide">
              <el-option value="newer" label="保留较新版本（败方存副本）" />
              <el-option value="older" label="保留较旧版本（败方存副本）" />
              <el-option value="larger" label="保留较大文件（败方存副本）" />
              <el-option value="smaller" label="保留较小文件（败方存副本）" />
              <el-option value="keep-both" label="保留双方（云端版本存为本地副本）" />
              <el-option value="mark" label="仅标记，留待人工处理" />
            </el-select>
          </el-form-item>
          <el-form-item label="同步回收站保留天数">
            <el-input-number v-model="form.syncRecycleBinDays" :min="0" :max="365" class="u-ctrl" />
            <el-button size="small" :icon="FolderOpened" class="u-ml-8" @click="openRecycle">打开目录</el-button>
            <el-button size="small" @click="openRecycleMgr">管理回收站</el-button>
            <span class="sub-text u-ml-8">0 = 直接删除</span>
          </el-form-item>
          <el-form-item label="文件监听防抖（秒）">
            <el-input-number v-model="form.watchDebounceSeconds" :min="0.5" :max="600" :step="0.5" class="u-ctrl" />
          </el-form-item>
        </div>
      </div>

      <!-- 外观与网络 -->
      <div class="form-card">
        <div class="form-card-hd"><span class="ico"><el-icon><Monitor /></el-icon></span>外观与网络</div>
        <div class="form-card-body">
          <el-form-item label="主题">
            <el-select v-model="form.theme" class="u-ctrl">
              <el-option value="light" label="亮色" />
              <el-option value="dark" label="暗色" />
            </el-select>
          </el-form-item>
          <el-form-item label="HTTP 代理">
            <el-input v-model="form.proxy" placeholder="http://127.0.0.1:7890，留空直连（SOCKS5 视驱动支持）" class="u-ctrl-wide" />
          </el-form-item>
        </div>
      </div>

      <!-- 系统与托盘 -->
      <div class="form-card">
        <div class="form-card-hd"><span class="ico"><el-icon><Setting /></el-icon></span>系统与托盘</div>
        <div class="form-card-body">
          <el-form-item label="关闭窗口时最小化到托盘">
            <el-switch v-model="form.closeToTray" />
            <span class="sub-text" style="margin-left: 10px; line-height: 1.5">
              开启后点「关闭」只隐藏到 Windows 右下角通知区域（托盘），定时同步与文件监听继续运行；
              从托盘菜单「退出」才真正结束程序。关闭本项则恢复为「关窗口即退出」。
            </span>
          </el-form-item>
        </div>
      </div>

      <!-- 隐私与数据 -->
      <div class="form-card">
        <div class="form-card-hd"><span class="ico"><el-icon><Document /></el-icon></span>隐私与数据</div>
        <div class="form-card-body">
          <el-form-item label="隐私政策">
            <a class="ext-link" @click="openExternal(PRIVACY_POLICY_URL)">查看完整隐私政策 ↗</a>
            <span class="sub-text u-ml-8">
              应用直连厂商存储 API，无中转服务，不收集个人信息；凭据仅在本机以 Windows DPAPI 加密保存
            </span>
          </el-form-item>
          <el-form-item label="问题反馈">
            <a class="ext-link" @click="openExternal(SUPPORT_URL)">前往问题反馈页 ↗</a>
          </el-form-item>
          <el-form-item label="本地数据目录">
            <el-button size="small" :icon="FolderOpened" @click="openUserData">打开数据目录</el-button>
            <span class="sub-text u-ml-8" style="word-break: break-all">{{
              store.runtime.userDataDir || '正在读取…'
            }}</span>
          </el-form-item>
          <el-form-item label="清除本地数据">
            <el-button size="small" type="danger" plain :icon="Delete" @click="clearLocalData">
              清除全部本地数据
            </el-button>
            <span class="sub-text u-ml-8" style="line-height: 1.5">
              {{
                store.runtime.isStorePackage
                  ? '从 Microsoft Store 卸载本应用时，系统会连同该目录一并清除；也可在此手动清除。'
                  : '独立分发版的本地数据不会随卸载程序自动删除；卸载前请先清除，或手动删除上方目录。'
              }}
            </span>
          </el-form-item>
        </div>
      </div>
    </el-form>

    <div class="note-bar" style="margin: 4px 0 12px">
      <el-icon><Key /></el-icon>
      <span>
        安全说明：所有请求直连厂商存储 API，无中转服务；凭据经 Windows DPAPI（CurrentUser）加密落盘；
        日志与错误信息不含明文 AK/SK。同步删除的本地文件默认暂存回收站，可手动恢复。
      </span>
    </div>

    <div class="sub-text" style="font-size: 11px; margin-bottom: 12px">
      {{ COPYRIGHT_SHORT }} · 问题反馈：
      <a class="ext-link" @click="openExternal(FEEDBACK_MAILTO)">{{ FEEDBACK_EMAIL }}</a>
      · 隐私政策：
      <a class="ext-link" @click="openExternal(PRIVACY_POLICY_URL)">查看 ↗</a>
    </div>

    <!-- 账号迁移 -->
    <div class="form-card" style="margin-top: 4px">
      <div class="form-card-hd"><span class="ico"><el-icon><Upload /></el-icon></span>账号迁移（换电脑 / 多设备）</div>
      <div class="form-card-body">
        <div style="display: flex; gap: 8px; align-items: center; padding-bottom: 12px; flex-wrap: wrap">
          <el-button :icon="Upload" @click="openTransfer('export')">导出存储账号</el-button>
          <el-button :icon="Download" @click="openTransfer('import')">导入存储账号</el-button>
          <span class="sub-text">导出包含凭据，使用你设置的口令 AES-256-GCM 加密；导入时输入同一口令即可在新设备还原。</span>
        </div>
      </div>
    </div>
      </div>
    </div>

    <!-- 常驻底部的保存条：内容区独立滚动，保存按钮始终可达且不遮挡表单 -->
    <div class="settings-foot">
      <el-button type="primary" @click="save">保存设置</el-button>
      <el-button @click="resetWelcome">重置功能导览</el-button>
      <span class="sub-text">下次启动将重新显示功能导览页</span>
      <div class="u-flex-1" />
      <span class="sub-text">改动未保存前不会写入本地配置</span>
    </div>

    <el-dialog
      v-model="transferOpen"
      :title="transferMode === 'export' ? '导出存储账号' : '导入存储账号'"
      width="460px"
    >
      <div style="display: flex; flex-direction: column; gap: 10px">
        <el-input
          v-model="transferPwd"
          type="password"
          show-password
          :placeholder="transferMode === 'export' ? '设置加密口令（至少 8 位）' : '输入导出时设置的口令'"
        />
        <el-input
          v-if="transferMode === 'export'"
          v-model="transferPwd2"
          type="password"
          show-password
          placeholder="再次输入口令确认"
        />
        <div class="sub-text">
          {{
            transferMode === 'export'
              ? '请牢记口令：导出包无法找回口令，丢失口令将无法在其他设备导入。'
              : '导入会新增账号（同名账号自动加序号，不覆盖现有配置）。'
          }}
        </div>
      </div>
      <template #footer>
        <el-button @click="transferOpen = false">取消</el-button>
        <el-button type="primary" @click="doTransfer">
          {{ transferMode === 'export' ? '选择保存位置并导出' : '选择文件并导入' }}
        </el-button>
      </template>
    </el-dialog>

    <el-dialog v-model="recycleOpen" title="回收站管理（同步删除的本地文件）" width="760px">
      <div style="display: flex; gap: 8px; margin-bottom: 8px">
        <el-button size="small" @click="reloadRecycle">刷新</el-button>
        <el-popconfirm title="清空回收站全部内容？不可恢复。" confirm-button-type="danger" @confirm="clearAll">
          <template #reference>
            <el-button size="small" type="danger" plain>清空全部</el-button>
          </template>
        </el-popconfirm>
        <span class="sub-text u-self-center">还原后回到原始路径；原路径被占用时自动加「(还原)」后缀</span>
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

/* 设置页：内容区独立滚动，底部是真正的固定条，不遮挡表单 */
.settings-page {
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.settings-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: var(--sp-5) var(--sp-6) var(--sp-6);
}
/* 表单限宽，避免标签列在大屏下被拉散；整体居中平衡左右留白 */
.settings-inner { max-width: 780px; margin: 0 auto; }

.settings-foot {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  flex-wrap: wrap;
  padding: var(--sp-3) var(--sp-6);
  border-top: 1px solid var(--c-border);
  background: var(--c-panel);
}
</style>
