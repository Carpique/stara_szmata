import { defineConfig, type Plugin } from 'vite';

/**
 * Makes nedo-web-sim's `refreshMode: 'substep'` (our light self-collision) usable for clothes. To keep folds from passing
 * through each other, the library cuts short every move across a plane between them. The planes stand still during a step,
 * so folds that move together stop each other too, and in this mode, crumpled fabric freezes in the air. This leaves the
 * cut out in this mode; the force that pushes folds apart stays, and so does what keeps the body out of the fabric.
 */
function letFoldsMoveTogether(): Plugin {
  // in the library's `encodeDatProject`, where `a` (refreshAfterCommit) is only true for 'dat-exact'
  const signature = 'encodeDatProject(e, t, n, r = !1, i = !1, a = !0,';
  const cut = 'e.setPipeline(t.pDatVt), e.setBindGroup(0, u.bgDatVt), e.dispatchWorkgroupsIndirect(u.indirectArgs, r ? 180 : 156), '
    + 'e.setPipeline(t.pDatEe), e.setBindGroup(0, u.bgDatEe), e.dispatchWorkgroupsIndirect(u.indirectArgs, r ? 192 : 168)';
  return {
    name: 'let-folds-move-together',
    transform(code, id) {
      if (!/\/nedo-web-sim\/dist\/index\.js(\?|$)/.test(id)) return;
      if (code.split(signature).length !== 2 || code.split(cut).length !== 2) {
        throw new Error('nedo-web-sim is not the version that vite.config.ts was written for (0.7.0): check letFoldsMoveTogether');
      }
      return { code: code.replace(cut, `a && (${cut})`), map: null };
    },
  };
}

export default defineConfig(({ command }) => ({
  // GitHub Pages serves the build from the repo's name
  base: command === 'build' ? '/stara_szmata/' : '/',
  plugins: [letFoldsMoveTogether()],
  // nedo-web-sim finds its model weights relative to its own files, which pre-bundling would break
  optimizeDeps: { exclude: ['nedo-web-sim'], include: ['three', 'three/webgpu', 'lil-gui'] },
  worker: { format: 'es' },
  build: { target: 'es2023' },
}));
