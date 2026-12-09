import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE_URL || './',
  define: {
    __RELAYHALL_ORB_VERSION__: JSON.stringify('3.1.1'),
  },
  server: {
    port: 3030,
    host: true,
  },
  preview: {
    port: 3030,
    host: true,
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    minify: 'esbuild',
    rollupOptions: {
      output: {
        manualChunks: undefined,
      },
    },
  },
});
