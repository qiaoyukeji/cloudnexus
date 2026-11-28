<script setup lang="ts">
import { store, applyTheme, enterWorkspace } from './store'
import { call } from './api'
import FilesView from './views/FilesView.vue'
import SyncView from './views/SyncView.vue'
import SettingsView from './views/SettingsView.vue'
import WelcomeView from './views/WelcomeView.vue'
import TaskPanel from './components/TaskPanel.vue'
import StatusBar from './components/StatusBar.vue'
import AboutDialog from './components/AboutDialog.vue'
import { Files, Refresh, Setting, InfoFilled, Sunny, Moon } from '@element-plus/icons-vue'

const tabs: Array<{ key: 'files' | 'sync' | 'settings'; label: string; icon: typeof Files }> = [
  { key: 'files', label: '文件管理', icon: Files },
  { key: 'sync', label: '同步任务', icon: Refresh },
  { key: 'settings', label: '设置', icon: Setting }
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
</script>

<template>
  <div class="app-shell">
    <!-- 左侧竖向导航栏：Logo + 视图切换 + 底部工具（对标 VS Code 活动条） -->
    <div class="nav-rail">
      <img src="/icon.png" class="rail-logo" alt="云枢" />
      <el-tooltip v-for="t in tabs" :key="t.key" :content="t.label" placement="right" :hide-after="0">
        <button
          class="rail-btn"
          :class="{ active: store.view === t.key }"
          @click="enterWorkspace(t.key)"
        >
          <el-icon :size="18"><component :is="t.icon" /></el-icon>
        </button>
      </el-tooltip>
      <div style="flex: 1" />
      <el-tooltip content="关于（版本 / 开源地址）" placement="right" :hide-after="0">
        <button class="rail-btn" :class="{ active: false }" @click="store.aboutOpen = true">
          <el-icon :size="18"><InfoFilled /></el-icon>
        </button>
      </el-tooltip>
      <el-tooltip content="亮色/暗色主题切换" placement="right" :hide-after="0">
        <button class="rail-btn" @click="toggleTheme">
          <el-icon :size="18"><component :is="store.theme === 'dark' ? Sunny : Moon" /></el-icon>
        </button>
      </el-tooltip>
    </div>

    <!-- 右侧主列：工作台 + 任务面板 + 状态栏 -->
    <div class="main-col">
      <div class="workbench">
        <WelcomeView v-if="store.view === 'welcome'" />
        <FilesView v-show="store.view === 'files'" />
        <SyncView v-if="store.view === 'sync'" style="flex: 1; min-width: 0" />
        <SettingsView v-if="store.view === 'settings'" style="flex: 1; min-width: 0" />
      </div>
      <TaskPanel v-if="store.view !== 'welcome'" />
      <StatusBar v-if="store.view !== 'welcome'" />
    </div>
    <AboutDialog v-model="store.aboutOpen" />
  </div>
</template>
