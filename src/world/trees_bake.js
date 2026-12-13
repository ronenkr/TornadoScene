// Impostor baking: 8 orthographic azimuth views per tree variant, rendered on the GPU (MSAA, 2x supersampled)
// into two texture arrays:  albedo = (sqrt(albedo.rgb), coverage)   normal = (view-space normal.xy, ao, translucency)
import * as THREE from 'three';
import {
  BAKE_LEAF_VERT, BAKE_LEAF_FRAG_A, BAKE_LEAF_FRAG_B, BAKE_BARK_VERT, BAKE_BARK_FRAG_A, BAKE_BARK_FRAG_B, QUAD_VERT, DOWNSAMPLE_FRAG,
} from './trees_shaders.js';

export const IMP_W = 192, IMP_H = 256, IMP_VIEWS = 8;
const BW = IMP_W * 2, BH = IMP_H * 2;

function leafGeo(arr) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(arr.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(arr.uv, 2));
  g.setAttribute('aPivot', new THREE.BufferAttribute(arr.aPivot, 3));
  g.setAttribute('aWind', new THREE.BufferAttribute(arr.aWind, 4));
  g.setAttribute('aShade', new THREE.BufferAttribute(arr.aShade, 4));
  g.setIndex(new THREE.BufferAttribute(arr.index, 1));
  return g;
}
function barkGeo(arr) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr.position, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(arr.normal, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(arr.uv, 2));
  g.setAttribute('aTan', new THREE.BufferAttribute(arr.tangent, 3));
  g.setAttribute('aBark', new THREE.BufferAttribute(arr.aBark, 4));
  g.setIndex(new THREE.BufferAttribute(arr.index, 1));
  return g;
}
function bounds(arrs) {
  let R = 0, yMin = 1e9, yMax = -1e9;
  for (const a of arrs) {
    const p = a.position;
    for (let i = 0; i < p.length; i += 3) {
      const r = Math.hypot(p[i], p[i + 2]);
      if (r > R) R = r;
      if (p[i + 1] < yMin) yMin = p[i + 1];
      if (p[i + 1] > yMax) yMax = p[i + 1];
    }
  }
  return { R, yMin, yMax };
}

/**
 * @param renderer THREE.WebGLRenderer
 * @param items [{def, leafArr, barkArr}]  (geometry arrays at scale 1, base at y~0)
 * @param tex {leaf: {albedo, normal}, bark}
 * @returns {alb, nrm, extents:[{halfW,yMin,yMax}]}
 */
