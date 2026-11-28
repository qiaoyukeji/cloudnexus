// 底部状态栏：当前账号/Bucket · 任务统计 · 聚合速度 · 安全标识与版本（需求：右下角状态栏）
<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { call, fmtSpeed, subscribe } from '../api'
import { store } from '../store'

const tasks = ref<Array<{ id: string; status: string; speedBps?: number }>>([])
const version = ref('')
/**
 * 聚合速度：transfer_tasks 表未持久化 speedBps，任务列表里该字段恒为空。
 * 这里在渲染层维护「任务 → 实时速度」映射，由进度事件驱动。
 */
const speeds = reactive<Record<string, number>>({})

async function load(): Promise<void> {
  tasks.value = await call<Array<{ id: string; status: string; speedBps?: number }>>('tasks:list', {})
}

const running = computed(() => tasks.value.filter((t) => t.status === 'running').length)
const failed = computed(() => tasks.value.filter((t) => t.status === 'failed').length)
const speed = computed(() => Object.values(speeds).reduce((s, v) => s + v, 0))

onMounted(async () => {
  void load()
  version.value = await call<string>('app:version')
  window.setInterval(() => void load(), 2000)
  subscribe('task:progress', (p) => {
    const ev = p as { taskId?: string; speedBps?: number }
    if (ev?.taskId && typeof ev.speedBps === 'number') speeds[ev.taskId] = ev.speedBps
  })
  subscribe('task:update', (p) => {
    const t = p as { id?: string; status?: string }
    if (t?.id && t.status && t.status !== 'running') delete speeds[t.id]
  })
})
</script>

<template>
  <div class="statusbar">
    <span class="sb-item">
      {{ store.currentBucket ? `当前：${store.currentAccount} / ${store.currentBucket}` : '未打开 Bucket（在左侧树中选择）' }}
    </span>
    <span class="sb-sep" />
    <span class="sb-item">
      任务
      <span class="sb-dot" :class="running > 0 ? 'ok' : 'idle'" :style="running > 0 ? '' : 'background: var(--c-border-strong)'" />
      <span style="color: var(--c-text)">{{ running }}</span>
      运行
      <template v-if="failed > 0">
        · <span class="sb-dot err" /> <span style="color: var(--c-danger); font-weight: 600">{{ failed }} 失败</span>
      </template>
      <template v-if="speed > 0"> · {{ fmtSpeed(speed) }}</template>
    </span>
    <div style="flex: 1" />
    <span class="sb-item sub">凭据 DPAPI 加密 · 直连厂商 API 无中转</span>
    <span class="sb-sep" />
    <span class="sb-item sub">云枢 CloudNexus v{{ version }}</span>
  </div>
</template>

<style scoped>
/* 状态栏基础样式收敛到全局 design tokens（global.css .statusbar） */
.sb-item.sub { color: var(--c-text-sub); }
</style>
