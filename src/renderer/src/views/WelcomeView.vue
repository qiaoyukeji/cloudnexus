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
  <div style="flex: 1; min-width: 0; display: flex; align-items: flex-start; justify-content: center; overflow: auto; padding: 40px 20px">
    <div style="width: 660px">
      <div style="display: flex; align-items: center; gap: 14px">
        <img src="/icon.png" style="width: 64px; height: 64px; border-radius: 14px" alt="logo" />
        <div>
          <div style="font-size: 20px; font-weight: 600">
            {{ APP_NAME }} <span class="u-muted">{{ APP_NAME_EN }}</span>
          </div>
          <div class="sub-text" style="margin-top: 2px">
            多云对象存储，一个入口管理 —— 凭据加密、本地直连、无中转
          </div>
        </div>
        <div class="u-flex-1" />
        <div class="sub-text" style="text-align: right">
          支持平台<br />{{ PLATFORM_LABEL }}
        </div>
      </div>

      <el-divider class="u-my-18" />

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px">
        <div v-for="f in features" :key="f.title" class="feature-card">
          <el-icon :size="18" style="color: var(--c-primary); margin-top: 2px"><component :is="f.icon" /></el-icon>
          <div>
            <div style="font-size: 13px; font-weight: 600">{{ f.title }}</div>
            <div class="sub-text" style="margin-top: 3px; line-height: 1.5">{{ f.desc }}</div>
          </div>
        </div>
      </div>

      <el-divider class="u-my-18" />

      <div style="display: flex; align-items: center; gap: 10px">
        <el-button type="primary" size="default" @click="start">进入总览</el-button>
        <span class="sub-text">版本信息与开源地址见左侧导航栏底部的「关于」</span>
        <div class="u-flex-1" />
        <a class="ext-link" @click="openExternal(REPO_URL)">GitHub ↗</a>
        <span style="margin: 0 6px">·</span>
        <a class="ext-link" @click="openExternal(GITEE_URL)">Gitee ↗</a>
      </div>

      <div
        style="display: flex; align-items: center; gap: 10px; margin-top: 8px; font-size: 11px"
        class="sub-text"
      >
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
.sub-text { color: var(--c-text-sub); font-size: 12px; }
</style>