export function bakeImpostors(renderer, items, tex) {
  const nV = items.length, layers = nV * IMP_VIEWS;
  const arrOpts = { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true, depthBuffer: false };
  const albRT = new THREE.WebGLArrayRenderTarget(IMP_W, IMP_H, layers, arrOpts);
  const nrmRT = new THREE.WebGLArrayRenderTarget(IMP_W, IMP_H, layers, arrOpts);
  albRT.texture.anisotropy = 4; nrmRT.texture.anisotropy = 4;
  albRT.texture.mipmapsAutoUpdate = false; nrmRT.texture.mipmapsAutoUpdate = false;   // generated once at the end
  const msOpts = { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, samples: 4, depthBuffer: true, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false };
  const msA = new THREE.WebGLRenderTarget(BW, BH, msOpts), msB = new THREE.WebGLRenderTarget(BW, BH, msOpts);

  // full-screen downsample quad
  const qMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: DOWNSAMPLE_FRAG, depthTest: false, depthWrite: false, uniforms: { uA: { value: msA.texture }, uB: { value: msB.texture }, uMode: { value: 0 }, uTexel: { value: new THREE.Vector2(1 / BW, 1 / BH) } } });
  const qScene = new THREE.Scene(), qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const qMesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), qMat); qMesh.frustumCulled = false; qScene.add(qMesh);

  const prevRT = renderer.getRenderTarget(), prevAuto = renderer.autoClear;
  const prevCol = new THREE.Color(); renderer.getClearColor(prevCol); const prevAlpha = renderer.getClearAlpha();
  renderer.autoClear = true; renderer.setClearColor(0x000000, 0);

  const extents = [];
  for (let vi = 0; vi < nV; vi++) {
    const it = items[vi], def = it.def;
    const b = bounds([it.leafArr, it.barkArr]);
    const halfW = b.R * 1.03 + 0.15, yMin = Math.min(b.yMin, 0) - 0.12, yMax = b.yMax + 0.12;
    extents.push({ halfW, yMin, yMax });
    const lg = leafGeo(it.leafArr), bg = barkGeo(it.barkArr);
    const mk = (vs, fs, uniforms, side) => new THREE.ShaderMaterial({ vertexShader: vs, fragmentShader: fs, uniforms, side });
    const leafU = { uLeafAlb: { value: tex.leaf.albedo }, uLeafNrm: { value: tex.leaf.normal }, uLeafTint: { value: new THREE.Vector3(...def.leafTint) }, uUnderCol: { value: new THREE.Vector3(...def.under) } };
    const barkU = { uBark: { value: tex.bark }, uBarkDark: { value: new THREE.Vector3(...def.barkTint) }, uBarkLight: { value: new THREE.Vector3(...def.barkLight) } };
    const sceneA = new THREE.Scene(), sceneB = new THREE.Scene();
    for (const m of [
      new THREE.Mesh(lg, mk(BAKE_LEAF_VERT, BAKE_LEAF_FRAG_A, leafU, THREE.DoubleSide)), new THREE.Mesh(bg, mk(BAKE_BARK_VERT, BAKE_BARK_FRAG_A, barkU, THREE.FrontSide)),
    ]) { m.frustumCulled = false; sceneA.add(m); }
    for (const m of [
      new THREE.Mesh(lg, mk(BAKE_LEAF_VERT, BAKE_LEAF_FRAG_B, leafU, THREE.DoubleSide)), new THREE.Mesh(bg, mk(BAKE_BARK_VERT, BAKE_BARK_FRAG_B, barkU, THREE.FrontSide)),
    ]) { m.frustumCulled = false; sceneB.add(m); }
    const yc = 0.5 * (yMin + yMax), hh = 0.5 * (yMax - yMin);
    const cam = new THREE.OrthographicCamera(-halfW, halfW, hh, -hh, 1, 600);
    for (let k = 0; k < IMP_VIEWS; k++) {
      const phi = k * Math.PI * 2 / IMP_VIEWS;
      cam.position.set(Math.sin(phi) * 300, yc, Math.cos(phi) * 300);
      cam.up.set(0, 1, 0);
      cam.lookAt(0, yc, 0);
      cam.updateMatrixWorld(true); cam.updateProjectionMatrix();
      renderer.setRenderTarget(msA); renderer.render(sceneA, cam);
      renderer.setRenderTarget(msB); renderer.render(sceneB, cam);
      const layer = vi * IMP_VIEWS + k;
      qMat.uniforms.uMode.value = 0; renderer.setRenderTarget(albRT, layer); renderer.render(qScene, qCam);
      qMat.uniforms.uMode.value = 1; renderer.setRenderTarget(nrmRT, layer); renderer.render(qScene, qCam);
    }
    for (const sc of [sceneA, sceneB]) sc.traverse((o) => { if (o.material) o.material.dispose(); });
    lg.dispose(); bg.dispose();
  }
  // one last write per array re-enables and triggers the mip chain generation
  albRT.texture.mipmapsAutoUpdate = true; nrmRT.texture.mipmapsAutoUpdate = true;
  qMat.uniforms.uMode.value = 0; renderer.setRenderTarget(albRT, layers - 1); renderer.render(qScene, qCam);
  qMat.uniforms.uMode.value = 1; renderer.setRenderTarget(nrmRT, layers - 1); renderer.render(qScene, qCam);
  renderer.setRenderTarget(prevRT); renderer.autoClear = prevAuto; renderer.setClearColor(prevCol, prevAlpha);
  msA.dispose(); msB.dispose(); qMat.dispose(); qMesh.geometry.dispose();
  return { alb: albRT.texture, nrm: nrmRT.texture, albRT, nrmRT, extents };
}
