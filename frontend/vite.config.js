import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const isDemo = mode === 'demo'

  return {
    // 静态 Demo 部署在 GitHub Pages 子路径下，使用相对资源路径
    base: isDemo ? './' : '/',
    plugins: [react()],
    resolve: isDemo
      ? {
          alias: {
            // Demo 构建用浏览器内模拟实现替换真实网络依赖
            axios: path.resolve(rootDir, 'src/demo/mockAxios.js'),
            'socket.io-client': path.resolve(rootDir, 'src/demo/mockSocket.js'),
          },
        }
      : undefined,
    server: {
      // 开发模式：把 API 与 Socket.io 代理到本地后端（npm run dev:backend 默认 :3001）
      proxy: {
        '/api': {
          target: 'http://localhost:3001',
          changeOrigin: true,
        },
        '/socket.io': {
          target: 'http://localhost:3001',
          changeOrigin: true,
          ws: true,
        },
      },
    },
  }
})
