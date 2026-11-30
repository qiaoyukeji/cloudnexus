// 关于对话框（参照开源软件惯例：logo、名称、版本、开源地址、第三方组件、许可）
<script setup lang="ts">
import { computed } from 'vue'
import { ElMessage } from 'element-plus'
import {
  APP_NAME,
  APP_NAME_EN,
  COPYRIGHT,
  FEEDBACK_EMAIL,
  FEEDBACK_MAILTO,
  LICENSE_NAME,
  MIN_WINDOWS_LABEL,
  PRIVACY_POLICY_URL,
  REPO_URL,
  GITEE_URL,
  SUPPORT_URL,
  openExternal,
  store
} from '../store'

const props = defineProps<{ modelValue: boolean }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void }>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

/** 复制反馈邮箱到剪贴板 */
async function copyFeedbackEmail(): Promise<void> {
  try {
    await navigator.clipboard.writeText(FEEDBACK_EMAIL)
    ElMessage.success('反馈邮箱已复制')
  } catch {
    ElMessage.error('复制失败，请手动选中邮箱复制')
  }
}
</script>

<template>
  <el-dialog v-model="visible" title="关于" width="520px">
    <div style="display: flex; gap: 16px; align-items: flex-start">
      <img src="/icon.png" style="width: 72px; height: 72px; border-radius: 14px" alt="logo" />
      <div class="u-flex-1">
        <div style="font-size: 16px; font-weight: 600">{{ APP_NAME }} <span class="u-muted">{{ APP_NAME_EN }}</span></div>
        <div class="sub-text" style="margin-top: 4px">
          多云对象存储聚合管理客户端 —— 统一管理阿里云 OSS、腾讯云 COS、七牛 Kodo、又拍云：
          文件浏览、分片断点续传、本地目录双向同步、批量运维。本地直连厂商 API，无中转服务。
        </div>
        <div style="margin-top: 8px; font-size: 12px">
          版本 <strong>v{{ store.version }}</strong>
          <el-tag size="small" type="info" class="u-ml-8">开源 · {{ LICENSE_NAME }} 协议</el-tag>
          <el-tag size="small" type="info" style="margin-left: 4px">{{ MIN_WINDOWS_LABEL }} · x64</el-tag>
        </div>
        <div style="margin-top: 10px; font-size: 12px">
          开源地址：
          <a class="ext-link" @click="openExternal(REPO_URL)">GitHub ↗</a>
          <span style="margin: 0 6px">·</span>
          <a class="ext-link" @click="openExternal(GITEE_URL)">Gitee ↗</a>
          <span style="margin: 0 6px">·</span>
          <span class="sub-text">双托管，内容一致</span>
        </div>
        <div style="margin-top: 8px; font-size: 12px">
          问题反馈：
          <a class="ext-link" @click="openExternal(FEEDBACK_MAILTO)">{{ FEEDBACK_EMAIL }}</a>
          <el-button size="small" text @click="copyFeedbackEmail">复制</el-button>
          <span style="margin: 0 6px">·</span>
          <a class="ext-link" @click="openExternal(SUPPORT_URL)">问题反馈页 ↗</a>
        </div>
        <div style="margin-top: 8px; font-size: 12px">
          隐私政策：
          <a class="ext-link" @click="openExternal(PRIVACY_POLICY_URL)">查看隐私政策 ↗</a>
        </div>
        <div class="sub-text" style="margin-top: 10px; line-height: 1.6">
          第三方组件：Electron · Vue 3 · Element Plus · TypeScript · ali-oss · cos-nodejs-sdk-v5 ·
          @aws-sdk/client-s3 · chokidar · node:sqlite<br />
          许可：{{ LICENSE_NAME }} 协议（开源，可自由使用、修改与再分发）<br />
          {{ COPYRIGHT }}<br />
          分发渠道：{{ store.runtime.isStorePackage ? 'Microsoft Store' : '独立分发版' }}
        </div>
      </div>
    </div>
    <template #footer>
      <el-button type="primary" @click="visible = false">关闭</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; }
</style>
