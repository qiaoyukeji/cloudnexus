// 对象预览弹窗（需求 6.2.5：图片≤10MB / 文本前 64KB + 编码自适应 / 归档需先恢复）
<script setup lang="ts">
import { computed } from 'vue'
import { Document, Download } from '@element-plus/icons-vue'
import { fmtSize } from '../api'
import { store } from '../store'
import {
  PREVIEW_IMAGE_EXTS,
  PREVIEW_TEXT_MAX_BYTES,
  PREVIEW_TEXT_READ_BYTES,
  type ObjectPreview
} from '@shared/types'

const props = defineProps<{ modelValue: (ObjectPreview & { key: string }) | null; loading: boolean; prefix: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: ObjectPreview | null): void; (e: 'download', key: string): void }>()

const visible = computed({
  get: () => props.modelValue !== null || props.loading,
  set: (v: boolean) => {
    if (!v) emit('update:modelValue', null)
  }
})

/** 弹窗内明确告知用户「哪些格式能预览」，避免只看到一句「不支持」无从判断 */
const imageExts = PREVIEW_IMAGE_EXTS.join(' / ')
const textExts = 'txt / md / json / xml / csv / html / css / js / ts / py / java / go / rs / sql / sh 等'
const textLimit = fmtSize(PREVIEW_TEXT_MAX_BYTES)
const readLimit = fmtSize(PREVIEW_TEXT_READ_BYTES)
</script>

<template>
  <el-dialog
    v-model="visible"
    :title="`预览 · ${modelValue?.key.slice(prefix.length) ?? ''}`"
    width="640px"
  >
    <div v-if="loading" style="text-align: center; padding: 40px">
      <el-icon class="is-loading" :size="22"><Download /></el-icon>
      <div class="sub-text" style="margin-top: 8px">加载预览中...</div>
    </div>
    <template v-else-if="modelValue">
      <img v-if="modelValue.kind === 'image'" :src="modelValue.dataUrl" style="max-width: 100%; max-height: 440px" :alt="modelValue.key" />
      <div v-else-if="modelValue.kind === 'text'">
        <div class="sub-text" style="margin-bottom: 6px">
          编码 {{ modelValue.encoding }} · 共 {{ fmtSize(modelValue.size) }}{{ modelValue.truncated ? `（仅预览前 ${readLimit}）` : '' }}
        </div>
        <pre
          style="max-height: 420px; overflow: auto; white-space: pre-wrap; word-break: break-all; background: var(--c-panel-sub); border: 1px solid var(--c-border); padding: 8px; border-radius: 3px; font-size: 12px; margin: 0"
        >{{ modelValue.text }}</pre>
      </div>
      <div v-else class="unsupported">
        <div class="unsupported-head">
          <el-icon :size="16"><Document /></el-icon>
          <span>该对象暂不支持预览</span>
        </div>
        <div v-if="modelValue.mimeType" class="unsupported-meta">
          类型 {{ modelValue.mimeType }}<template v-if="modelValue.size"> · {{ fmtSize(modelValue.size) }}</template>
        </div>
        <div class="unsupported-reason" v-if="modelValue.restoreState === 'Restoring'">
          归档对象正在取回中，完成后可预览。
        </div>
        <div class="unsupported-reason" v-else-if="modelValue.storageClass === 'Archive' || modelValue.storageClass === 'DeepArchive'">
          归档对象需先恢复（表格行操作中的闪电按钮），恢复完成后即可预览。
        </div>
        <div class="unsupported-reason" v-else>
          当前格式不在预览范围内，可下载到本地后用其他软件打开。
        </div>
        <div class="unsupported-list">
          <div class="unsupported-list-title">可预览格式</div>
          <div class="unsupported-row">
            <span class="unsupported-tag img">图片</span>
            <span class="unsupported-desc">{{ imageExts }}（≤10MB）</span>
          </div>
          <div class="unsupported-row">
            <span class="unsupported-tag txt">文本</span>
            <span class="unsupported-desc">{{ textExts }}（≤{{ textLimit }}，仅显示前 {{ readLimit }}）</span>
          </div>
        </div>
      </div>
      <div v-if="modelValue.kind !== 'unsupported'" style="margin-top: 10px; text-align: right">
        <el-button size="small" type="primary" :icon="Download" @click="emit('download', modelValue.key)">
          下载
        </el-button>
      </div>
      <div v-else style="margin-top: 10px; text-align: right">
        <el-button size="small" type="primary" :icon="Download" @click="emit('download', modelValue.key)">
          下载到本地打开
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }

.unsupported {
  padding: 12px 14px;
  border: 1px solid var(--c-border);
  border-radius: 10px;
  background: var(--c-panel-sub);
}
.unsupported-head {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--c-text);
}
.unsupported-meta {
  margin-top: 4px;
  font-size: 11px;
  color: var(--c-text-sub);
}
.unsupported-reason {
  margin-top: 8px;
  font-size: 12px;
  line-height: 1.7;
  color: var(--c-text-sub);
}
.unsupported-list {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--c-border);
}
.unsupported-list-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--c-text-sub);
  margin-bottom: 6px;
}
.unsupported-row {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 2px 0;
}
.unsupported-tag {
  flex: 0 0 32px;
  text-align: center;
  padding: 1px 0;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
}
.unsupported-tag.img {
  color: var(--c-primary);
  background: color-mix(in srgb, var(--c-primary) 12%, transparent);
}
.unsupported-tag.txt {
  color: var(--c-success, #67c23a);
  background: color-mix(in srgb, var(--c-success, #67c23a) 14%, transparent);
}
.unsupported-desc {
  font-size: 11px;
  line-height: 1.7;
  color: var(--c-text-sub);
  word-break: break-all;
}
</style>
