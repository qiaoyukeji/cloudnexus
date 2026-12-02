import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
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
    plugins: [vue()],
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared'),
        '@cloudkit': resolve(__dirname, 'cloudkit/src'),
        '@renderer': resolve(__dirname, 'src/renderer/src')
      }
    }
  }
})
