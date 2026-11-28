// 账号新增/编辑弹窗：按厂商字段切换 + 明文密钥可见 + 官方密钥页直达链接
<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { ElMessage } from 'element-plus'
import { Link as LinkIcon, View, Hide } from '@element-plus/icons-vue'
import { call } from '../api'
import { KEY_URLS, openExternal } from '../store'
import { VENDOR_LABELS, type AccountCredentials, type AccountView, type VendorId } from '@shared/types'

const props = defineProps<{ modelValue: boolean; account: AccountView | null }>()
const emit = defineEmits<{ (e: 'update:modelValue', v: boolean): void; (e: 'saved'): void }>()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

const form = reactive({
  name: '',
  vendor: 'oss' as VendorId,
  label: '',
  urlTemplate: '',
  accessKeyId: '',
  accessKeySecret: '',
  region: '',
  secretId: '',
  secretKey: '',
  ak: '',
  sk: '',
  operator: '',
  password: '',
  bucketName: ''
})

const formRef = ref()
/** 明文显示全部密钥（默认关闭，避免肩窥） */
const showSecrets = ref(false)
/** 正在读取已保存的凭据 */
const loadingCreds = ref(false)

const rules = {
  name: [{ required: true, message: '请输入名称', trigger: 'blur' }],
  accessKeyId: [{ required: true, message: '必填', trigger: 'blur' }],
  accessKeySecret: [{ required: true, message: '必填', trigger: 'blur' }],
  region: [{ required: true, message: '必填（如 cn-hangzhou）', trigger: 'blur' }],
  secretId: [{ required: true, message: '必填', trigger: 'blur' }],
  secretKey: [{ required: true, message: '必填', trigger: 'blur' }],
  ak: [{ required: true, message: '必填', trigger: 'blur' }],
  sk: [{ required: true, message: '必填', trigger: 'blur' }],
  operator: [{ required: true, message: '必填（主通道操作员）', trigger: 'blur' }],
  password: [{ required: true, message: '必填（主通道操作员密码）', trigger: 'blur' }]
}

/** 厂商徽标配色 */
const VENDOR_TONE: Record<VendorId, string> = {
  oss: '#ff6a00',
  cos: '#00a4ff',
  kodo: '#00aaff',
  upyun: '#00b3ff'
}

watch(
  () => props.modelValue,
  (open) => {
    if (open) {
      const a = props.account
      form.name = a?.name ?? ''
      form.vendor = a?.vendor ?? 'oss'
      form.label = a?.label ?? ''
      form.urlTemplate = a?.urlTemplate ?? ''
      form.bucketName = (a as unknown as { bucketName?: string })?.bucketName ?? ''
      form.accessKeyId = ''
      form.accessKeySecret = ''
      form.region = ''
      form.secretId = ''
      form.secretKey = ''
      form.ak = ''
      form.sk = ''
      form.operator = ''
      form.password = ''
      showSecrets.value = false
      // 编辑态：回填已保存的凭据，否则用户永远看不到自己保存的密钥
      if (a) void loadExistingCreds(a.id)
    }
  }
)

/** 从主进程取回明文凭据（仅内存，不落盘、不写日志） */
async function loadExistingCreds(id: string): Promise<void> {
  loadingCreds.value = true
  try {
    const c = await call<AccountCredentials>('accounts:reveal', { id })
    form.accessKeyId = c.accessKeyId ?? ''
    form.accessKeySecret = c.accessKeySecret ?? ''
    form.region = c.region ?? ''
    form.secretId = c.secretId ?? ''
    form.secretKey = c.secretKey ?? ''
    form.ak = c.ak ?? ''
    form.sk = c.sk ?? ''
    form.operator = c.operator ?? ''
    form.password = c.password ?? ''
    form.bucketName = c.bucketName ?? ''
  } catch (e) {
    ElMessage.error(`读取已保存凭据失败：${(e as Error).message}`)
  } finally {
    loadingCreds.value = false
  }
}

function creds(): Record<string, string> {
  switch (form.vendor) {
    case 'oss':
      return { accessKeyId: form.accessKeyId, accessKeySecret: form.accessKeySecret, region: form.region }
    case 'cos':
      return { secretId: form.secretId, secretKey: form.secretKey, region: form.region }
    case 'kodo':
      return { ak: form.ak, sk: form.sk }
    default:
      return {
        accessKeyId: form.accessKeyId,
        accessKeySecret: form.accessKeySecret,
        operator: form.operator,
        password: form.password,
        bucketName: form.bucketName
      }
  }
}

