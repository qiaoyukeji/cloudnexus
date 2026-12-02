// 首次启动功能导览页（需求：进入后第一个板块为功能介绍，让新用户了解功能与支持平台）
<script setup lang="ts">
import { Cpu, FolderChecked, Lock, Refresh, Sort, UploadFilled } from '@element-plus/icons-vue'
import {
  APP_NAME,
  APP_NAME_EN,
  COPYRIGHT_SHORT,
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO,
  PLATFORM_LABEL,
  PRIVACY_POLICY_URL,
  REPO_URL,
  GITEE_URL,
  enterWorkspace,
  openExternal,
  store
} from '../store'
import { call } from '../api'

const features = [
  { icon: FolderChecked, title: '多云文件管理', desc: '阿里云 OSS / 腾讯云 COS / 七牛 Kodo / 又拍云，统一浏览、上传下载、复制移动、批量外链' },
  { icon: UploadFilled, title: '分片断点续传', desc: '大文件分片上传、任务持久化，客户端重启后未完成任务自动续传' },
  { icon: Refresh, title: '本地目录同步', desc: '上传 / 下载 / 双向三种模式，快照三方对比，冲突自动留副本，软删除回收站' },
  { icon: Sort, title: '定时与监听触发', desc: '定时周期同步（错期补跑）+ 文件监听自动同步（防抖 + 事件风暴降级保护）' },
  { icon: Cpu, title: '批量运维', desc: '碎片清理、Bucket 统计、归档恢复、临时外链、预览（图片 / 文本）' },
  { icon: Lock, title: '安全', desc: '凭据 Windows DPAPI 加密落盘，日志脱敏，所有请求直连厂商 API、无中转' }
]

async function start(): Promise<void> {
  await enterWorkspace('overview')
}
</script>

<template>
  <div class="welcome-page">
    <div class="welcome-inner">
      <!-- 品牌头：玻璃拟态 + 光晕 logo + 渐隐分隔 -->
      <header class="welcome-head glass-card shimmer rise-in">
        <div class="welcome-logo-wrap">
          <img src="/icon.png" class="welcome-logo" alt="logo" />
        </div>
        <div class="u-flex-1">
          <div class="welcome-title text-glow">
            {{ APP_NAME }} <span class="welcome-en">{{ APP_NAME_EN }}</span>
          </div>
          <div class="sub-text" style="margin-top: 4px">
            多云对象存储，一个入口管理 —— 凭据加密、本地直连、无中转
          </div>
        </div>
        <div class="welcome-platform">
          <span class="pulse-dot" style="color: var(--c-success); display: inline-block; width: 6px; height: 6px; border-radius: 999px; background: currentColor; margin-right: 6px" />
          支持平台<br /><b>{{ PLATFORM_LABEL }}</b>
        </div>
      </header>

      <!-- 能力卡：错落入场 + 悬浮提亮 -->
      <div class="welcome-grid rise-stagger">
        <div
          v-for="(f, i) in features"
          :key="f.title"
          class="feature-card glass-card"
          :style="{ '--i': i }"
        >
          <div class="feature-ico"><el-icon :size="19"><component :is="f.icon" /></el-icon></div>
          <div>
            <div class="feature-title">{{ f.title }}</div>
            <div class="sub-text feature-desc">{{ f.desc }}</div>
          </div>
        </div>
      </div>

      <!-- 进入操作区 -->
      <footer class="welcome-foot rise-in" style="animation-delay: 380ms">
        <el-button type="primary" size="default" @click="start">进入总览 →</el-button>
        <span class="sub-text">版本信息与开源地址见左侧导航栏底部的「关于」</span>
        <div class="u-flex-1" />
        <a class="ext-link" @click="openExternal(REPO_URL)">GitHub ↗</a>
        <span style="margin: 0 6px">·</span>
        <a class="ext-link" @click="openExternal(GITEE_URL)">Gitee ↗</a>
      </footer>

      <div class="welcome-legal sub-text">
        <span>{{ COPYRIGHT_SHORT }}</span>
        <span style="margin: 0 6px">·</span>
        <span>问题反馈：</span>
        <a class="ext-link" @click="openExternal(FEEDBACK_MAILTO)">{{ FEEDBACK_EMAIL }}</a>
        <span style="margin: 0 6px">·</span>
        <span>隐私政策：</span>
        <a class="ext-link" @click="openExternal(PRIVACY_POLICY_URL)">查看 ↗</a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.welcome-page {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  overflow: auto;
  padding: 44px 24px 48px;
}
.welcome-inner { width: 700px; max-width: 100%; }

.welcome-head {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 20px 22px;
  margin-bottom: 24px;
}
.welcome-logo-wrap {
  position: relative;
  flex: 0 0 68px;
  width: 68px;
  height: 68px;
  border-radius: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: radial-gradient(circle at 30% 25%, rgb(34 211 238 / 0.16), transparent 62%);
  box-shadow: 0 0 0 1px rgb(79 116 196 / 0.18);
}
.welcome-logo {
  width: 60px;
  height: 60px;
  border-radius: 15px;
  box-shadow: 0 8px 26px -10px rgb(79 116 196 / 0.6);
}
.welcome-title { font-size: 22px; font-weight: 650; letter-spacing: -0.01em; }
.welcome-en {
  font-size: 14px;
  font-weight: 400;
  background: none;
  -webkit-text-fill-color: var(--c-text-sub);
  color: var(--c-text-sub);
}
.welcome-platform {
  text-align: right;
  font-size: 11px;
  line-height: 1.6;
  color: var(--c-text-sub);
  white-space: nowrap;
}
.welcome-platform b { color: var(--c-text); font-weight: 600; }

.welcome-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-bottom: 26px;
}
.feature-card {
  display: flex;
  gap: 12px;
  padding: 14px 16px;
  cursor: default;
}
.feature-card:hover { transform: translateY(-3px); }
.feature-ico {
  flex: 0 0 34px;
  width: 34px;
  height: 34px;
  border-radius: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--c-primary);
  background: linear-gradient(140deg, rgb(79 116 196 / 0.16), rgb(34 211 238 / 0.1));
  border: 1px solid rgb(79 116 196 / 0.18);
}
.feature-title { font-size: 13px; font-weight: 600; }
.feature-desc { margin-top: 4px; line-height: 1.5; }

.welcome-foot { display: flex; align-items: center; gap: 12px; }
.welcome-legal { display: flex; align-items: center; gap: 2px; margin-top: 14px; font-size: 11px; }
.sub-text { color: var(--c-text-sub); font-size: 12px; }

@media (max-width: 780px) {
  .welcome-grid { grid-template-columns: 1fr; }
}
</style>
