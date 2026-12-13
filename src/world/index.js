// World module registry. Each module: class with constructor(ctx), async init(), update(state, dt), optional setQuality(q), dispose().
// Modules are imported dynamically so one broken/missing module can't take the film down while we develop
// (it is logged and skipped; check window.__moduleErrors). File names + export names are FIXED (see ARCHITECTURE.md).
export const MODULE_DEFS = [
  { name: 'terrain',   load: () => import('./terrain.js').then((m) => m.TerrainModule) },
  { name: 'wheat',     load: () => import('./wheat.js').then((m) => m.WheatModule) },
  { name: 'village',   load: () => import('./village.js').then((m) => m.VillageModule) },
  { name: 'trees',     load: () => import('./trees.js').then((m) => m.TreesModule) },
  { name: 'props',     load: () => import('./props.js').then((m) => m.PropsModule) },
  { name: 'subject',   load: () => import('./subject.js').then((m) => m.SubjectModule) },
  { name: 'birds',     load: () => import('./birds.js').then((m) => m.BirdsModule) },
  { name: 'debris',    load: () => import('./debris.js').then((m) => m.DebrisModule) },
  { name: 'particles', load: () => import('./particles.js').then((m) => m.ParticlesModule) },
  { name: 'rain',      load: () => import('./rain.js').then((m) => m.RainModule) },
  { name: 'lightning', load: () => import('./lightning.js').then((m) => m.LightningModule) },
];

/** Instantiate + init modules. `only` = optional array of names to enable. Reports failures via onError. */
export async function createModules(ctx, { only = null, onProgress = () => {}, onError = () => {} } = {}) {
  const out = [];
  const defs = MODULE_DEFS.filter((d) => !only || only.includes(d.name));
  for (let i = 0; i < defs.length; i++) {
    const d = defs[i];
    onProgress(i / defs.length, d.name);
    try {
      const Cls = await d.load();
      if (!Cls) throw new Error('module file does not export the expected class');
      const mod = new Cls(ctx);
      mod.name = d.name;
      await mod.init();
      out.push(mod);
    } catch (e) {
      const missing = /Failed to fetch dynamically imported module|Failed to resolve module specifier|404/.test(String(e && e.message));
      if (missing) console.info(`[module ${d.name}] not present yet`);
      else console.error(`[module ${d.name}] failed:`, e);
      onError(d.name, e);
    }
  }
  return out;
}
