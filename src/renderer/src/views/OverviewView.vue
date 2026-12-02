// 介绍与总览：应用入口页 —— 品牌说明 + 实时指标 + 快速上手流程 + 厂商能力矩阵 + 安全说明
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import {
  Box, Collection, Files, Grid, Key, MagicStick, Refresh, Setting, Upload, WarningFilled
} from '@element-plus/icons-vue'
import { call } from '../api'
import {
  APP_NAME,
  APP_NAME_EN,
  COPYRIGHT_SHORT,
  PLATFORM_LABEL,
  PRIVACY_POLICY_URL,
  REPO_URL,
  GITEE_URL,
  enterWorkspace,
  openExternal,
  store
} from '../store'
import { VENDOR_LABELS, type AccountView, type BucketInfo, type SyncTaskView, type TransferTask } from '@shared/types'
import AccountModal from '../components/AccountModal.vue'

const accounts = ref<AccountView[]>([])
const bucketTotal = ref(0)
const syncTasks = ref<SyncTaskView[]>([])
const tasks = ref<TransferTask[]>([])
const loading = ref(false)
const accountOpen = ref(false)

const runningCount = computed(() => tasks.value.filter((t) => t.status === 'running').length)
const failedCount = computed(() => tasks.value.filter((t) => t.status === 'failed').length)
const enabledSyncCount = computed(() => syncTasks.value.filter((t) => t.enabled).length)

async function load(): Promise<void> {
  loading.value = true
  try {
    const list = await call<AccountView[]>('accounts:list')
    accounts.value = list
    // 各账号的 Bucket 列表并发拉取；单个账号失败不影响总览渲染
    const results = await Promise.allSettled(
      list.map((a) => call<BucketInfo[]>('buckets:list', { accountId: a.id }))
    )
    bucketTotal.value = results.reduce(
      (sum, r) => sum + (r.status === 'fulfilled' ? r.value.length : 0),
      0
    )
    syncTasks.value = await call<SyncTaskView[]>('sync:list')
    tasks.value = await call<TransferTask[]>('tasks:list', {})
  } catch (e) {
    // 总览是辅助页，拉取失败不打断使用
    console.warn('[overview] 概览数据加载失败：', e)
  } finally {
    loading.value = false
  }
}

/** 真实操作流程：新增账号 → 选 Bucket → 传文件 → 建同步 */
const flow = [
  { icon: Key, title: '添加存储账号', desc: '填写厂商密钥。凭据经 Windows DPAPI 加密落盘，本机可随时编辑查看、也可导出为口令加密包迁移到新设备。', action: 'add-account', cta: '立即添加' },
  { icon: Box, title: '选择 Bucket 空间', desc: '左侧账号树展开空间，点击即可浏览。列表 / 网格双视图，支持面包屑逐级下钻与深目录继续进入。', action: 'go-files', cta: '前往文件管理' },
  { icon: Upload, title: '上传与下载', desc: '固定主按钮栏常驻上传、上传文件夹、下载所选、下载目录；也支持直接把文件拖进窗口上传，冲突策略可选覆盖 / 跳过 / 重命名。', action: 'go-files', cta: '前往文件管理' },
  { icon: Refresh, title: '配置同步任务', desc: '选择本地目录与云端前缀，设定上传 / 下载 / 双向三种模式，支持定时周期与文件监听触发，冲突自动留副本。', action: 'go-sync', cta: '前往同步任务' }
]

function runFlow(action: string): void {
  if (action === 'add-account') accountOpen.value = true
  else if (action === 'go-sync') void enterWorkspace('sync')
  else void enterWorkspace('files')
}

type CapState = 'yes' | 'no' | 'limit'
interface CapRow {
  label: string
  values: Array<{ state: CapState; text: string }>
}
interface VendorCap {
  vendor: keyof typeof VENDOR_LABELS
  dot: string
}

/**
 * 能力矩阵：行 = 能力，列 = 厂商。
 * 数据直接对应各驱动 caps 声明与已验证的实现路径，
 * 「受限」表示功能可用但走的是兼容路径（如循环删除）而非厂商原生批量接口。
 */
