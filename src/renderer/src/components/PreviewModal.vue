// 对象预览弹窗（需求 6.2.5：图片≤10MB / 文本前 64KB + 编码自适应 / 归档需先恢复）
<script setup lang="ts">
import { computed } from 'vue'
import { Download } from '@element-plus/icons-vue'
import { fmtSize } from '../api'
import { store } from '../store'
import type { ObjectPreview } from '@shared/types'

const props = defineProps<{ modelValue: (ObjectPreview & { key: string }) | null; loading: boolean; prefix: string }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: ObjectPreview | null): void; (e: 'download', key: string): void }>()

const visible = computed({
  get: () => props.modelValue !== null || props.loading,
  set: (v: boolean) => {
    if (!v) emit('update:modelValue', null)
  }
})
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
          编码 {{ modelValue.encoding }} · 共 {{ fmtSize(modelValue.size) }}{{ modelValue.truncated ? '（仅预览前 64KB）' : '' }}
        </div>
        <pre
          style="max-height: 420px; overflow: auto; white-space: pre-wrap; word-break: break-all; background: var(--c-panel-sub); border: 1px solid var(--c-border); padding: 8px; border-radius: 3px; font-size: 12px; margin: 0"
        >{{ modelValue.text }}</pre>
      </div>
      <div v-else class="sub-text">
        该对象暂不支持预览：图片（≤10MB）与常见文本（≤20MB）可预览；归档对象需先恢复（表格行操作闪电按钮）。
      </div>
      <div v-if="modelValue.kind !== 'unsupported'" style="margin-top: 10px; text-align: right">
        <el-button size="small" type="primary" :icon="Download" @click="emit('download', modelValue.key)">
          下载
        </el-button>
      </div>
    </template>
  </el-dialog>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }
</style>
