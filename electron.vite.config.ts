import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { resolve } from 'path'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
        '@cloudkit': resolve(__dirname, 'cloudkit/src'),
        '@main': resolve(__dirname, 'src/main')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared'), '@cloudkit': resolve(__dirname, 'cloudkit/src') }
    }
  },
  renderer: {
    // Tailwind v4 只作为 utility 层使用：入口 CSS 不引入 preflight，
    // 避免其 base 重置覆盖 Element Plus 的深度定制样式。
    plugins: [vue(), tailwindcss()],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
        '@cloudkit': resolve(__dirname, 'cloudkit/src'),
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    }
  }
})