const capVendors: VendorCap[] = [
  { vendor: 'oss', dot: '#ff6a00' },
  { vendor: 'cos', dot: '#0052d9' },
  { vendor: 'kodo', dot: '#00aaff' },
  { vendor: 'upyun', dot: '#0a9b5b' }
]

const capRows: CapRow[] = [
  {
    label: '分片上传 / 断点续传',
    values: [
      { state: 'yes', text: '原生' },
      { state: 'yes', text: '原生' },
      { state: 'yes', text: '分片 v2' },
      { state: 'yes', text: '原生多段' }
    ]
  },
  {
    label: 'Range 断点下载',
    values: [
      { state: 'yes', text: '支持' },
      { state: 'yes', text: '支持' },
      { state: 'yes', text: '支持' },
      { state: 'yes', text: '支持' }
    ]
  },
  {
    label: '批量删除',
    values: [
      { state: 'yes', text: '原生批量' },
      { state: 'yes', text: '原生批量' },
      { state: 'limit', text: '循环删除' },
      { state: 'limit', text: '循环删除' }
    ]
  },
  {
    label: '归档恢复',
    values: [
      { state: 'yes', text: '支持' },
      { state: 'yes', text: '支持' },
      { state: 'yes', text: '支持' },
      { state: 'no', text: '无归档类型' }
    ]
  },
  {
    label: '分片碎片清理',
    values: [
      { state: 'yes', text: '支持' },
      { state: 'yes', text: '支持' },
      { state: 'no', text: '未开放接口' },
      { state: 'yes', text: '支持' }
    ]
  },
  {
    label: '临时外链有效期',
    values: [
      { state: 'limit', text: '≤ 7 天' },
      { state: 'limit', text: '按厂商上限' },
      { state: 'limit', text: '≤ 30 天' },
      { state: 'limit', text: '≤ 7 天' }
    ]
  },
  {
    label: 'Bucket 统计',
    values: [
      { state: 'yes', text: '容量 + 对象数' },
      { state: 'limit', text: '走云监控' },
      { state: 'no', text: '不支持' },
      { state: 'limit', text: '仅容量' }
    ]
  }
]

function capClass(state: CapState): string {
  return state === 'yes' ? 'caps-yes' : state === 'limit' ? 'caps-limit' : 'caps-no'
}

onMounted(() => void load())
</script>

