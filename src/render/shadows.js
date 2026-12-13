// Two-cascade orthographic sun shadow maps (own implementation; independent of three's light shadows).
//   cascade 0: +-30 m around the subject (3 cm texels)      - hero close-ups
//   cascade 1: +-700 m around the village-side focus (68 cm) - houses, trees, windmill, hills
// Modules register casters:  ctx.shadows.register(object3D, { depthMaterial?, cascades: [0,1] })
// Casters with vertex animation (wind, cloth, instancing with shader-side placement) MUST pass a
// depthMaterial that reproduces the same vertex displacement (output nothing but `discard` for alpha).
import * as THREE from 'three';

export const SHADOW_LAYER = 3;

const DEPTH_VERT = /* glsl */ `
#include <common>
void main() {
  vec3 transformed = position;
  #include <project_vertex>
}`;
const DEPTH_FRAG = /* glsl */ `void main() { gl_FragColor = vec4(1.0); }`;

export function makeDepthMaterial(side = THREE.DoubleSide) {
  return new THREE.ShaderMaterial({ vertexShader: DEPTH_VERT, fragmentShader: DEPTH_FRAG, side, colorWrite: false });
}

export class ShadowSystem {
  constructor(renderer, U, { sizes = [2048, 2048] } = {}) {
    this.renderer = renderer;
    this.U = U;
    this.enabled = true;
    this.defaultDepthMaterial = makeDepthMaterial();
    this.casters = []; // {obj, mat, cascades}
    const halfs = [30, 700], depths = [220, 1600];
    this.cascades = halfs.map((half, i) => {
      const size = sizes[i];
      const depthTexture = new THREE.DepthTexture(size, size);
      depthTexture.type = THREE.UnsignedIntType;
      depthTexture.minFilter = THREE.NearestFilter; depthTexture.magFilter = THREE.NearestFilter;
      const rt = new THREE.WebGLRenderTarget(size, size, { depthBuffer: true, depthTexture, type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false });
      const cam = new THREE.OrthographicCamera(-half, half, half, -half, 0.1, depths[i]);
      cam.layers.set(SHADOW_LAYER);
      return { size, half, depth: depths[i], rt, cam, depthTexture };
    });
    U.uShadowMap0.value = this.cascades[0].depthTexture;
    U.uShadowMap1.value = this.cascades[1].depthTexture;
    U.uShadowInfo.value.set(1 / this.cascades[0].size, 1 / this.cascades[1].size, 0.0005, 0.0006);
    this._tmp = new THREE.Vector3();
    this._right = new THREE.Vector3();
    this._up = new THREE.Vector3();
    this._frame = 0;
  }

  /** @param obj Object3D (mesh, instanced mesh or group)  @param opts {depthMaterial, cascades:[0,1]} */
  register(obj, opts = {}) {
    const mat = opts.depthMaterial || this.defaultDepthMaterial;
    obj.traverse((o) => o.layers.enable(SHADOW_LAYER));
    this.casters.push({ obj, mat, cascades: opts.cascades || [0, 1] });
  }
  unregister(obj) {
    this.casters = this.casters.filter((c) => c.obj !== obj);
    obj.traverse((o) => o.layers.disable(SHADOW_LAYER));
  }

  _fit(c, focus, sunDir) {
    const cam = c.cam;
    const texel = (c.half * 2) / c.size;
    // light-space basis
    const fwd = this._tmp.copy(sunDir).negate();
    const up = Math.abs(fwd.y) > 0.95 ? this._up.set(1, 0, 0) : this._up.set(0, 1, 0);
    const right = this._right.crossVectors(fwd, up).normalize();
    const up2 = new THREE.Vector3().crossVectors(right, fwd).normalize();
    // snap focus to texel grid in light space for temporal stability
    const fx = focus.dot(right), fy = focus.dot(up2);
    const sx = Math.round(fx / texel) * texel, sy = Math.round(fy / texel) * texel;
    const snapped = focus.clone().addScaledVector(right, sx - fx).addScaledVector(up2, sy - fy);
    cam.position.copy(snapped).addScaledVector(sunDir, c.depth * 0.5);
    cam.up.copy(up2);
    cam.lookAt(snapped);
    cam.updateMatrixWorld(true);
    cam.updateProjectionMatrix();
  }

  /**
   * Renders both cascades. `scene` is the opaque scene (casters are found by layer).
   * @param focus0 world point the near cascade is centred on (the subject)
   * @param focus1 world point the far cascade is centred on
   */
  update(scene, sunDir, focus0, focus1, sunVisible = true) {
    const U = this.U;
    const r = this.renderer;
    const foci = [focus0, focus1];
    for (let i = 0; i < 2; i++) {
      const c = this.cascades[i];
      this._fit(c, foci[i], sunDir);
      const m = new THREE.Matrix4().multiplyMatrices(c.cam.projectionMatrix, c.cam.matrixWorldInverse);
      (i === 0 ? U.uShadowMat0 : U.uShadowMat1).value.copy(m);
    }
    if (!this.enabled || !sunVisible) {
      // draw nothing; leave previous maps (cleared) - mark lit by clearing to far depth
      for (const c of this.cascades) { r.setRenderTarget(c.rt); r.setClearColor(0xffffff, 1); r.clear(true, true, false); }
      return;
    }
    const prevAuto = r.autoClear;
    r.autoClear = false;
    const swaps = [];
    for (let i = 0; i < 2; i++) {
      const c = this.cascades[i];
      swaps.length = 0;
      for (const cs of this.casters) {
        if (!cs.cascades.includes(i)) continue;
        cs.obj.traverse((o) => {
          if (o.isMesh || o.isPoints || o.isLine) {
            swaps.push([o, o.material, o.layers.mask]);
            o.material = cs.mat;
            o.layers.enable(SHADOW_LAYER);
          }
        });
      }
      // objects of cascades not matching must be hidden: temporarily clear their layer bit
      for (const cs of this.casters) {
        if (cs.cascades.includes(i)) continue;
        cs.obj.traverse((o) => { swaps.push([o, o.material, o.layers.mask]); o.layers.disable(SHADOW_LAYER); });
      }
      r.setRenderTarget(c.rt);
      r.setClearColor(0xffffff, 1);
      r.clear(true, true, false);
      r.render(scene, c.cam);
      for (const [o, m, mask] of swaps) { o.material = m; o.layers.mask = mask; }
    }
    r.autoClear = prevAuto;
  }
}
