// 临时外链（单个 + 批量导出）弹窗（需求 6.6.1 / 6.6.2）
<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { call, fmtTime } from '../api'
import type { BatchUrlItem } from '@shared/types'

const props = defineProps<{
  /** 单个外链状态：{ key, url, ttl }；批量：{ items }；null 隐藏 */
  payload: { type: 'single'; key: string; url: string; ttl: number } | { type: 'batch'; items: BatchUrlItem[] } | null
}>()
const emit = defineEmits<{ (e: 'close'): void; (e: 'ttl', ttl: number, key: string): void }>()

const visible = computed({
  get: () => props.payload !== null,
  set: (v: boolean) => {
    if (!v) emit('close')
  }
})

const text = computed(() => {
  const p = props.payload
  if (!p) return ''
  if (p.type === 'single') return p.url
  return p.items.map((i) => (i.url ? i.url : `[失败] ${i.key}: ${i.error}`)).join('\n')
})

const TTLS = [600, 3600, 86400, 604800]
const ttlLabels: Record<number, string> = {
  600: '10 分钟',
  3600: '1 小时',
  86400: '1 天',
  604800: '7 天（受厂商上限约束）'
}

function changeTtl(ttl: number): void {
  const p = props.payload
  if (p && p.type === 'single') emit('ttl', ttl, p.key)
}

async function copyAll(): Promise<void> {
  await navigator.clipboard.writeText(text.value)
  ElMessage.success('已复制到剪贴板')
}

function exportCsv(): void {
  const p = props.payload
  if (!p || p.type !== 'batch') return
  const lines = ['key,url', ...p.items.map((i) => `"${i.key}","${i.url ?? ''}"`)]
  const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = 'links.csv'
  a.click()
}
</script>

<template>
  <el-dialog
    :model-value="visible"
    :title="payload?.type === 'batch' ? '批量外链（1 小时有效）' : '临时外链'"
    width="680px"
    @update:model-value="visible = $event"
  >
    <div v-if="payload?.type === 'single'" style="margin-bottom: 8px">
      <span class="sub-text">有效期：</span>
      <el-select :model-value="payload.ttl" size="small" style="width: 200px" @change="changeTtl">
        <el-option v-for="t in TTLS" :key="t" :value="t" :label="ttlLabels[t]" />
      </el-select>
    </div>
    <el-input :model-value="text" type="textarea" :rows="10" readonly />
    <template #footer>
      <el-button v-if="payload?.type === 'batch'" @click="exportCsv">导出 CSV</el-button>
      <el-button type="primary" @click="copyAll">复制{{ payload?.type === 'batch' ? '全部' : '链接' }}</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }
</style>
