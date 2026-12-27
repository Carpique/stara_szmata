import { defineConfig } from 'vite';

export default defineConfig({
  // nedo-web-sim finds its model weights relative to its own files, which pre-bundling would break
  optimizeDeps: { exclude: ['nedo-web-sim'], include: ['three', 'three/webgpu', 'lil-gui'] },
  worker: { format: 'es' },
  build: { target: 'es2023' },
});
