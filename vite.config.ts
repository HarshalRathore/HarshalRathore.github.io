import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    // Source maps ship so production issues are attributable.
    sourcemap: true,
    rollupOptions: {
      input: {
        home: resolve(__dirname, 'index.html'),
        projects: resolve(__dirname, 'projects/index.html'),
      },
    },
  },
})