<template>
  <div class="page overview-page">
    <div class="page-inner">
      <!-- 品牌区：玻璃拟态 + 冷色光晕 + 轨道装饰 + 错落入场 -->
      <section class="hero glass-card shimmer rise-in">
        <div class="hero-orbit" aria-hidden="true">
          <span class="orbit-ring ring-a" />
          <span class="orbit-ring ring-b" />
          <span class="orbit-dot" />
        </div>
        <img src="/icon.png" class="hero-logo" alt="云枢" />
        <div class="hero-text relative z-10">
          <div class="hero-title text-glow">
            {{ APP_NAME }} <span class="hero-en">{{ APP_NAME_EN }}</span>
          </div>
          <div class="page-desc">
            多云对象存储，一个入口管理 —— 阿里云 OSS / 腾讯云 COS / 七牛云 Kodo / 又拍云，
            凭据本机加密、请求直连厂商 API、零中转。
          </div>
          <div class="hero-tags">
            <span class="hero-tag">DPAPI 加密</span>
            <span class="hero-tag">直连无中转</span>
            <span class="hero-tag">四厂商原生驱动</span>
          </div>
        </div>
        <div class="hero-ops relative z-10">
          <el-button type="primary" :icon="Key" @click="accountOpen = true">添加存储账号</el-button>
          <el-button :icon="Files" @click="enterWorkspace('files')">进入文件管理</el-button>
        </div>
      </section>

      <!-- 实时指标条：玻璃拟态 + 错落入场 -->
      <section class="page-section">
        <div class="metric-strip glass-card rise-stagger">
          <div class="metric" style="--i: 0">
            <div class="metric-ico"><el-icon :size="14"><Key /></el-icon></div>
            <div class="metric-body">
              <div class="metric-val">{{ accounts.length }}</div>
              <div class="metric-lbl">存储账号</div>
            </div>
          </div>
          <div class="metric" style="--i: 1">
            <div class="metric-ico ok"><el-icon :size="14"><Box /></el-icon></div>
            <div class="metric-body">
              <div class="metric-val">{{ bucketTotal }}</div>
              <div class="metric-lbl">Bucket 空间</div>
            </div>
          </div>
          <div class="metric" style="--i: 2">
            <div class="metric-ico"><el-icon :size="14"><Refresh /></el-icon></div>
            <div class="metric-body">
              <div class="metric-val">{{ syncTasks.length }}</div>
              <div class="metric-lbl">同步任务（启用 {{ enabledSyncCount }}）</div>
            </div>
          </div>
          <div class="metric" style="--i: 3">
            <div class="metric-ico" :class="runningCount ? 'ok' : ''"><el-icon :size="14"><Upload /></el-icon></div>
            <div class="metric-body">
              <div class="metric-val">{{ runningCount }}</div>
              <div class="metric-lbl">传输中任务</div>
            </div>
          </div>
          <div class="metric" style="--i: 4">
            <div class="metric-ico" :class="failedCount ? 'danger' : ''"><el-icon :size="14"><WarningFilled /></el-icon></div>
            <div class="metric-body">
              <div class="metric-val">{{ failedCount }}</div>
              <div class="metric-lbl">失败任务</div>
            </div>
          </div>
        </div>
        <div v-if="!accounts.length && !loading" class="note-bar info" style="margin-top: 12px">
          <el-icon><MagicStick /></el-icon>
          <span>还没有配置存储账号。点击右上角「添加存储账号」，填入厂商的 AccessKey / SecretKey 即可开始使用。</span>
        </div>
      </section>

      <div class="overview-grid">
        <!-- 快速上手 -->
        <section class="card glass-card overview-flow rise-in" style="animation-delay: 260ms">
          <div class="card-hd">
            <span class="card-title">快速上手</span>
            <span class="sub-text">按真实操作链路，四步完成接入</span>
          </div>
          <div class="card-body">
            <div class="flow-list">
              <div v-for="(s, i) in flow" :key="s.title" class="flow-step">
                <div class="flow-num">{{ i + 1 }}</div>
                <div class="u-flex-1">
                  <div class="flow-title">{{ s.title }}</div>
                  <div class="flow-desc">{{ s.desc }}</div>
                </div>
                <el-button size="small" text type="primary" @click="runFlow(s.action)">{{ s.cta }}</el-button>
              </div>
            </div>
          </div>
        </section>

        <!-- 能力矩阵 -->
        <section class="card glass-card overview-caps rise-in" style="animation-delay: 340ms">
          <div class="card-hd">
            <span class="card-title">厂商能力矩阵</span>
            <span class="sub-text">差异项已按驱动实际能力标注</span>
          </div>
          <div class="card-body">
            <div class="caps-matrix">
              <div class="caps-row caps-head-row">
                <div class="caps-cell head">能力</div>
                <div v-for="c in capVendors" :key="c.vendor" class="caps-cell head">
                  <span class="caps-dot" :style="{ background: c.dot }" />
                  {{ VENDOR_LABELS[c.vendor] }}
                </div>
              </div>
              <div v-for="row in capRows" :key="row.label" class="caps-row">
                <div class="caps-cell caps-label">{{ row.label }}</div>
                <div v-for="(v, i) in row.values" :key="i" class="caps-cell">
                  <span :class="capClass(v.state)">{{ v.text }}</span>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>

      <!-- 安全与设计说明 -->
      <section class="page-section">
        <div class="note-bar">
          <el-icon><Key /></el-icon>
          <span>
            安全说明：所有请求直连厂商存储 API，无中转服务；凭据经 Windows DPAPI（CurrentUser）加密落盘，
            明文只驻留进程内存、不写日志，日志中的 AK / SK / 口令 / Token 自动脱敏；同步删除的本地文件默认暂存回收站，可手动还原。
          </span>
        </div>
        <div class="note-bar info" style="margin-top: 8px">
          <el-icon><Grid /></el-icon>
          <span>
            界面说明：左侧导航可展开为带文字与分组的面板；文件管理的固定主按钮栏只放高频操作，
            碎片清理、Bucket 统计等低频功能收在「更多操作」里，避免一行挤满按钮。
          </span>
        </div>
        <div class="overview-foot">
          <span class="sub-text">{{ APP_NAME }} CloudNexus v{{ store.version }} · {{ PLATFORM_LABEL }} · {{ COPYRIGHT_SHORT }}</span>
          <div class="u-flex-1" />
          <el-button size="small" text :icon="Setting" @click="enterWorkspace('settings')">偏好设置</el-button>
          <el-button size="small" text :icon="Collection" @click="openExternal(REPO_URL)">GitHub ↗</el-button>
          <el-button size="small" text :icon="Collection" @click="openExternal(GITEE_URL)">Gitee ↗</el-button>
          <el-button size="small" text :icon="Collection" @click="openExternal(PRIVACY_POLICY_URL)">隐私政策 ↗</el-button>
        </div>
      </section>
    </div>

    <AccountModal v-model="accountOpen" :account="null" @saved="load" />
  </div>
