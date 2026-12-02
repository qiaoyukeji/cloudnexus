// 右侧详情面板：对象预览 + 就近操作 + 属性；任务详情保持原有信息密度
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import {
  CopyDocument as CopyIcon, Link as LinkIcon, ArrowRight as ExpandIcon, ArrowLeft as CollapseIcon,
  Download, Delete, ZoomIn, Picture, Document
} from '@element-plus/icons-vue'
import { call, fmtSize, fmtTime } from '../api'
import { store } from '../store'
import { previewKindByExt, type ObjectPreview } from '@shared/types'

const emit = defineEmits<{
  (e: 'download', key: string): void
  (e: 'delete', key: string): void
  (e: 'zoom', key: string): void
}>()

const task = computed(() => store.selectedTask)
const obj = computed(() => store.selectedObject)
const fullUrl = ref('')
const domainInput = ref('')
const preview = ref<ObjectPreview | null>(null)
const previewLoading = ref(false)
/** 详情栏折叠时只留一条窄边，把横向空间让给中间列表 */
const collapsed = computed({
  get: () => store.rightPanelCollapsed,
  set: (v: boolean) => (store.rightPanelCollapsed = v)
})

/** 仅图片触发内嵌缩略预览；文本仍走弹窗（避免长文本挤占侧栏） */
const isImage = computed(() => obj.value ? previewKindByExt(obj.value.key) === 'image' : false)
const previewFailed = ref(false)

watch(
  () => [store.selectedObject?.key, store.selectedObject?.accountId, store.selectedObject?.bucket],
  () => {
    fullUrl.value = ''
    preview.value = null
    previewFailed.value = false
    void autoDomain()
    void autoPreview()
  }
)

async function autoPreview(): Promise<void> {
  const o = store.selectedObject
  if (!o || !isImage.value) return
  previewLoading.value = true
  try {
    const res = await call<ObjectPreview>('objects:preview', {
      accountId: o.accountId, bucket: o.bucket, key: o.key
    })
    preview.value = res.kind === 'image' ? res : null
    previewFailed.value = res.kind !== 'image'
  } catch {
    previewFailed.value = true
  } finally {
    previewLoading.value = false
  }
}

/** 域名自动对应：账号外链模板优先，其次驱动默认/绑定域名 */
async function autoDomain(): Promise<void> {
  const o = store.selectedObject
  if (!o) return
  const tpl = o.urlTemplate ?? ''
  const m = tpl.match(/^(https?:\/\/)([^/]+)/i)
  if (m) {
    domainInput.value = `${m[1]}${m[2]}`
    return
  }
  try {
    const d = await call<string | undefined>('objects:defaultDomain', { accountId: o.accountId, bucket: o.bucket })
    if (d && store.selectedObject?.key === o.key) domainInput.value = d
  } catch {
    // 默认域名获取失败（如七牛未绑定域名）→ 留空让用户手填
  }
}

const customUrl = computed(() => {
  const o = store.selectedObject
  const d = domainInput.value.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '')
  if (!d || !o) return ''
  return `https://${d}/${encodeURI(o.key).replace(/%2F/gi, '/')}`
})

async function saveDomainTemplate(): Promise<void> {
  const o = store.selectedObject
  const d = domainInput.value.trim()
  if (!o || !d) return
  await call('accounts:update', {
    id: o.accountId,
    patch: { urlTemplate: `https://${d.replace(/^https?:\/\//i, '')}/{key}` }
  })
  o.urlTemplate = `https://${d.replace(/^https?:\/\//i, '')}/{key}`
  ElMessage.success('已保存为账号外链域名模板（批量外链同步生效）')
}

