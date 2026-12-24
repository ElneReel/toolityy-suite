import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  base: './',
  server: {
    port: 1420,
    strictPort: true
  },
  build: {
    target: ['es2021', 'chrome105', 'safari13'],
    outDir: 'dist',
    minify: 'esbuild',
    sourcemap: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      input: { main: 'index.html', panel: 'panel.html' },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) return 'vendor';
          if (id.includes('/apps/video')) return 'studio-video';
          if (id.includes('/apps/lightroom') || id.includes('/apps/gimp') || id.includes('/apps/photos')) return 'studio-photo';
          return undefined;
        }
      }
    }
  }
});