</template>

<style scoped>
.overview-page { padding-top: var(--sp-6); }

/* 品牌区：玻璃拟态容器由 .glass-card 提供，此处只做布局与轨道装饰 */
.hero {
  display: flex;
  align-items: center;
  gap: var(--sp-4);
  padding: var(--sp-4) var(--sp-5);
  margin-bottom: var(--sp-4);
  overflow: hidden;
  position: relative;
}
/* 右侧轨道环：低透明度冷色装饰，不抢文字注意力 */
.hero-orbit {
  position: absolute;
  right: 190px;
  top: 50%;
  width: 168px;
  height: 168px;
  transform: translateY(-50%);
  pointer-events: none;
  opacity: 0.5;
}
.orbit-ring {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  border: 1px solid rgb(34 211 238 / 0.22);
}
.orbit-ring.ring-b {
  inset: 26px;
  border-color: rgb(167 139 250 / 0.2);
  animation: orbit-spin 24s linear infinite;
}
.hero-orbit .orbit-dot {
  position: absolute;
  top: -3px;
  left: calc(50% - 3px);
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: rgb(34 211 238);
  box-shadow: 0 0 12px rgb(34 211 238 / 0.9);
  transform-origin: 3px 87px;
  animation: orbit-spin 16s linear infinite;
}
@keyframes orbit-spin { to { transform: rotate(360deg); } }

.hero-tags { display: flex; gap: 6px; margin-top: 9px; flex-wrap: wrap; }
.hero-tag {
  font-size: 10px;
  letter-spacing: 0.02em;
  color: var(--c-primary);
  padding: 2px 8px;
  border-radius: 999px;
  background: rgb(79 116 196 / 0.1);
  border: 1px solid rgb(79 116 196 / 0.18);
}
.hero-logo {
  width: 44px;
  height: 44px;
  flex: 0 0 44px;
  border-radius: 12px;
  box-shadow: 0 6px 22px -8px rgb(79 116 196 / 0.55);
  position: relative;
  z-index: 1;
}
.hero-text { flex: 1; min-width: 0; }
.hero-title {
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.01em;
  display: flex;
  align-items: baseline;
  gap: var(--sp-2);
}
/* 英文副标题：脱离父级渐变文字，单独用静态色 */
.hero-en {
  font-size: 13px;
  font-weight: 400;
  letter-spacing: 0.02em;
  background: none;
  -webkit-text-fill-color: var(--c-text-sub);
  color: var(--c-text-sub);
}
.hero-ops { display: flex; gap: var(--sp-2); flex-shrink: 0; }

/* 两栏：快速上手 + 能力矩阵 */
.overview-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr);
  gap: var(--sp-4);
  margin-bottom: var(--sp-5);
  align-items: start;
}
.overview-flow .card-body { padding: var(--sp-3) var(--sp-4) var(--sp-4); }
.overview-caps .card-body { padding: var(--sp-3) var(--sp-4) var(--sp-4); }

.overview-foot {
  display: flex;
  align-items: center;
  gap: var(--sp-2);
  margin-top: var(--sp-4);
}

@media (max-width: 1080px) {
  .overview-grid { grid-template-columns: minmax(0, 1fr); }
}
</style>