async function genUrl(): Promise<void> {
  const o = store.selectedObject
  if (!o) return
  try {
    fullUrl.value = await call<string>('objects:tempUrl', {
      accountId: o.accountId, bucket: o.bucket, key: o.key, ttlSeconds: 3600
    })
    await navigator.clipboard.writeText(fullUrl.value).catch(() => {})
    ElMessage.success('签名外链已生成并复制（1 小时有效）')
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}

function deleteCurrent(): void {
  const o = store.selectedObject
  if (o) emit('delete', o.key)
}

const classLabel: Record<string, string> = {
  Standard: '标准', Infrequent: '低频', Archive: '归档',
  DeepArchive: '深度归档', IntelligentTiering: '智能分层', Unknown: '未知'
}
const classColor = (c?: string): string =>
  c === 'Archive' || c === 'DeepArchive' ? 'warning' : c && c !== 'Standard' ? 'primary' : 'info'

async function copy(text: string): Promise<void> {
  await navigator.clipboard.writeText(text)
  ElMessage.success('已复制')
}
</script>

<template>
  <div class="col-right" :class="{ collapsed }">
    <div class="panel-title">
      <span v-if="!collapsed">详情</span>
      <el-tooltip :content="collapsed ? '展开详情栏' : '收起详情栏'" placement="left" :hide-after="0">
        <el-button size="small" text :icon="collapsed ? ExpandIcon : CollapseIcon"
          :aria-label="collapsed ? '展开详情栏' : '收起详情栏'" @click="collapsed = !collapsed" />
      </el-tooltip>
    </div>

    <div v-if="!collapsed" class="right-body">
      <template v-if="task">
        <el-descriptions :column="1" size="small" border label-width="76px">
          <el-descriptions-item label="类型">{{ task.kind === 'upload' ? '上传' : '下载' }}任务</el-descriptions-item>
          <el-descriptions-item label="Key"><span class="u-break">{{ task.key }}</span></el-descriptions-item>
          <el-descriptions-item label="本地路径"><span class="u-break-sm">{{ task.localPath }}</span></el-descriptions-item>
          <el-descriptions-item label="大小">{{ fmtSize(task.size) }}（已传 {{ fmtSize(task.transferred) }}）</el-descriptions-item>
          <el-descriptions-item label="状态">{{ task.status }}</el-descriptions-item>
          <el-descriptions-item label="冲突策略">
            {{ task.conflictPolicy === 'overwrite' ? '覆盖' : task.conflictPolicy === 'skip' ? '跳过' : '重命名' }}
          </el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ fmtTime(task.createdAt) }}</el-descriptions-item>
          <el-descriptions-item label="更新时间">{{ fmtTime(task.updatedAt) }}</el-descriptions-item>
          <el-descriptions-item label="断点记录">{{ task.checkpoint ? '有（重启可续传）' : '无' }}</el-descriptions-item>
        </el-descriptions>
        <div v-if="task.error" class="u-mt-8">
          <div class="sub-text u-danger">失败原因</div>
          <div class="detail-error">{{ task.error }}</div>
        </div>
      </template>

      <template v-else-if="obj">
        <!-- 对象概览卡：缩略预览 + 就近操作（借鉴主流客户端的信息组织，视觉保持云枢语言） -->
        <div class="object-card">
          <div class="object-thumb" :class="{ loading: previewLoading }">
            <img v-if="preview?.dataUrl" :src="preview.dataUrl" :alt="obj.key" />
            <el-icon v-else class="is-loading" :size="22"><Picture v-if="previewLoading" /><Document v-else /></el-icon>
            <button v-if="preview?.dataUrl" class="thumb-zoom" aria-label="放大预览" title="放大预览" @click="emit('zoom', obj.key)">
              <el-icon :size="13"><ZoomIn /></el-icon>
            </button>
          </div>
          <div class="object-name" :title="obj.key">{{ obj.key.split('/').pop() }}</div>
          <div class="object-sub">{{ fmtSize(obj.size) }} · {{ obj.mimeType || classLabel[obj.storageClass ?? 'Unknown'] }}</div>
          <div class="object-ops">
            <el-button size="small" type="primary" :icon="Download" @click="emit('download', obj.key)">下载</el-button>
            <el-button size="small" :icon="LinkIcon" @click="genUrl">复制链接</el-button>
            <el-button size="small" :icon="CopyIcon" :disabled="!customUrl" @click="copy(customUrl)">直链</el-button>
            <el-button size="small" type="danger" plain :icon="Delete" @click="deleteCurrent">删除</el-button>
          </div>
          <div v-if="previewFailed" class="sub-text">该格式不支持内嵌预览，可下载后本地打开</div>
        </div>

        <el-descriptions :column="1" size="small" border label-width="76px" class="detail-table">
          <el-descriptions-item label="Key">
            <span class="u-break">{{ obj.key }}</span>
            <el-button size="small" text :icon="CopyIcon" title="复制 key" aria-label="复制 key" @click="copy(obj.key)" />
          </el-descriptions-item>
          <el-descriptions-item label="Bucket">{{ obj.bucket }}</el-descriptions-item>
          <el-descriptions-item label="大小">{{ fmtSize(obj.size) }}</el-descriptions-item>
          <el-descriptions-item label="修改时间">{{ fmtTime(obj.lastModified) }}</el-descriptions-item>
          <el-descriptions-item label="存储类型">
            <el-tag size="small" :type="classColor(obj.storageClass) as never">{{ classLabel[obj.storageClass ?? 'Unknown'] }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="校验值">
            <span class="u-break-sm">{{ obj.contentHash ?? obj.etag ?? '-' }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="恢复状态">
            {{ obj.restoreState === 'Restoring' ? '恢复中' : obj.restoreState === 'Restored' ? '已恢复' : '未归档/未发起' }}
          </el-descriptions-item>
          <el-descriptions-item label="外链">
            <div class="link-stack">
              <el-input v-model="domainInput" size="small" placeholder="绑定域名，如 img.example.com" clearable />
              <el-input v-if="customUrl" :model-value="customUrl" size="small" readonly>
                <template #append>
                  <el-button :icon="CopyIcon" title="复制自定义域名直链" aria-label="复制自定义域名直链" @click="copy(customUrl)" />
                </template>
              </el-input>
              <div class="link-ops">
                <el-button size="small" text @click="saveDomainTemplate" :disabled="!domainInput">保存为账号模板</el-button>
              </div>
              <el-input v-if="fullUrl" :model-value="fullUrl" size="small" readonly>
                <template #append>
                  <el-button :icon="CopyIcon" title="复制签名外链" aria-label="复制签名外链" @click="copy(fullUrl)" />
                </template>
              </el-input>
            </div>
            <div class="sub-text">域名直链适用于公有读空间；私有空间请用上方「复制链接」。</div>
          </el-descriptions-item>
        </el-descriptions>
      </template>

      <div v-else class="sub-text" style="padding: 8px 4px">
        在中间表格点击行查看对象属性；在底部任务面板点击行查看任务详情（含完整失败原因）。
      </div>
    </div>
  </div>
</template>

<style scoped>
.object-card {
  border: 1px solid var(--c-border);
  border-radius: 12px;
  background: var(--c-panel-sub);
  padding: 10px;
  margin-bottom: 12px;
}
.object-thumb {
  position: relative;
  height: 130px;
  border-radius: 8px;
  overflow: hidden;
  display: flex; align-items: center; justify-content: center;
  color: var(--c-text-sub);
  background: repeating-linear-gradient(45deg, var(--c-panel) 0 8px, var(--c-panel-sub) 8px 16px);
}
.object-thumb img { max-width: 100%; max-height: 100%; object-fit: contain; }
.thumb-zoom {
  position: absolute; right: 6px; bottom: 6px;
  width: 24px; height: 24px; border: none; border-radius: 6px;
  background: color-mix(in srgb, var(--c-panel) 88%, transparent);
  color: var(--c-text); cursor: pointer;
  display: flex; align-items: center; justify-content: center;
}
.object-name { margin-top: 8px; font-size: 12px; font-weight: 600; word-break: break-all; }
.object-sub { margin-top: 2px; font-size: 11px; color: var(--c-text-sub); }
.object-ops { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 10px; }
.object-ops :deep(.el-button) { margin: 0; }
.detail-table { margin-top: 4px; }
.detail-error { font-size: 11px; white-space: pre-wrap; word-break: break-all; color: var(--c-danger); }
.link-stack { display: flex; flex-direction: column; gap: 6px; }
.link-ops { display: flex; gap: 6px; }
</style>
