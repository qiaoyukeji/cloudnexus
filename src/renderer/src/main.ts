import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import './styles/global.css'
// 科技感视觉层：Tailwind utility + 自有玻璃拟态/光晕/动效；置于 global.css 之后以正确覆盖
import './styles/tech.css'
import App from './App.vue'
import { store, applyTheme } from './store'
import { call } from './api'
import { appTitle } from '@shared/appInfo'

void call<typeof store.settings>('settings:get')
  .then((s) => {
    store.settings = s
    applyTheme(s.theme)
    // 首次启动进入功能导览页；已读用户默认落在「介绍与总览」，一眼看清账号与空间全貌
    store.view = s.welcomeSeen ? 'overview' : 'welcome'
  })
  .catch(() => {})

// 版本号：唯一来源是 package.json（主进程 app.getVersion()），此处只取一次供全局使用
void call<string>('app:version')
  .then((v) => {
    store.version = v
    // 页面标题也带上版本号，与窗口标题保持一致
    document.title = appTitle(v)
  })
  .catch(() => {})

// 运行环境：区分 Microsoft Store（MSIX）包与独立分发，用于「关于」「设置」如实说明
// 数据存放位置与卸载行为（Microsoft Store 策略 10.2.7 / 10.5.1）
void call<{
  channel: 'microsoft-store' | 'standalone'
  isStorePackage: boolean
  userDataDir: string
  electron: string
  chrome: string
}>('app:runtimeInfo')
  .then((info) => {
    store.runtime = info
  })
  .catch(() => {})

createApp(App).use(ElementPlus, { locale: zhCn, size: 'small' }).mount('#root')
