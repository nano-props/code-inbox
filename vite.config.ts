import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import vueJsx from '@vitejs/plugin-vue-jsx'
import tailwind from '@tailwindcss/vite'

export default defineConfig({
  root: resolve(import.meta.dirname, 'src/web'),
  plugins: [vueJsx(), tailwind()],
  resolve: {
    alias: {
      '#': resolve(import.meta.dirname, 'src'),
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api/': {
        target: `http://127.0.0.1:${process.env.INBOX_PORT || 4310}`,
        configure(proxy) {
          proxy.on('proxyRes', (upstream, _request, response) => {
            if (upstream.headers['content-type'] === 'text/event-stream') {
              upstream.once('aborted', () => response.destroy())
            }
          })
        },
      },
    },
  },
  build: {
    outDir: resolve(import.meta.dirname, 'dist/web'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 800,
  },
})
