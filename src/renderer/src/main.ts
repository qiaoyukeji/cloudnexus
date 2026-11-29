import { createApp } from 'vue'
import ElementPlus from 'element-plus'
import zhCn from 'element-plus/es/locale/lang/zh-cn'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import './styles/global.css'
import App from './App.vue'
import { store, applyTheme } from './store'
import { call } from './api'

void call<typeof store.settings>('settings:get')
  .then((s) => {
    store.settings = s
    applyTheme(s.theme)
    // 首次启动进入功能导览页；已读用户默认落在「介绍与总览」，一眼看清账号与空间全貌
    store.view = s.welcomeSeen ? 'overview' : 'welcome'
  })
  .catch(() => {})

createApp(App).use(ElementPlus, { locale: zhCn, size: 'small' }).mount('#root')
