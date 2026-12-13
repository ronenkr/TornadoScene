// THE BYSTANDER - contact shadow. A soft multiply decal draped on the terrain under the boots: tight occlusion where the soles meet the ground,
// a faint wider pool under the coat, so the figure sits IN the light instead of hovering over it. One 16x16 grid, one draw, no depth write.
// Built in the figure's model space (child of the subject group, so it follows pos / yaw); heights come from the terrain function.
import * as THREE from 'three';

const VERT = /* glsl */ `
varying vec2 vP;
void main() {
  vP = position.xz;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;
const FRAG = /* glsl */ `
varying vec2 vP;
uniform vec4 uFootR;     // centre x, centre z, half width, half length of the right boot's footprint
uniform vec4 uFootL;
uniform float uStrength;
float sdFoot(vec2 p, vec4 f) {
  vec2 d = abs(p - f.xy) - f.zw;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
}
void main() {
  float sd = min(sdFoot(vP, uFootR), sdFoot(vP, uFootL));
  float tight = 1.0 - smoothstep(0.0, 0.055, sd);                 // contact occlusion hugging the soles
  float wide = 1.0 - smoothstep(0.02, 0.26, sd);                  // soft pool under the legs / coat hem
  float body = exp(-dot(vP / vec2(0.40, 0.34), vP / vec2(0.40, 0.34)));
  float a = uStrength * clamp(0.62 * tight + 0.20 * wide + 0.16 * body, 0.0, 0.85);
  vec3 tint = vec3(0.30, 0.24, 0.20);                              // warm, not neutral grey: the ground is lit by the golden sun
  gl_FragColor = vec4(mix(vec3(1.0), tint, a), 1.0);
}
`;

export function buildContactShadow(groundFn, lean = 0) {
  const N = 16, S = 1.7;
  const pos = new Float32Array((N + 1) * (N + 1) * 3), idx = [];
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) {
    const x = (i / N - 0.5) * S, z = (j / N - 0.5) * S - 0.04;
    const k = (j * (N + 1) + i) * 3;
    pos[k] = x; pos[k + 1] = groundFn(x, z) + 0.006; pos[k + 2] = z;
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = j * (N + 1) + i, b = a + 1, c = a + N + 2, d = a + N + 1;
    idx.push(a, c, b, a, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2.0);
  const footX = 0.103 + 0.038 * lean;
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG,
    uniforms: {
      uFootR: { value: new THREE.Vector4(footX, -0.135, 0.050, 0.150) },     // right boot (weight on the left leg: it is the forward one)
      uFootL: { value: new THREE.Vector4(-footX, -0.060, 0.050, 0.150) },
      uStrength: { value: 1.0 },
    },
    transparent: true, depthWrite: false, depthTest: true,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  const mesh = new THREE.Mesh(g, mat);
  mesh.name = 'subject-contact'; mesh.frustumCulled = false; mesh.renderOrder = -1;
  return mesh;
}
