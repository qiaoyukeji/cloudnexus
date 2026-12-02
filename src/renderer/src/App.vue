<script setup lang="ts">
import { onMounted, onUnmounted } from 'vue'
import type { Component } from 'vue'
import { store, applyTheme, enterWorkspace } from './store'
import { call, subscribe } from './api'
import OverviewView from './views/OverviewView.vue'
import FilesView from './views/FilesView.vue'
import SyncView from './views/SyncView.vue'
import SettingsView from './views/SettingsView.vue'
import WelcomeView from './views/WelcomeView.vue'
import TaskPanel from './components/TaskPanel.vue'
import StatusBar from './components/StatusBar.vue'
import AboutDialog from './components/AboutDialog.vue'
import {
  Files, Refresh, Setting, InfoFilled, Sunny, Moon, DataBoard, Fold, Expand
} from '@element-plus/icons-vue'
import type { ViewKey } from './store'

interface NavItem {
  key: ViewKey
  label: string
  icon: Component
}

/**
 * 导航分组：「总览」置于「工作区」与「系统」之上，
 * 介绍与总览是入口页，文件管理 / 同步 / 设置是日常操作区。
 */
const groups: Array<{ label: string; items: NavItem[] }> = [
  { label: '总览', items: [{ key: 'overview', label: '介绍与总览', icon: DataBoard }] },
  {
    label: '工作区',
    items: [
      { key: 'files', label: '文件管理', icon: Files },
      { key: 'sync', label: '同步任务', icon: Refresh }
    ]
  },
  { label: '系统', items: [{ key: 'settings', label: '设置', icon: Setting }] }
]

async function toggleTheme(): Promise<void> {
  const next = store.theme === 'dark' ? 'light' : 'dark'
  try {
    const s = await call<typeof store.settings>('settings:set', { theme: next })
    store.settings = s
    applyTheme(s.theme)
  } catch {
    applyTheme(next)
  }
}

// 托盘菜单「关于」→ 打开关于对话框（托盘常驻时主窗口可能处于隐藏状态）
let offTrayAbout: (() => void) | null = null
onMounted(() => {
  offTrayAbout = subscribe('app:tray-about', () => {
    store.aboutOpen = true
  })
})
onUnmounted(() => {
  offTrayAbout?.()
  offTrayAbout = null
})
</script>

<template>
  <div class="app-shell tech-canvas">
    <!-- 左侧导航栏：可展开为带文字与分组的面板（收起时仅图标） -->
    <nav class="nav-rail" :class="{ expanded: store.navExpanded }">
      <div class="rail-top">
        <img src="/icon.png" class="rail-logo" alt="云枢" />
        <span class="rail-brand">云枢</span>
      </div>

      <div class="rail-scroll">
        <div v-for="g in groups" :key="g.label" class="rail-group">
          <div class="rail-group-label">{{ g.label }}</div>
          <el-tooltip
            v-for="t in g.items"
            :key="t.key"
            :content="t.label"
            placement="right"
            :disabled="store.navExpanded"
            :hide-after="0"
          >
            <button
              class="rail-btn"
              :class="{ active: store.view === t.key }"
              :aria-label="t.label"
              @click="enterWorkspace(t.key)"
            >
              <span class="rail-icon"><el-icon :size="17"><component :is="t.icon" /></el-icon></span>
              <span class="rail-label">{{ t.label }}</span>
            </button>
          </el-tooltip>
        </div>
      </div>

      <div class="rail-bottom">
        <el-tooltip content="亮色 / 暗色主题" placement="right" :disabled="store.navExpanded" :hide-after="0">
          <button class="rail-btn" :aria-label="store.theme === 'dark' ? '切换到亮色主题' : '切换到暗色主题'" @click="toggleTheme">
            <span class="rail-icon"><el-icon :size="17"><component :is="store.theme === 'dark' ? Sunny : Moon" /></el-icon></span>
            <span class="rail-label">{{ store.theme === 'dark' ? '亮色主题' : '暗色主题' }}</span>
          </button>
        </el-tooltip>
        <el-tooltip content="关于（版本 / 开源地址）" placement="right" :disabled="store.navExpanded" :hide-after="0">
          <button class="rail-btn" aria-label="关于" @click="store.aboutOpen = true">
            <span class="rail-icon"><el-icon :size="17"><InfoFilled /></el-icon></span>
            <span class="rail-label">关于</span>
          </button>
        </el-tooltip>
        <el-tooltip :content="store.navExpanded ? '收起导航栏' : '展开导航栏'" placement="right" :hide-after="0">
          <button class="rail-btn rail-toggle" :aria-label="store.navExpanded ? '收起导航栏' : '展开导航栏'" @click="store.navExpanded = !store.navExpanded">
            <span class="rail-icon"><el-icon :size="16"><component :is="store.navExpanded ? Fold : Expand" /></el-icon></span>
            <span class="rail-label">收起导航</span>
          </button>
        </el-tooltip>
      </div>
    </nav>

    <!-- 右侧主列：工作台 + 任务面板 + 状态栏 -->
    <div class="main-col">
      <div class="workbench">
        <WelcomeView v-if="store.view === 'welcome'" />
        <FilesView v-show="store.view === 'files'" />
        <Transition name="view-fade" mode="out-in">
          <OverviewView v-if="store.view === 'overview'" />
          <SyncView v-else-if="store.view === 'sync'" />
          <SettingsView v-else-if="store.view === 'settings'" />
        </Transition>
      </div>
      <TaskPanel v-if="store.view !== 'welcome'" />
      <StatusBar v-if="store.view !== 'welcome'" />
    </div>
    <AboutDialog v-model="store.aboutOpen" />
  </div>
</template>
