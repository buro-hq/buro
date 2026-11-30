import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  optimizeDeps: {
    // Archived project copies can contain unrelated HTML and dependency trees.
    entries: ['index.html'],
  },
  server: {
    host: '127.0.0.1',
    port: 4317,
    strictPort: true,
    watch: { ignored: ['**/.buro/**', '**/artifacts/**'] },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id))
            return 'react';

          if (id.includes('node_modules'))
            return 'ui';
        },
      },
    },
  },
});