async function save(): Promise<void> {
  await formRef.value?.validate()
  try {
    if (props.account) {
      await call('accounts:update', {
        id: props.account.id,
        patch: { name: form.name, label: form.label, urlTemplate: form.urlTemplate, credentials: { vendor: form.vendor, ...creds() } }
      })
      ElMessage.success('账号已更新')
    } else {
      await call('accounts:create', {
        name: form.name,
        vendor: form.vendor,
        label: form.label,
        urlTemplate: form.urlTemplate,
        credentials: { vendor: form.vendor, ...creds() }
      })
      ElMessage.success('账号已创建')
    }
    visible.value = false
    emit('saved')
  } catch (e) {
    ElMessage.error((e as Error).message)
  }
}

async function test(): Promise<void> {
  await formRef.value?.validate()
  try {
    const list = await call<Array<{ name: string }>>('accounts:test', {
      credentials: { vendor: form.vendor, ...creds() }
    })
    ElMessage.success(`连接成功，发现 ${list.length} 个 Bucket`)
  } catch (e) {
    ElMessage.error(`连接失败：${(e as Error).message}`)
  }
}
</script>

<template>
  <el-dialog v-model="visible" :title="account ? '编辑账号' : '新增账号'" width="640px" class="acct-dialog">
    <el-form ref="formRef" :model="form" :rules="rules" label-width="118px" size="small" class="acct-form">
      <!-- 基本信息 -->
      <section class="card">
        <header class="card-hd">
          <span class="card-title">基本信息</span>
          <span class="vendor-badge" :style="{ '--tone': VENDOR_TONE[form.vendor] }">
            {{ VENDOR_LABELS[form.vendor] }}
          </span>
        </header>
        <el-form-item label="厂商">
          <el-select v-model="form.vendor" :disabled="!!account" style="width: 100%">
            <el-option v-for="(label, v) in VENDOR_LABELS" :key="v" :value="v" :label="label" />
          </el-select>
        </el-form-item>
        <el-form-item label="账号名称" prop="name">
          <el-input v-model="form.name" placeholder="如：生产环境主账号" />
        </el-form-item>
        <el-form-item label="分组标签">
          <el-input v-model="form.label" placeholder="素材 / 文档 / 备份" />
        </el-form-item>
        <el-form-item label="外链域名模板">
          <el-input v-model="form.urlTemplate" placeholder="https://cdn.example.com/{key}" />
          <div class="sub-text">公有桶直链模板，设置后临时外链优先按模板生成（不签名）</div>
        </el-form-item>
      </section>

      <!-- 访问凭据 -->
      <section class="card" v-loading="loadingCreds">
        <header class="card-hd">
          <span class="card-title">访问凭据</span>
          <el-switch v-model="showSecrets" size="small" inline-prompt active-text="明文" inactive-text="隐藏" />
        </header>

        <template v-if="form.vendor === 'oss'">
          <el-form-item label="AccessKeyId" prop="accessKeyId">
            <el-input v-model="form.accessKeyId" placeholder="LTAI..." />
          </el-form-item>
          <el-form-item label="AccessKeySecret" prop="accessKeySecret">
            <el-input v-model="form.accessKeySecret" :type="showSecrets ? 'text' : 'password'" placeholder="请输入 AccessKeySecret">
              <template #suffix>
                <el-icon class="eye-toggle" @click="showSecrets = !showSecrets">
                  <Hide v-if="showSecrets" />
                  <View v-else />
                </el-icon>
              </template>
            </el-input>
          </el-form-item>
          <el-form-item label="Region" prop="region">
            <el-input v-model="form.region" placeholder="cn-hangzhou" />
          </el-form-item>
        </template>

        <template v-else-if="form.vendor === 'cos'">
          <el-form-item label="SecretId" prop="secretId">
            <el-input v-model="form.secretId" placeholder="AKID..." />
          </el-form-item>
          <el-form-item label="SecretKey" prop="secretKey">
            <el-input v-model="form.secretKey" :type="showSecrets ? 'text' : 'password'" placeholder="请输入 SecretKey">
              <template #suffix>
                <el-icon class="eye-toggle" @click="showSecrets = !showSecrets">
                  <Hide v-if="showSecrets" />
                  <View v-else />
                </el-icon>
              </template>
            </el-input>
          </el-form-item>
          <el-form-item label="Region（可选）">
            <el-input v-model="form.region" placeholder="ap-guangzhou，留空从 Bucket 列表获取" />
            <div class="sub-text">留空即可：首次加载 Bucket 列表后会自动记住地域</div>
          </el-form-item>
        </template>

        <template v-else-if="form.vendor === 'kodo'">
          <el-form-item label="AccessKey" prop="ak">
            <el-input v-model="form.ak" placeholder="AK..." />
          </el-form-item>
          <el-form-item label="SecretKey" prop="sk">
            <el-input v-model="form.sk" :type="showSecrets ? 'text' : 'password'" placeholder="请输入 SecretKey">
              <template #suffix>
                <el-icon class="eye-toggle" @click="showSecrets = !showSecrets">
                  <Hide v-if="showSecrets" />
                  <View v-else />
                </el-icon>
              </template>
            </el-input>
          </el-form-item>
        </template>

        <template v-else>
          <el-form-item label="空间名（可选）">
            <el-input v-model="form.bucketName" placeholder="留空 = 自动获取全部授权空间" />
            <div class="sub-text">填写后：仅显示该空间，且启用原生 REST 主通道（Content-MD5 校验 / 断点续传 / 用量统计）</div>
          </el-form-item>
          <el-form-item label="操作员名（主通道）">
            <el-input v-model="form.operator" placeholder="如 qiaoyunsheng" />
          </el-form-item>
          <el-form-item label="操作员密码（主通道）">
            <el-input v-model="form.password" :type="showSecrets ? 'text' : 'password'" placeholder="请输入操作员密码">
              <template #suffix>
                <el-icon class="eye-toggle" @click="showSecrets = !showSecrets">
                  <Hide v-if="showSecrets" />
                  <View v-else />
                </el-icon>
              </template>
            </el-input>
          </el-form-item>
          <el-form-item label="S3 AccessKey（可选）">
            <el-input v-model="form.accessKeyId" placeholder="未填空间名时用于自动列举空间" />
          </el-form-item>
          <el-form-item label="S3 SecretKey（可选）">
            <el-input v-model="form.accessKeySecret" :type="showSecrets ? 'text' : 'password'" placeholder="与 AccessKey 成对">
              <template #suffix>
                <el-icon class="eye-toggle" @click="showSecrets = !showSecrets">
                  <Hide v-if="showSecrets" />
                  <View v-else />
                </el-icon>
              </template>
            </el-input>
          </el-form-item>
          <div class="sub-text" style="padding: 0 0 2px 118px">
            空间名留空时：经 S3 通道自动列出全部授权空间（操作员凭证为空间级，无法全局列举）；
            日常浏览/上传在 REST 与 S3 通道间自动选择。编辑时留空的凭据字段将保持原值。
          </div>
        </template>
      </section>

      <!-- 官方密钥管理入口 -->
      <section class="card">
        <header class="card-hd">
          <span class="card-title">官方密钥管理</span>
          <span class="sub-text">直达控制台创建或轮换密钥</span>
        </header>
        <div class="key-links">
          <a
            v-for="k in KEY_URLS[form.vendor]"
            :key="k.url"
            class="ext-link"
            @click="openExternal(k.url)"
          >
            {{ k.label }} ↗
          </a>
        </div>
      </section>
    </el-form>

    <div class="sub-text acct-note">
      凭据使用 Windows DPAPI 加密保存于本地，不上传任何第三方服务器；建议使用最小权限子账号。
    </div>

    <template #footer>
      <el-tooltip content="使用当前表单凭据尝试列取 Bucket 列表" placement="top">
        <el-button :icon="LinkIcon" @click="test">测试连接</el-button>
      </el-tooltip>
      <el-button @click="visible = false">取消</el-button>
      <el-button type="primary" @click="save">保存</el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
.sub-text { color: var(--c-text-sub); font-size: 11px; line-height: 1.5; }

.acct-form { display: flex; flex-direction: column; gap: 10px; }
.acct-form :deep(.el-form-item) { margin-bottom: 12px; }
.acct-form :deep(.el-form-item:last-child) { margin-bottom: 0; }

.card {
  border: 1px solid var(--c-border);
  border-radius: 10px;
  background: var(--c-panel-sub);
  padding: 12px 14px 4px;
}
.card-hd {
  display: flex; align-items: center; justify-content: space-between;
  gap: 8px; margin-bottom: 10px;
}
.card-title { font-size: 12px; font-weight: 600; color: var(--c-text); }

.vendor-badge {
  font-size: 11px; font-weight: 500;
  color: var(--tone);
  background: color-mix(in srgb, var(--tone) 12%, transparent);
  border-radius: 999px; padding: 2px 10px;
}

.eye-toggle { cursor: pointer; color: var(--c-text-sub); }
.eye-toggle:hover { color: var(--c-primary); }

.key-links { display: flex; flex-direction: column; gap: 4px; padding-bottom: 10px; }

.acct-note { padding: 10px 2px 0; }
</style>
