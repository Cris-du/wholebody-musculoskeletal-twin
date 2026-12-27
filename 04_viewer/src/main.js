import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * 全身 100% 完整解剖数字孪生前端 V2
 * - 真实加载 Z-Anatomy 全部 669 块骨骼肌 + 300+ 骨骼/椎间盘 + 真实立体人脸与体表皮肤壳
 * - 支持 ♂ 男性全身模型 与 ♀ 女性全身模型 一键无缝切换（双套独立 GLB + 双套生物力学计算）
 * - 支持全部 669 块肌肉红（缩短紧张）/蓝（拉长放松）实时热力着色、检索、点击详情、逐块剥皮隐藏、孤立查看与姿态滑块
 */

const REGION_ZH = {
  face_jaw: '面部 / 颅颌',
  neck: '颈部',
  shoulder_arm: '肩臂 / 手部',
  spine_core: '脊柱 / 胸腹核心',
  pelvis_hip: '骨盆 / 髋部',
  legs_feet: '下肢 / 足踝',
};
const LAYER_ZH = { superficial: '表层', mid: '中层', deep: '深层' };

// 全局状态
let TWIN_DATA = null;
let currentGender = 'male'; // 'male' | 'female'
let targetStateKey = 'neutral';
let morphAlpha = 0.0;
let colorMode = 'length';
let activeRegion = 'all';
let activeTab = 'short';
let searchQuery = '';
let selectedMuscleId = null;
let hoveredMuscleId = null;
let isolatedMuscleId = null;
const hiddenMuscles = new Set();
const layerVisibility = { superficial: true, mid: true, deep: true };
let skinOpacity = 0.28;
let muscleOpacity = 1.0;
let spineXrayMode = false;

// Three.js 核心对象与男女双模型缓存
let scene, camera, renderer, controls, raycaster, mouseNDC;
const gltfLoader = new GLTFLoader();
const genderRigCache = {}; // { male: { root, bones, muscles, skin, faceGuides, spineLine }, female: ... }
let activeRig = null;
let camLerpTarget = null;
let latestBlended = null;

// 预分配临时向量/四元数，避免每帧 GC 卡顿
const _v0 = new THREE.Vector3();
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qOut = new THREE.Quaternion();

function lerp(a, b, t) { return a + (b - a) * t; }

function getMuscleColorHex(deltaPct, tensionIdx) {
  const c = new THREE.Color();
  if (colorMode === 'length') {
    const clamped = Math.max(-10, Math.min(10, deltaPct));
    if (clamped < -0.5) {
      const f = Math.min(1, (-clamped - 0.5) / 8.0);
      c.setRGB(lerp(0.88, 0.92, f), lerp(0.46, 0.11, f), lerp(0.44, 0.14, f));
    } else if (clamped > 0.5) {
      const f = Math.min(1, (clamped - 0.5) / 8.0);
      c.setRGB(lerp(0.50, 0.10, f), lerp(0.72, 0.44, f), lerp(0.95, 0.98, f));
    } else {
      c.setRGB(0.76, 0.62, 0.60); // 接近中立时呈柔和自然解剖肌色，避免全白失真
    }
  } else {
    const t = Math.max(0, Math.min(100, tensionIdx));
    if (t >= 75) {
      const f = (t - 75) / 25;
      c.setRGB(lerp(0.96, 0.94, f), lerp(0.52, 0.12, f), lerp(0.14, 0.14, f));
    } else if (t >= 55) {
      const f = (t - 55) / 20;
      c.setRGB(lerp(0.76, 0.96, f), lerp(0.74, 0.60, f), lerp(0.74, 0.14, f));
    } else {
      const f = t / 55;
      c.setRGB(lerp(0.22, 0.72, f), lerp(0.60, 0.74, f), lerp(0.92, 0.78, f));
    }
  }
  return c.getHex();
}

function initScene() {
  const wrap = document.getElementById('canvas-wrap');
  const canvas = document.getElementById('three-canvas');

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0a101a);
  scene.fog = new THREE.Fog(0x0a101a, 4.0, 9.5);

  camera = new THREE.PerspectiveCamera(35, wrap.clientWidth / wrap.clientHeight, 0.03, 25);
  camera.position.set(0.0, 0.98, 3.12);

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(wrap.clientWidth, wrap.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.screenSpacePanning = true; // 允许沿当前屏幕上下左右自由平移
  controls.panSpeed = 0.95;
  controls.target.set(0, 0.90, 0);
  controls.minDistance = 0.22;
  controls.maxDistance = 4.8;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.PAN,
  };
  setupViewportNavigationControls(canvas);

  // 医学解剖三点高精度布光
  scene.add(new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 1.15));
  const key = new THREE.DirectionalLight(0xffffff, 1.55);
  key.position.set(1.5, 2.5, 2.5);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0x7dd3fc, 0.90);
  rim.position.set(-2.0, 1.8, -1.8);
  scene.add(rim);
  const fill = new THREE.DirectionalLight(0xfff1d6, 0.55);
  fill.position.set(-1.5, 0.9, 1.8);
  scene.add(fill);

  // 地面专业标尺 + 3D 空间 L / R 解剖方位标（+X = 人体左侧 L，-X = 人体右侧 R，随 3D 旋转永远准确）
  const grid = new THREE.GridHelper(2.4, 24, 0x1e3a5f, 0x132033);
  scene.add(grid);
  const ringGeo = new THREE.RingGeometry(0.32, 0.34, 64);
  ringGeo.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.32, side: THREE.DoubleSide }));
  ring.position.y = 0.002;
  scene.add(ring);

  const lrGroup = createLRMarkersGroup();
  lrGroup.name = 'LRMarkersGroup';
  scene.add(lrGroup);
  window.__lrMarkersGroup = lrGroup;

  raycaster = new THREE.Raycaster();
  mouseNDC = new THREE.Vector2();

  window.addEventListener('resize', () => {
    camera.aspect = wrap.clientWidth / wrap.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(wrap.clientWidth, wrap.clientHeight);
  });

  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('click', onPointerClick);
}

/**
 * 创建 3D 空间随模型旋转的 L（身体左侧 +X）与 R（身体右侧 -X）解剖方位标
 * 与医院标准 X 光片标注完全一致：正面看时画面右侧为 L，背面看时画面左侧为 L
 */
function createTextBadgeSprite(mainText, subText, bgHex, borderHex, textHex) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 112;
  const ctx = c.getContext('2d');
  // 圆角底框
  const r = 22;
  ctx.fillStyle = bgHex;
  ctx.strokeStyle = borderHex;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(10 + r, 10);
  ctx.arcTo(246, 10, 246, 102, r);
  ctx.arcTo(246, 102, 10, 102, r);
  ctx.arcTo(10, 102, 10, 10, r);
  ctx.arcTo(10, 10, 246, 10, r);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = textHex;
  ctx.font = 'bold 44px "Microsoft YaHei", sans-serif';
  ctx.fillText(mainText, 128, 45);
  ctx.fillStyle = '#e2e8f0';
  ctx.font = 'bold 24px "Microsoft YaHei", sans-serif';
  ctx.fillText(subText, 128, 82);

  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sp = new THREE.Sprite(mat);
  sp.renderOrder = 999;
  return sp;
}

function createLRMarkersGroup() {
  const g = new THREE.Group();
  // 上部（双肩/头部外侧）：看正面/人脸/颈肩/脊柱时始终在视野内
  const topL = createTextBadgeSprite('L', '身体左侧', 'rgba(14, 116, 144, 0.82)', '#38bdf8', '#7dd3fc');
  topL.position.set(0.36, 1.56, 0.0);
  topL.scale.set(0.20, 0.088, 1);

  const topR = createTextBadgeSprite('R', '身体右侧', 'rgba(153, 27, 27, 0.82)', '#f87171', '#fca5a5');
  topR.position.set(-0.36, 1.56, 0.0);
  topR.scale.set(0.20, 0.088, 1);

  // 下部（地台左右两侧）：看骨盆/下肢/全身时一目了然
  const botL = createTextBadgeSprite('L', '左侧', 'rgba(14, 116, 144, 0.72)', '#38bdf8', '#7dd3fc');
  botL.position.set(0.42, 0.14, 0.0);
  botL.scale.set(0.18, 0.078, 1);

  const botR = createTextBadgeSprite('R', '右侧', 'rgba(153, 27, 27, 0.72)', '#f87171', '#fca5a5');
  botR.position.set(-0.42, 0.14, 0.0);
  botR.scale.set(0.18, 0.078, 1);

  // 前后地台方向提示（辅助背面/侧面旋转识别）
  const frontTag = createTextBadgeSprite('前', '正面 Front', 'rgba(15, 23, 42, 0.72)', '#64748b', '#cbd5e1');
  frontTag.position.set(0.0, 0.08, 0.48);
  frontTag.scale.set(0.17, 0.074, 1);

  const backTag = createTextBadgeSprite('后', '背面 Back', 'rgba(15, 23, 42, 0.72)', '#64748b', '#cbd5e1');
  backTag.position.set(0.0, 0.08, -0.48);
  backTag.scale.set(0.17, 0.074, 1);

  g.add(topL, topR, botL, botR, frontTag, backTag);
  return g;
}

/**
 * 构建临床人脸歪斜对称辅助线（跟随颅骨与下颌参数）
 */
function createFaceGuides(isFemale) {
  const s = isFemale ? 0.937 : 1.0;
  const g = new THREE.Group();
  const makeLine = (pts, color) => {
    const geo = new THREE.BufferGeometry().setFromPoints(pts.map((p) => new THREE.Vector3(...p)));
    return new THREE.Line(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.95 }));
  };
  const midLine = makeLine([[0, 0.11 * s, 0.115 * s], [0, -0.11 * s, 0.115 * s]], 0x22d3ee);
  const eyeLine = makeLine([[-0.068 * s, 0.015 * s, 0.115 * s], [0.068 * s, 0.015 * s, 0.115 * s]], 0x34d399);
  const mouthLine = makeLine([[-0.052 * s, -0.048 * s, 0.115 * s], [0.052 * s, -0.048 * s, 0.115 * s]], 0xfbbf24);
  const jawLine = makeLine([[-0.072 * s, -0.082 * s, 0.095 * s], [0.072 * s, -0.082 * s, 0.095 * s]], 0xf87171);
  g.add(midLine, eyeLine, mouthLine, jawLine);
  g.userData = { midLine, eyeLine, mouthLine, jawLine, s };
  return g;
}

/**
 * 异步加载男性或女性全套 GLB（骨骼 + 669 肌肉 + 皮肤壳）并缓存
 */
async function loadGenderRig(gender) {
  if (genderRigCache[gender]) return genderRigCache[gender];

  const overlay = document.getElementById('loadingOverlay');
  const txt = document.getElementById('loadingText');
  overlay.classList.remove('hidden');
  txt.textContent = `正在加载${gender === 'male' ? '♂ 男性' : '♀ 女性'} 100% 全量解剖模型（669 块肌肉 + 全套骨骼 + 真实人脸外皮）...`;

  const loadGLB = (url) => new Promise((resolve, reject) => gltfLoader.load(url, resolve, undefined, reject));
  const bust = '?v=' + encodeURIComponent(TWIN_DATA.generated_at);

  const [bonesGltf, musclesGltf, skinGltf] = await Promise.all([
    loadGLB(`/models/${gender}_bones.glb${bust}`),
    loadGLB(`/models/${gender}_muscles.glb${bust}`),
    loadGLB(`/models/${gender}_skin.glb${bust}`),
  ]);

  const root = new THREE.Group();
  root.name = `Rig_${gender}`;

  const bonesGroup = new THREE.Group();
  const musclesGroup = new THREE.Group();
  const skinGroup = new THREE.Group();
  root.add(bonesGroup, musclesGroup, skinGroup);

  const boneMat = new THREE.MeshStandardMaterial({ color: 0xebe3d2, roughness: 0.46, metalness: 0.05 });
  const cartMat = new THREE.MeshStandardMaterial({ color: 0x67c3e6, roughness: 0.32, metalness: 0.05, transparent: true, opacity: 0.78 });

  // 1. 解析全部真实骨骼网格，记录初始质心与归属节段
  const bonesList = [];
  bonesGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const bid = obj.name.split('.')[0]; // 兼容 Blender/glTF 导出命名
    const meta = TWIN_DATA.bones_catalog[bid] || TWIN_DATA.bones_catalog[obj.name];
    obj.material = (meta && meta.cart) ? cartMat : boneMat;
    obj.userData.boneId = bid;
    obj.userData.seg = meta ? meta.seg : 'pelvis';
    obj.userData.restPos = obj.position.clone();
    obj.userData.restQuat = obj.quaternion.clone();
    bonesList.push(obj);
  });
  bonesGroup.add(bonesGltf.scene);

  // 2. 解析 100% 全部 669 块独立肌肉网格，每块分配独立可着色材质
  const muscleMap = {};
  const catalogById = {};
  for (const m of TWIN_DATA.muscle_catalog) catalogById[m.id] = m;

  musclesGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const mid = obj.name.split('.')[0];
    const meta = catalogById[mid] || catalogById[obj.name];
    if (!meta) return;
    obj.material = new THREE.MeshStandardMaterial({
      color: 0xc24c48,
      roughness: 0.42,
      metalness: 0.08,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
    });
    obj.userData.muscleId = meta.id;
    obj.userData.meta = meta;
    obj.userData.restPos = obj.position.clone();
    obj.userData.restQuat = obj.quaternion.clone();
    muscleMap[meta.id] = obj;
  });
  musclesGroup.add(musclesGltf.scene);

  // 3. 解析原生一体化人体与人脸皮肤壳（哑光温润真人肤质，彻底告别塑料油光；兼顾高清纹理与顶点色）
  const skinMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: false,
    roughness: 0.72,
    metalness: 0.0,
    transparent: skinOpacity < 0.95,
    opacity: skinOpacity,
    depthWrite: skinOpacity >= 0.95,
    side: THREE.FrontSide,
    clearcoat: 0.0,
  });
  const eyeMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    vertexColors: false,
    roughness: 0.10,
    metalness: 0.0,
    transparent: true,
    opacity: Math.min(1.0, skinOpacity * 1.6),
    depthWrite: true,
    alphaTest: 0.08,
    clearcoat: 0.85,
  });
  const browMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.78,
    metalness: 0.0,
    transparent: true,
    opacity: Math.min(1.0, skinOpacity * 1.4),
    depthWrite: false,
    alphaTest: 0.05,
    side: THREE.DoubleSide,
  });
  const skinMeshes = [];
  skinGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    const lowN = obj.name.toLowerCase();
    const isBrow = lowN.includes('brow');
    const isEye = !isBrow && lowN.includes('eye');
    const origMat = obj.material;
    const hasMap = !!(origMat && origMat.map);
    const hasVCol = !!obj.geometry.attributes.color;
    const targetMat = isBrow ? browMat : (isEye ? eyeMat : skinMat);
    if (hasMap && !targetMat.map) {
      targetMat.map = origMat.map;
      targetMat.map.colorSpace = THREE.SRGBColorSpace;
      targetMat.vertexColors = false;
      targetMat.needsUpdate = true;
    } else if (!hasMap && hasVCol && !targetMat.map && !isBrow) {
      targetMat.vertexColors = true;
      targetMat.needsUpdate = true;
    }
    obj.material = targetMat;
    obj.userData.isEye = isEye;
    obj.userData.isBrow = isBrow;
    const posAttr = obj.geometry.attributes.position;
    obj.userData.restArr = new Float32Array(posAttr.array);
    skinMeshes.push(obj);
  });
  skinGroup.add(skinGltf.scene);

  // 4. 人脸歪斜辅助线 + 脊柱中轴参考线
  const faceGuides = createFaceGuides(gender === 'female');
  root.add(faceGuides);

  const spineNames = [
    ...Array.from({ length: 5 }, (_, i) => `L${5 - i}`),
    ...Array.from({ length: 12 }, (_, i) => `T${12 - i}`),
    ...Array.from({ length: 7 }, (_, i) => `C${7 - i}`),
  ];
  const axGeo = new THREE.BufferGeometry().setFromPoints(spineNames.map(() => new THREE.Vector3()));
  const spineLine = new THREE.Line(axGeo, new THREE.LineBasicMaterial({ color: 0x22d3ee }));
  spineLine.visible = false;
  root.add(spineLine);

  const rig = {
    gender,
    height: gender === 'female' ? 1.64 : 1.75,
    root,
    bonesGroup,
    musclesGroup,
    skinGroup,
    skinMat,
    eyeMat,
    browMat,
    bonesList,
    muscleMap,
    skinMeshes,
    faceGuides,
    spineLine,
    spineNames,
  };
  genderRigCache[gender] = rig;
  overlay.classList.add('hidden');
  return rig;
}

/**
 * 实时计算当前滑块融合后的所有骨骼节段增量变换与 669 块肌肉指标
 */
function getBlendedState() {
  const gStates = TWIN_DATA.genders[currentGender].states;
  const sFrom = gStates.current;
  const sTo = gStates[targetStateKey] || gStates.neutral;
  const t = morphAlpha;

  const face_and_jaw = {};
  for (const k of Object.keys(sFrom.face_and_jaw)) {
    face_and_jaw[k] = lerp(sFrom.face_and_jaw[k], sTo.face_and_jaw[k], t);
  }

  const bone_deltas = {};
  for (const seg of Object.keys(sFrom.bone_deltas)) {
    const dA = sFrom.bone_deltas[seg];
    const dB = sTo.bone_deltas[seg];
    _qA.set(...dA.dq);
    _qB.set(...dB.dq);
    _qOut.copy(_qA).slerp(_qB, t);
    bone_deltas[seg] = {
      p0: dA.p0,
      p1: [lerp(dA.p1[0], dB.p1[0], t), lerp(dA.p1[1], dB.p1[1], t), lerp(dA.p1[2], dB.p1[2], t)],
      dq: new THREE.Quaternion(_qOut.x, _qOut.y, _qOut.z, _qOut.w),
    };
  }

  const muscles = {};
  for (const meta of TWIN_DATA.muscle_catalog) {
    const a = sFrom.muscles[meta.id];
    const b = sTo.muscles[meta.id];
    muscles[meta.id] = {
      delta_pct: lerp(a[0], b[0], t),
      tension_index: lerp(a[1], b[1], t),
      length_mm: lerp(a[2], b[2], t),
      neutral_mm: a[3],
      status_code: t < 0.5 ? a[4] : b[4],
      status_zh: t < 0.5 ? a[5] : b[5],
    };
  }
  return { face_and_jaw, bone_deltas, muscles };
}

/**
 * 将刚体节段增量变换作用于单个三维点
 */
function transformPointBySeg(ptVec, delta, outVec) {
  outVec.set(ptVec.x - delta.p0[0], ptVec.y - delta.p0[1], ptVec.z - delta.p0[2]);
  outVec.applyQuaternion(delta.dq);
  outVec.x += delta.p1[0];
  outVec.y += delta.p1[1];
  outVec.z += delta.p1[2];
  return outVec;
}

/**
 * 刷新整个 3D 场景（骨骼变形 + 669 块真实肌肉变形与着色 + 皮肤脸歪形变 + UI 榜单）
 */
function refreshAll() {
  if (!activeRig || !TWIN_DATA) return;
  latestBlended = getBlendedState();
  const { bone_deltas, face_and_jaw, muscles } = latestBlended;

  // 1. 驱动全部 300+ 真实医学骨骼/椎间盘位姿
  for (const bMesh of activeRig.bonesList) {
    const d = bone_deltas[bMesh.userData.seg] || bone_deltas.pelvis;
    transformPointBySeg(bMesh.userData.restPos, d, _v0);
    bMesh.position.copy(_v0);
    bMesh.quaternion.copy(d.dq).multiply(bMesh.userData.restQuat);
  }

  // 2. 驱动脊柱中轴参考线
  const axAttr = activeRig.spineLine.geometry.attributes.position;
  activeRig.spineNames.forEach((sName, idx) => {
    const p1 = bone_deltas[sName].p1;
    axAttr.setXYZ(idx, p1[0], p1[1], p1[2]);
  });
  axAttr.needsUpdate = true;

  // 3. 驱动 100% 全部 669 块独立肌肉网格变形、显隐、红蓝热力着色与选中高亮
  let visibleCount = 0;
  for (const meta of TWIN_DATA.muscle_catalog) {
    const mesh = activeRig.muscleMap[meta.id];
    if (!mesh) continue;
    const mt = muscles[meta.id];

    let vis = layerVisibility[meta.layer] && (activeRegion === 'all' || meta.region === activeRegion);
    if (hiddenMuscles.has(meta.id)) vis = false;
    if (isolatedMuscleId) vis = (meta.id === isolatedMuscleId);
    mesh.visible = vis;
    if (!vis) continue;
    visibleCount++;

    // 以中段骨骼为主、两端骨骼加权融合，确保胸大肌/斜方肌/背阔肌等跨关节大肌肉与胸廓骨骼 100% 贴合无错位
    const dS = bone_deltas[meta.seg_start] || bone_deltas.pelvis;
    const dE = bone_deltas[meta.seg_end] || bone_deltas.pelvis;
    const dM = bone_deltas[meta.seg_mid] || dS;
    transformPointBySeg(mesh.userData.restPos, dS, _v0);
    transformPointBySeg(mesh.userData.restPos, dE, _v1);
    transformPointBySeg(mesh.userData.restPos, dM, _v2);
    mesh.position.set(
      _v0.x * 0.25 + _v2.x * 0.50 + _v1.x * 0.25,
      _v0.y * 0.25 + _v2.y * 0.50 + _v1.y * 0.25,
      _v0.z * 0.25 + _v2.z * 0.50 + _v1.z * 0.25
    );
    _qOut.copy(dS.dq).slerp(dE.dq, 0.5).slerp(dM.dq, 0.45);
    mesh.quaternion.copy(_qOut).multiply(mesh.userData.restQuat);

    // 实时刷红/蓝热力颜色 + 肌肉整体透明度透视（支持边看脊柱骨头边看红蓝肌肉）
    const hex = getMuscleColorHex(mt.delta_pct, mt.tension_index);
    mesh.material.color.setHex(hex);
    const isSel = selectedMuscleId === meta.id;
    const isHov = hoveredMuscleId === meta.id;
    const effOpacity = (isSel || isHov) ? Math.max(0.85, muscleOpacity) : muscleOpacity;
    const isTrans = effOpacity < 0.99;
    if (mesh.material.transparent !== isTrans) {
      mesh.material.transparent = isTrans;
      mesh.material.depthWrite = !isTrans;
      mesh.material.needsUpdate = true;
    }
    mesh.material.opacity = effOpacity;
    if (muscleOpacity <= 0.01 && !isSel) {
      mesh.visible = false;
    }
    mesh.material.emissive.setHex(isSel ? 0x38bdf8 : (isHov ? 0xfbbf24 : 0x000000));
    mesh.material.emissiveIntensity = isSel ? 0.55 : (isHov ? 0.35 : 0.0);
  }
  document.getElementById('visibleCountBadge').textContent = `${visibleCount} / ${TWIN_DATA.muscle_catalog.length} 块肌肉`;

  // 4. 驱动高精度 MakeHuman 亚洲人脸与全身皮肤外皮层（>=95% 切实体看脸模式并自动隐藏底层骨骼肌肉，彻底零穿模！）
  const isSolidSkin = skinOpacity >= 0.95;
  if (activeRig.skinMat.transparent === isSolidSkin) {
    activeRig.skinMat.transparent = !isSolidSkin;
    activeRig.skinMat.depthWrite = isSolidSkin;
    activeRig.skinMat.needsUpdate = true;
  }
  activeRig.skinMat.opacity = isSolidSkin ? 1.0 : skinOpacity;
  activeRig.bonesGroup.visible = !isSolidSkin && document.getElementById('chkBones').checked;
  activeRig.musclesGroup.visible = !isSolidSkin;
  if (activeRig.eyeMat) {
    activeRig.eyeMat.opacity = skinOpacity >= 0.55 ? 1.0 : Math.min(1.0, skinOpacity * 1.6);
  }
  if (activeRig.browMat) {
    activeRig.browMat.opacity = Math.min(1.0, skinOpacity * 1.35);
  }
  activeRig.skinGroup.visible = skinOpacity > 0.01;
  if (skinOpacity > 0.01) {
    const H = activeRig.height;
    const headBaseY = H * 0.875;
    const shiftX = (face_and_jaw.mandible_shift_x_mm || 0) / 1000.0;
    const jawRoll = THREE.MathUtils.degToRad(face_and_jaw.mandible_roll_deg || 0);
    const eyeRoll = THREE.MathUtils.degToRad(face_and_jaw.eye_roll_deg || 0);
    const mouthRoll = THREE.MathUtils.degToRad(face_and_jaw.mouth_roll_deg || 0);
    const volL = face_and_jaw.masseter_volume_left || 1.0;
    const volR = face_and_jaw.masseter_volume_right || 1.0;

    const sScale = H / 1.75;
    const smooth01 = (t) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c); };
    // 躯干中轴连续 LBS 节点表（从骨盆到颅骨 C1 连续平滑插值，彻底消灭任何横切阶梯/背部翅膀断层！）
    const spineStops = [
      [0.48, bone_deltas.pelvis],
      [0.56, bone_deltas.L3 || bone_deltas.pelvis],
      [0.64, bone_deltas.T10 || bone_deltas.pelvis],
      [0.73, bone_deltas.T5 || bone_deltas.pelvis],
      [0.805, bone_deltas.T1 || bone_deltas.T5 || bone_deltas.pelvis],
      [0.855, bone_deltas.C4 || bone_deltas.T1 || bone_deltas.pelvis],
      [0.895, bone_deltas.skull || bone_deltas.C4 || bone_deltas.pelvis],
    ];
    const _vArm = new THREE.Vector3();
    const _vLeg = new THREE.Vector3();
    const _vTmpA = new THREE.Vector3();
    const _vTmpB = new THREE.Vector3();

    const evalSpinePos = (pt, yn, out) => {
      if (yn <= spineStops[0][0]) return transformPointBySeg(pt, spineStops[0][1], out);
      const last = spineStops.length - 1;
      if (yn >= spineStops[last][0]) return transformPointBySeg(pt, spineStops[last][1], out);
      for (let k = 0; k < last; k++) {
        const y0 = spineStops[k][0], y1 = spineStops[k + 1][0];
        if (yn >= y0 && yn <= y1) {
          const w = smooth01((yn - y0) / (y1 - y0));
          transformPointBySeg(pt, spineStops[k][1], _vTmpA);
          transformPointBySeg(pt, spineStops[k + 1][1], _vTmpB);
          return out.lerpVectors(_vTmpA, _vTmpB, w);
        }
      }
      return transformPointBySeg(pt, spineStops[0][1], out);
    };

    const evalArmPos = (pt, yn, sd, out) => {
      const dHum = bone_deltas[`humerus_${sd}`] || bone_deltas.T1;
      const dFa  = bone_deltas[`forearm_${sd}`] || dHum;
      const dHd  = bone_deltas[`hand_${sd}`] || dFa;
      if (yn >= 0.65) return transformPointBySeg(pt, dHum, out);
      if (yn >= 0.59) {
        const w = smooth01((0.65 - yn) / 0.06);
        transformPointBySeg(pt, dHum, _vTmpA);
        transformPointBySeg(pt, dFa, _vTmpB);
        return out.lerpVectors(_vTmpA, _vTmpB, w);
      }
      if (yn >= 0.50) return transformPointBySeg(pt, dFa, out);
      if (yn >= 0.45) {
        const w = smooth01((0.50 - yn) / 0.05);
        transformPointBySeg(pt, dFa, _vTmpA);
        transformPointBySeg(pt, dHd, _vTmpB);
        return out.lerpVectors(_vTmpA, _vTmpB, w);
      }
      return transformPointBySeg(pt, dHd, out);
    };

    const evalLegPos = (pt, yn, sd, out) => {
      const dPel = bone_deltas.pelvis;
      const dFem = bone_deltas[`femur_${sd}`] || dPel;
      const dTib = bone_deltas[`tibia_${sd}`] || dFem;
      if (yn >= 0.50) return transformPointBySeg(pt, dPel, out);
      if (yn >= 0.44) {
        const w = smooth01((0.50 - yn) / 0.06);
        transformPointBySeg(pt, dPel, _vTmpA);
        transformPointBySeg(pt, dFem, _vTmpB);
        return out.lerpVectors(_vTmpA, _vTmpB, w);
      }
      if (yn >= 0.30) return transformPointBySeg(pt, dFem, out);
      if (yn >= 0.24) {
        const w = smooth01((0.30 - yn) / 0.06);
        transformPointBySeg(pt, dFem, _vTmpA);
        transformPointBySeg(pt, dTib, _vTmpB);
        return out.lerpVectors(_vTmpA, _vTmpB, w);
      }
      return transformPointBySeg(pt, dTib, out);
    };

    for (const sMesh of activeRig.skinMeshes) {
      const posAttr = sMesh.geometry.attributes.position;
      const rest = sMesh.userData.restArr;
      for (let i = 0; i < posAttr.count; i++) {
        const rx = rest[i * 3];
        const ry = rest[i * 3 + 1];
        const rz = rest[i * 3 + 2];
        const yn = ry / H;
        _v2.set(rx, ry, rz);

        if (yn < 0.48 && Math.abs(rx) <= 0.20 * sScale) {
          // 双下肢（含骨盆->大腿->小腿平滑过渡，以及左右股骨跨中线柔和混合）
          const sd = rx >= 0 ? 'left' : 'right';
          evalLegPos(_v2, yn, sd, _v0);
        } else {
          // 连续脊柱主干（零横切阶梯！）
          evalSpinePos(_v2, yn, _v0);

          // 手臂区域平滑混合（在腋下 |rx| ∈ [0.165s, 0.225s] 做光滑渐变，彻底消灭腋下竖直断层！）
          const ax = Math.abs(rx);
          if (yn >= 0.34 && yn <= 0.84 && ax > 0.165 * sScale) {
            const sd = rx >= 0 ? 'left' : 'right';
            const wX = smooth01((ax - 0.165 * sScale) / (0.060 * sScale));
            const wTop = smooth01((0.84 - yn) / 0.06);
            const wBot = smooth01((yn - 0.34) / 0.05);
            const wArm = wX * wTop * wBot;
            if (wArm > 0.001) {
              evalArmPos(_v2, yn, sd, _vArm);
              _v0.lerp(_vArm, wArm);
            }
          }
          // 骨盆以下过渡到双腿
          if (yn < 0.50 && yn >= 0.44 && ax <= 0.20 * sScale) {
            const sd = rx >= 0 ? 'left' : 'right';
            evalLegPos(_v2, yn, sd, _vLeg);
            _v0.lerp(_vLeg, smooth01((0.50 - yn) / 0.06));
          }
        }

        // 面部区精细“脸歪 / 大小脸”顶点偏移
        if (ry >= headBaseY && rz > 0.0) {
          const fy = ry - (H * 0.935); // 相对眼眶中线高度
          if (fy < -0.015) {
            // 下颌与下脸偏斜（放大 1.6x 方便清晰观察）
            const w = Math.min(1.0, (-0.015 - fy) / 0.075);
            const sw = w * w * (3 - 2 * w);
            _v0.x += shiftX * 1.6 * sw;
            _v0.y += rx * Math.sin(jawRoll * 1.35) * sw;
          }
          // 咬肌外廓大小脸
          if (fy < 0.0 && fy > -0.085 && Math.abs(rx) > 0.035) {
            const mw = Math.exp(-(((fy + 0.042) / 0.032) ** 2));
            const sv = rx > 0 ? volL : volR;
            _v0.x += Math.sign(rx) * (sv - 1.0) * 0.028 * mw;
          }
          // 眉眼与口角倾角
          if (fy >= -0.005 && fy < 0.045) {
            _v0.y += rx * Math.sin(eyeRoll * 1.3);
          } else if (fy > -0.068 && fy < -0.028 && Math.abs(rx) < 0.045) {
            _v0.y += rx * Math.sin(mouthRoll * 1.4);
          }
        }
        posAttr.setXYZ(i, _v0.x, _v0.y, _v0.z);
      }
      posAttr.needsUpdate = true;
      sMesh.geometry.computeVertexNormals();
    }
  }

  // 5. 更新临床人脸歪斜辅助线（精准对齐眼眶、嘴角与下颌）
  const dSkull = bone_deltas.skull;
  const { eyeLine, mouthLine, jawLine, s } = activeRig.faceGuides.userData;
  activeRig.faceGuides.position.set(dSkull.p1[0], dSkull.p1[1] - 0.115 * s, dSkull.p1[2] + 0.028 * s);
  activeRig.faceGuides.quaternion.copy(dSkull.dq);
  const setL = (line, p1, p2) => {
    const a = line.geometry.attributes.position;
    a.setXYZ(0, ...p1); a.setXYZ(1, ...p2); a.needsUpdate = true;
  };
  const ey = 0.068 * s * Math.sin(THREE.MathUtils.degToRad(face_and_jaw.eye_roll_deg || 0) * 1.3);
  setL(eyeLine, [-0.068 * s, 0.015 * s - ey, 0.115 * s], [0.068 * s, 0.015 * s + ey, 0.115 * s]);
  const my = 0.052 * s * Math.sin(THREE.MathUtils.degToRad(face_and_jaw.mouth_roll_deg || 0) * 1.4);
  setL(mouthLine, [-0.052 * s, -0.048 * s - my, 0.115 * s], [0.052 * s, -0.048 * s + my, 0.115 * s]);
  const jx = ((face_and_jaw.mandible_shift_x_mm || 0) / 1000.0) * 1.6;
  const jy = 0.072 * s * Math.sin(THREE.MathUtils.degToRad(face_and_jaw.mandible_roll_deg || 0) * 1.35);
  setL(jawLine, [-0.072 * s + jx, -0.082 * s - jy, 0.095 * s], [0.072 * s + jx, -0.082 * s + jy, 0.095 * s]);

  renderSummaryCards(face_and_jaw, bone_deltas);
  renderMuscleList();
  if (selectedMuscleId) renderSelectedDetail(selectedMuscleId);
}

function renderSummaryCards(fj, bone_deltas) {
  const shDiffMm = Math.round((bone_deltas.clavicle_left.p1[1] - bone_deltas.clavicle_right.p1[1]) * 1000);
  const shText = Math.abs(shDiffMm) < 2 ? '双肩基本水平' : (shDiffMm > 0 ? `左肩高于右肩 ${shDiffMm}mm` : `右肩高于左肩 ${Math.abs(shDiffMm)}mm`);
  const jawShift = fj.mandible_shift_x_mm.toFixed(1);
  const jawText = Math.abs(fj.mandible_shift_x_mm) < 0.4 ? '下颌居中' : (fj.mandible_shift_x_mm < 0 ? `偏右 ${Math.abs(jawShift)}mm` : `偏左 ${jawShift}mm`);

  let tMax = 0;
  const sacX = bone_deltas.sacrum.p1[0];
  for (let i = 1; i <= 12; i++) {
    const dx = (bone_deltas[`T${i}`].p1[0] - sacX) * 1000;
    if (Math.abs(dx) > Math.abs(tMax)) tMax = dx;
  }

  const hCm = TWIN_DATA.anthropometry ? Math.round(TWIN_DATA.anthropometry.height_cm) : 181;
  const wKg = TWIN_DATA.anthropometry ? Math.round(TWIN_DATA.anthropometry.weight_kg) : 72;
  const cards = [
    { k: '当前模型与实测体格', v: `${currentGender === 'male' ? `♂ 男性 ${hCm}cm/${wKg}kg` : `♀ 女性 ${Math.round(hCm * 0.937)}cm`} · ${TWIN_DATA.muscle_catalog.length} 肌` },
    { k: '脸型与下颌偏移', v: `${jawText} · 倾角 ${fj.mandible_roll_deg.toFixed(1)}°` },
    { k: '颈椎头前引 / 胸弯', v: `前移 ${fj.head_forward_shift_mm.toFixed(0)}mm · 胸${tMax < 0 ? '右' : '左'}凸` },
    { k: '高低肩评估', v: shText },
  ];
  document.getElementById('bodySummaryGrid').innerHTML = cards
    .map((c) => `<div class="sum-card"><div class="sum-k">${c.k}</div><div class="sum-v">${c.v}</div></div>`)
    .join('');
}

function renderMuscleList() {
  const wrap = document.getElementById('muscleList');
  const { muscles } = latestBlended;
  const q = searchQuery.trim().toLowerCase();

  const filtered = TWIN_DATA.muscle_catalog.filter((m) => {
    if (!(layerVisibility[m.layer] && (activeRegion === 'all' || m.region === activeRegion))) return false;
    if (q) {
      return m.name_zh.toLowerCase().includes(q) || m.name_en.toLowerCase().includes(q);
    }
    // 默认排行过滤掉滑囊/腱鞘等非收缩附属件（搜索时仍可全量搜到，3D画面100%完整保留）
    const low = m.name_en.toLowerCase();
    if (low.includes('bursa') || low.includes('retinaculum') || low.includes('sheath') || low.includes('tendinous ring') || low.includes('tarsus')) return false;
    return true;
  });

  if (activeTab === 'asym') {
    const pairs = {};
    for (const m of filtered) {
      if (m.side !== 'left' && m.side !== 'right') continue;
      pairs[m.group_key] = pairs[m.group_key] || {};
      pairs[m.group_key][m.side] = { meta: m, metric: muscles[m.id] };
    }
    const items = Object.values(pairs)
      .filter((p) => p.left && p.right)
      .map((p) => ({ diff: Math.abs(p.left.metric.delta_pct - p.right.metric.delta_pct), left: p.left, right: p.right }))
      .sort((a, b) => b.diff - a.diff);

    wrap.innerHTML = items.slice(0, 60).map((it) => {
      const baseZh = it.left.meta.name_zh.replace(/^左侧/, '');
      const focusId = Math.abs(it.left.metric.delta_pct) > Math.abs(it.right.metric.delta_pct) ? it.left.meta.id : it.right.meta.id;
      return `
        <div class="m-item ${selectedMuscleId === focusId ? 'selected' : ''}" data-mid="${focusId}">
          <div>
            <div class="m-item-name">${baseZh}</div>
            <div class="m-item-sub">左 ${it.left.metric.delta_pct >= 0 ? '+' : ''}${it.left.metric.delta_pct.toFixed(1)}% / 右 ${it.right.metric.delta_pct >= 0 ? '+' : ''}${it.right.metric.delta_pct.toFixed(1)}%</div>
          </div>
          <div class="m-item-val val-asym">差 ${it.diff.toFixed(1)}%</div>
        </div>`;
    }).join('');
  } else {
    const sorted = [...filtered].sort((a, b) => {
      const va = muscles[a.id].delta_pct;
      const vb = muscles[b.id].delta_pct;
      return activeTab === 'short' ? va - vb : vb - va;
    });
    wrap.innerHTML = sorted.slice(0, 80).map((m) => {
      const mt = muscles[m.id];
      const cls = mt.delta_pct < -0.5 ? 'val-short' : (mt.delta_pct > 0.5 ? 'val-long' : '');
      const hidTag = hiddenMuscles.has(m.id) ? ' [已隐藏]' : '';
      return `
        <div class="m-item ${selectedMuscleId === m.id ? 'selected' : ''}" data-mid="${m.id}">
          <div>
            <div class="m-item-name">${m.name_zh}${hidTag}</div>
            <div class="m-item-sub">${REGION_ZH[m.region]} · ${LAYER_ZH[m.layer]} · 紧张度 ${mt.tension_index.toFixed(0)}</div>
          </div>
          <div class="m-item-val ${cls}">${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(1)}%</div>
        </div>`;
    }).join('');
  }

  wrap.querySelectorAll('.m-item').forEach((el) => {
    el.addEventListener('click', () => selectMuscle(el.dataset.mid, true));
  });
}

function renderSelectedDetail(mid) {
  const meta = TWIN_DATA.muscle_catalog.find((m) => m.id === mid);
  if (!meta) return;
  const mt = latestBlended.muscles[mid];
  // 查找同组左右对侧
  const peerL = TWIN_DATA.muscle_catalog.find((x) => x.group_key === meta.group_key && x.side === 'left');
  const peerR = TWIN_DATA.muscle_catalog.find((x) => x.group_key === meta.group_key && x.side === 'right');

  document.getElementById('muscleDetailEmpty').classList.add('hidden');
  document.getElementById('muscleDetailCard').classList.remove('hidden');

  document.getElementById('dNameZh').textContent = meta.name_zh;
  document.getElementById('dNameEn').textContent = `${meta.name_en} · ${LAYER_ZH[meta.layer]}`;
  document.getElementById('dRegionBadge').textContent = REGION_ZH[meta.region];

  document.getElementById('btnIsolateSelected').textContent = isolatedMuscleId === mid ? '退出孤立查看' : '孤立只看此肌';

  const pill = document.getElementById('dStatusPill');
  pill.textContent = mt.status_zh;
  pill.className = 'status-pill';
  if (mt.delta_pct <= -0.8) pill.classList.add('short');
  else if (mt.status_code === 'long_tight') pill.classList.add('long-tight');
  else if (mt.delta_pct >= 0.8) pill.classList.add('long');
  else pill.classList.add('ok');

  const dPctEl = document.getElementById('dDeltaPct');
  dPctEl.textContent = `${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(2)}%`;
  dPctEl.style.color = mt.delta_pct < -0.5 ? '#f87171' : (mt.delta_pct > 0.5 ? '#60a5fa' : '#e2e8f0');

  document.getElementById('dTension').textContent = `${mt.tension_index.toFixed(0)} / 100`;
  document.getElementById('dLengthMm').textContent = `${mt.length_mm.toFixed(0)} / ${mt.neutral_mm.toFixed(0)} mm`;
  document.getElementById('dDesc').textContent = meta.desc;

  const setBar = (barId, valId, v) => {
    const pct = Math.min(100, Math.abs(v) * 8 + 8);
    const bar = document.getElementById(barId);
    bar.style.width = `${pct}%`;
    bar.style.background = v < -0.5 ? '#f87171' : (v > 0.5 ? '#60a5fa' : '#94a3b8');
    document.getElementById(valId).textContent = `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
  };
  if (peerL && peerR) {
    setBar('lrBarLeft', 'lrValLeft', latestBlended.muscles[peerL.id].delta_pct);
    setBar('lrBarRight', 'lrValRight', latestBlended.muscles[peerR.id].delta_pct);
  }
}

function selectMuscle(mid, flyCamera = false) {
  selectedMuscleId = mid;
  if (hiddenMuscles.has(mid)) {
    hiddenMuscles.delete(mid);
    updateHiddenBadge();
  }
  refreshAll();
  if (flyCamera && activeRig && activeRig.muscleMap[mid]) {
    const mesh = activeRig.muscleMap[mid];
    const target = mesh.position.clone();
    const meta = mesh.userData.meta;
    const dist = meta.region === 'face_jaw' ? 0.36 : (meta.region === 'neck' ? 0.52 : 0.90);
    const zSign = target.z < -0.015 ? -1 : 1;
    camLerpTarget = { pos: target.clone().add(new THREE.Vector3(target.x * 1.2, 0.04, zSign * dist)), target };
  }
}

function updateHiddenBadge() {
  const btn = document.getElementById('btnRestoreHidden');
  const n = hiddenMuscles.size + (isolatedMuscleId ? 1 : 0);
  if (n > 0) {
    btn.classList.remove('hidden');
    btn.textContent = `恢复全部显示 (${hiddenMuscles.size})`;
  } else {
    btn.classList.add('hidden');
  }
}

function getHitMuscleId(event) {
  if (!activeRig) return null;
  const rect = renderer.domElement.getBoundingClientRect();
  mouseNDC.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  mouseNDC.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(mouseNDC, camera);
  const visMeshes = Object.values(activeRig.muscleMap).filter((m) => m.visible);
  const hits = raycaster.intersectObjects(visMeshes, false);
  return hits.length > 0 ? hits[0].object.userData.muscleId : null;
}

function onPointerMove(event) {
  if (!activeRig || !latestBlended) return;
  const hitId = getHitMuscleId(event);
  const tip = document.getElementById('hover-tooltip');
  if (hitId) {
    renderer.domElement.style.cursor = 'pointer';
    const meta = activeRig.muscleMap[hitId].userData.meta;
    const mt = latestBlended.muscles[hitId];
    const tag = mt.delta_pct < -0.8 ? '缩短偏紧' : (mt.delta_pct > 0.8 ? '被拉长' : '中立');
    tip.innerHTML = `<strong>${meta.name_zh}</strong> <span style="color:#94a3b8">(${meta.name_en})</span><br/>ΔL: <strong>${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(1)}%</strong> · ${tag}`;
    tip.style.left = `${event.clientX + 14}px`;
    tip.style.top = `${event.clientY + 14}px`;
    tip.classList.remove('hidden');
  } else {
    renderer.domElement.style.cursor = 'grab';
    tip.classList.add('hidden');
  }

  if (hitId !== hoveredMuscleId) {
    const prev = hoveredMuscleId;
    hoveredMuscleId = hitId;
    if (prev && activeRig.muscleMap[prev] && selectedMuscleId !== prev) {
      activeRig.muscleMap[prev].material.emissive.setHex(0x000000);
      activeRig.muscleMap[prev].material.emissiveIntensity = 0.0;
    }
    if (hitId && activeRig.muscleMap[hitId] && selectedMuscleId !== hitId) {
      activeRig.muscleMap[hitId].material.emissive.setHex(0xfbbf24);
      activeRig.muscleMap[hitId].material.emissiveIntensity = 0.35;
    }
  }
}

let isDraggingViewport = false;
let pointerDownXY = { x: 0, y: 0 };
let isDraggingScrollbar = false;

/**
 * 3D 画布双模平移控制系统：
 * 1. 按住 左 Ctrl（或任意 Ctrl）+ 鼠标左键拖动 = 上下左右平移视角（松开恢复左键 3D 旋转；右键也始终支持平移）
 * 2. 右侧竖向滚动条（头 ↔ 足）+ 底部横向滚动条（左 ↔ 右），放大任意部位后可像网页滚动条一样拉动定位，并与 3D 视角实时双向同步！
 */
function setupViewportNavigationControls(canvas) {
  const hintPill = document.getElementById('navHintPill');
  const setPanMode = (active) => {
    if (!controls) return;
    controls.mouseButtons.LEFT = active ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    document.body.classList.toggle('pan-mode', active);
    if (hintPill) {
      hintPill.classList.toggle('pan-active', active);
      hintPill.innerHTML = active
        ? '🖐 <strong>平移模式已开启</strong>：按住鼠标左键上下左右拖动画布（松开 Ctrl 恢复 3D 旋转）'
        : '左键 3D 旋转 · 滚轮缩放 · <strong>Ctrl + 左键</strong> / 右键 / 右下滚动条 上下左右平移';
    }
  };

  window.addEventListener('keydown', (e) => {
    if (e.code === 'ControlLeft' || e.key === 'Control') {
      setPanMode(true);
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'ControlLeft' || e.key === 'Control') {
      setPanMode(false);
    }
  });
  window.addEventListener('blur', () => {
    setPanMode(false);
    document.body.classList.remove('pan-dragging');
  });

  canvas.addEventListener('pointerdown', (e) => {
    pointerDownXY = { x: e.clientX, y: e.clientY };
    isDraggingViewport = false;
    if (e.ctrlKey) {
      setPanMode(true);
      document.body.classList.add('pan-dragging');
    }
    // 用户开始手动拖拽或平移时停止预设镜头插值动画
    camLerpTarget = null;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.buttons > 0) {
      const dx = e.clientX - pointerDownXY.x;
      const dy = e.clientY - pointerDownXY.y;
      if (Math.hypot(dx, dy) > 4) isDraggingViewport = true;
    }
  });
  window.addEventListener('pointerup', () => {
    document.body.classList.remove('pan-dragging');
  });

  // 初始化右侧竖向滚动条 & 底部横向滚动条交互
  const railY = document.getElementById('viewScrollYRail');
  const thumbY = document.getElementById('viewScrollYThumb');
  const railX = document.getElementById('viewScrollXRail');
  const thumbX = document.getElementById('viewScrollXThumb');

  const getYBounds = () => {
    const H = activeRig ? activeRig.height : 1.75;
    return { minY: 0.04, maxY: H * 0.985 };
  };
  const X_RANGE = 0.58; // 左右最大平移 ±58cm

  const getCamRightHorizontal = () => {
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    right.y = 0;
    if (right.lengthSq() < 1e-6) right.set(1, 0, 0);
    else right.normalize();
    return right;
  };

  const applyScrollY = (frac) => {
    const f = Math.max(0, Math.min(1, frac));
    const { minY, maxY } = getYBounds();
    const newY = maxY - f * (maxY - minY);
    const dy = newY - controls.target.y;
    camLerpTarget = null;
    controls.target.y += dy;
    camera.position.y += dy;
    controls.update();
    syncViewportScrollbars();
  };

  const applyScrollX = (frac) => {
    const f = Math.max(0, Math.min(1, frac));
    const desiredOffset = (f - 0.5) * 2.0 * X_RANGE;
    const right = getCamRightHorizontal();
    const currOffset = controls.target.x * right.x + controls.target.z * right.z;
    const delta = desiredOffset - currOffset;
    camLerpTarget = null;
    controls.target.addScaledVector(right, delta);
    camera.position.addScaledVector(right, delta);
    controls.update();
    syncViewportScrollbars();
  };

  const bindAxisScrollbar = (rail, thumb, isVertical, onApply) => {
    if (!rail || !thumb) return;
    let dragging = false;
    let grabOffset = 0;

    const fracFromClient = (clientPos, useGrabOffset) => {
      const rect = rail.getBoundingClientRect();
      const thumbLen = isVertical ? thumb.offsetHeight : thumb.offsetWidth;
      const trackSpan = Math.max(1, (isVertical ? rect.height : rect.width) - thumbLen);
      const rel = (clientPos - (isVertical ? rect.top : rect.left)) - (useGrabOffset ? grabOffset : thumbLen * 0.5);
      return Math.max(0, Math.min(1, rel / trackSpan));
    };

    thumb.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dragging = true;
      isDraggingScrollbar = true;
      thumb.classList.add('dragging');
      const tRect = thumb.getBoundingClientRect();
      grabOffset = isVertical ? (e.clientY - tRect.top) : (e.clientX - tRect.left);
      thumb.setPointerCapture(e.pointerId);
    });
    thumb.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      onApply(fracFromClient(isVertical ? e.clientY : e.clientX, true));
    });
    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      isDraggingScrollbar = false;
      thumb.classList.remove('dragging');
    };
    thumb.addEventListener('pointerup', endDrag);
    thumb.addEventListener('pointercancel', endDrag);

    rail.addEventListener('pointerdown', (e) => {
      if (e.target === thumb) return;
      e.preventDefault();
      onApply(fracFromClient(isVertical ? e.clientY : e.clientX, false));
    });
  };

  bindAxisScrollbar(railY, thumbY, true, applyScrollY);
  bindAxisScrollbar(railX, thumbX, false, applyScrollX);

  window.__syncViewportScrollbars = () => {
    if (!railY || !thumbY || !railX || !thumbX || !controls || !camera) return;
    const { minY, maxY } = getYBounds();
    const dist = camera.position.distanceTo(controls.target);
    // 随缩放距离动态调整滑块比例（越放大滑块越短，与网页放大体验完全一致！）
    const zoomRatio = Math.max(0.14, Math.min(0.68, dist / 3.4));

    const rY = railY.clientHeight;
    if (rY > 20) {
      const hThumb = Math.max(32, Math.round(rY * zoomRatio));
      const fracY = Math.max(0, Math.min(1, (maxY - controls.target.y) / Math.max(0.1, maxY - minY)));
      thumbY.style.height = `${hThumb}px`;
      thumbY.style.top = `${Math.round(fracY * (rY - hThumb))}px`;
    }

    const rX = railX.clientWidth;
    if (rX > 20) {
      const wThumb = Math.max(44, Math.round(rX * zoomRatio));
      const right = getCamRightHorizontal();
      const currOffset = controls.target.x * right.x + controls.target.z * right.z;
      const fracX = Math.max(0, Math.min(1, 0.5 + currOffset / (2.0 * X_RANGE)));
      thumbX.style.width = `${wThumb}px`;
      thumbX.style.left = `${Math.round(fracX * (rX - wThumb))}px`;
    }
  };
}

function syncViewportScrollbars() {
  if (window.__syncViewportScrollbars) window.__syncViewportScrollbars();
}

function onPointerClick(event) {
  if (event.ctrlKey || isDraggingViewport) return;
  const hitId = getHitMuscleId(event);
  if (hitId) selectMuscle(hitId, false);
}

function getCamPreset(camKey) {
  const s = currentGender === 'female' ? 0.937 : 1.0;
  const map = {
    full:          { pos: [0.0, 0.96 * s, 3.05], target: [0.0, 0.88 * s, 0.0] },
    face:          { pos: [0.0, 1.63 * s, 0.56], target: [0.0, 1.61 * s, 0.03] },
    neck_shoulder: { pos: [0.16, 1.50 * s, 0.85], target: [0.0, 1.43 * s, 0.0] },
    spine:         { pos: [0.35, 1.22 * s, -1.08], target: [0.0, 1.16 * s, 0.0] },
    pelvis_legs:   { pos: [0.0, 0.54 * s, 1.68], target: [0.0, 0.48 * s, 0.0] },
    back:          { pos: [0.0, 0.96 * s, -3.02], target: [0.0, 0.88 * s, 0.0] },
  };
  return map[camKey] || map.full;
}

async function switchGender(gender) {
  currentGender = gender;
  document.querySelectorAll('.gender-btn').forEach((b) => b.classList.toggle('active', b.dataset.gender === gender));
  if (activeRig) scene.remove(activeRig.root);
  activeRig = await loadGenderRig(gender);
  scene.add(activeRig.root);
  // 同步当前开关状态
  activeRig.bonesGroup.visible = document.getElementById('chkBones').checked;
  activeRig.faceGuides.visible = document.getElementById('chkFaceGuides').checked;
  activeRig.spineLine.visible = document.getElementById('chkWireSpine').checked;
  refreshAll();
}

function bindUI() {
  document.querySelectorAll('.gender-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.gender !== currentGender) switchGender(btn.dataset.gender);
    });
  });

  document.querySelectorAll('.cam-btn[data-cam]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.cam-btn[data-cam]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      // 切到「人脸/脸歪」特写时，若当前皮肤太透明则自动拉高至 96% 实体看清清晰五官（随时可手动拉低透视肌肉）
      if (btn.dataset.cam === 'face' && skinOpacity < 0.75) {
        skinOpacity = 0.96;
        const sl = document.getElementById('skinOpacity');
        if (sl) sl.value = '96';
        document.getElementById('skinOpacityVal').textContent = '96%';
        refreshAll();
      } else if (btn.dataset.cam !== 'face' && skinOpacity >= 0.95) {
        skinOpacity = 0.28;
        const sl = document.getElementById('skinOpacity');
        if (sl) sl.value = '28';
        document.getElementById('skinOpacityVal').textContent = '28%';
        refreshAll();
      }
      const p = getCamPreset(btn.dataset.cam);
      camLerpTarget = { pos: new THREE.Vector3(...p.pos), target: new THREE.Vector3(...p.target) };
    });
  });

  const skinSlider = document.getElementById('skinOpacity');
  skinSlider.addEventListener('input', () => {
    skinOpacity = Number(skinSlider.value) / 100;
    document.getElementById('skinOpacityVal').textContent = `${skinSlider.value}%`;
    refreshAll();
  });

  const muscleSlider = document.getElementById('muscleOpacity');
  muscleSlider.addEventListener('input', () => {
    muscleOpacity = Number(muscleSlider.value) / 100;
    document.getElementById('muscleOpacityVal').textContent = `${muscleSlider.value}%`;
    refreshAll();
  });

  // 一键「🦴 透视看脊柱」模式：自动将肌肉半透明虚化 + 隐藏皮肤 + 显示脊柱中轴线 + 飞向脊柱背侧特写
  const btnSpineXray = document.getElementById('btnSpineXrayMode');
  if (btnSpineXray) {
    btnSpineXray.addEventListener('click', () => {
      spineXrayMode = !spineXrayMode;
      if (spineXrayMode) {
        btnSpineXray.classList.add('active');
        btnSpineXray.textContent = '🦴 退出脊柱透视';
        skinOpacity = 0.0;
        muscleOpacity = 0.14;
        skinSlider.value = '0';
        document.getElementById('skinOpacityVal').textContent = '0%';
        muscleSlider.value = '14';
        document.getElementById('muscleOpacityVal').textContent = '14%';
        document.getElementById('chkBones').checked = true;
        document.getElementById('chkWireSpine').checked = true;
        if (activeRig) {
          activeRig.bonesGroup.visible = true;
          activeRig.spineLine.visible = true;
        }
        const p = getCamPreset('spine');
        camLerpTarget = { pos: new THREE.Vector3(...p.pos), target: new THREE.Vector3(...p.target) };
      } else {
        btnSpineXray.classList.remove('active');
        btnSpineXray.textContent = '🦴 透视看脊柱';
        skinOpacity = 0.28;
        muscleOpacity = 1.0;
        skinSlider.value = '28';
        document.getElementById('skinOpacityVal').textContent = '28%';
        muscleSlider.value = '100';
        document.getElementById('muscleOpacityVal').textContent = '100%';
        document.getElementById('chkWireSpine').checked = false;
        if (activeRig) activeRig.spineLine.visible = false;
        const p = getCamPreset('full');
        camLerpTarget = { pos: new THREE.Vector3(...p.pos), target: new THREE.Vector3(...p.target) };
      }
      refreshAll();
    });
  }

  document.getElementById('chkBones').addEventListener('change', (e) => { if (activeRig) activeRig.bonesGroup.visible = e.target.checked; });
  document.getElementById('chkFaceGuides').addEventListener('change', (e) => { if (activeRig) activeRig.faceGuides.visible = e.target.checked; });
  document.getElementById('chkWireSpine').addEventListener('change', (e) => { if (activeRig) activeRig.spineLine.visible = e.target.checked; });
  const chkLR = document.getElementById('chkLRMarkers');
  if (chkLR) {
    chkLR.addEventListener('change', (e) => {
      if (window.__lrMarkersGroup) window.__lrMarkersGroup.visible = e.target.checked;
    });
  }
  document.getElementById('chkSup').addEventListener('change', (e) => { layerVisibility.superficial = e.target.checked; refreshAll(); });
  document.getElementById('chkMid').addEventListener('change', (e) => { layerVisibility.mid = e.target.checked; refreshAll(); });
  document.getElementById('chkDeep').addEventListener('change', (e) => { layerVisibility.deep = e.target.checked; refreshAll(); });

  document.getElementById('muscleSearchInput').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderMuscleList();
  });

  document.getElementById('btnHideSelected').addEventListener('click', () => {
    if (!selectedMuscleId) return;
    hiddenMuscles.add(selectedMuscleId);
    if (isolatedMuscleId === selectedMuscleId) isolatedMuscleId = null;
    updateHiddenBadge();
    refreshAll();
  });
  document.getElementById('btnIsolateSelected').addEventListener('click', () => {
    if (!selectedMuscleId) return;
    isolatedMuscleId = isolatedMuscleId === selectedMuscleId ? null : selectedMuscleId;
    updateHiddenBadge();
    refreshAll();
  });
  document.getElementById('btnRestoreHidden').addEventListener('click', () => {
    hiddenMuscles.clear();
    isolatedMuscleId = null;
    updateHiddenBadge();
    refreshAll();
  });

  document.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      colorMode = btn.dataset.mode;
      const bar = document.getElementById('legendBar');
      const title = document.getElementById('legendTitle');
      const labels = document.getElementById('legendLabels');
      if (colorMode === 'length') {
        bar.classList.remove('tension');
        title.textContent = '肌肉长度变化（相对标准中立位 ΔL%）';
        labels.innerHTML = '<span>-10% 显著缩短（紧）</span><span>0% 中立</span><span>+10% 显著拉长（弱）</span>';
      } else {
        bar.classList.add('tension');
        title.textContent = '静力代偿紧张度（识别“短而紧”与“长而紧”加班肌）';
        labels.innerHTML = '<span>低负荷放松</span><span>50 平衡</span><span>80+ 高紧张警报</span>';
      }
      refreshAll();
    });
  });

  document.querySelectorAll('.chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      activeRegion = chip.dataset.region;
      refreshAll();
    });
  });

  document.querySelectorAll('.tab-btn').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      activeTab = tab.dataset.tab;
      renderMuscleList();
    });
  });

  const sel = document.getElementById('targetPoseSelect');
  const states = TWIN_DATA.genders.male.states;
  Object.values(states)
    .filter((s) => s.id !== 'current')
    .forEach((s) => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.name;
      sel.appendChild(opt);
    });
  targetStateKey = sel.value || 'neutral';
  document.getElementById('morphToLabel').textContent = states[targetStateKey].name.split('：')[0];
  document.getElementById('poseNoteText').textContent = states[targetStateKey].description;

  sel.addEventListener('change', () => {
    targetStateKey = sel.value;
    document.getElementById('morphToLabel').textContent = states[targetStateKey].name.split('：')[0];
    document.getElementById('poseNoteText').textContent = states[targetStateKey].description;
    refreshAll();
  });

  const morphSlider = document.getElementById('morphSlider');
  morphSlider.addEventListener('input', () => {
    morphAlpha = Number(morphSlider.value) / 100;
    document.getElementById('morphPctVal').textContent = `${morphSlider.value}%`;
    refreshAll();
  });

  const modal = document.getElementById('xrayModal');
  document.getElementById('btnShowXray').addEventListener('click', () => {
    const img = modal.querySelector('img');
    if (img) img.src = '/data/xray_alignment_check.png?t=' + Date.now();
    modal.classList.remove('hidden');
  });
  document.getElementById('btnCloseModal').addEventListener('click', () => modal.classList.add('hidden'));
  document.getElementById('modalBackdrop').addEventListener('click', () => modal.classList.add('hidden'));

  // 独立桌面端一键热刷新数据按钮（AI 调完 my_body.json 后点一下立刻生效，无需重启软件）
  const btnReload = document.getElementById('btnReloadData');
  if (btnReload) {
    btnReload.addEventListener('click', async () => {
      btnReload.textContent = '刷新中...';
      try {
        const resp = await fetch('/data/twin_data.json?t=' + Date.now());
        TWIN_DATA = await resp.json();
        document.getElementById('profileMetaText').textContent =
          `Z-Anatomy 100% 全量复刻 · ${TWIN_DATA.muscle_catalog.length} 块骨骼肌 + ${Object.keys(TWIN_DATA.bones_catalog).length} 块骨骼/软骨 · 更新 ${TWIN_DATA.generated_at}`;
        refreshAll();
        btnReload.textContent = '✓ 已更新';
        setTimeout(() => { btnReload.textContent = '🔄 刷新模型'; }, 1400);
      } catch (e) {
        btnReload.textContent = '刷新失败';
        setTimeout(() => { btnReload.textContent = '🔄 刷新模型'; }, 1800);
      }
    });
  }
}

function animate() {
  requestAnimationFrame(animate);
  if (camLerpTarget) {
    camera.position.lerp(camLerpTarget.pos, 0.10);
    controls.target.lerp(camLerpTarget.target, 0.10);
    if (camera.position.distanceTo(camLerpTarget.pos) < 0.008) camLerpTarget = null;
  }
  controls.update();
  if (!isDraggingScrollbar) syncViewportScrollbars();
  renderer.render(scene, camera);
}

async function boot() {
  initScene();
  const resp = await fetch('/data/twin_data.json?t=' + Date.now());
  TWIN_DATA = await resp.json();

  document.getElementById('profileMetaText').textContent =
    `Z-Anatomy 100% 全量复刻 · ${TWIN_DATA.muscle_catalog.length} 块骨骼肌 + ${Object.keys(TWIN_DATA.bones_catalog).length} 块骨骼/软骨 · 男女双模型`;

  bindUI();
  const urlParams = new URLSearchParams(window.location.search);
  const urlGender = urlParams.get('gender');
  if (urlParams.has('skin')) {
    const sv = Math.max(0, Math.min(100, Number(urlParams.get('skin')) || 0));
    skinOpacity = sv / 100;
    const skEl = document.getElementById('skinOpacitySlider');
    const skLbl = document.getElementById('skinOpacityVal');
    if (skEl) skEl.value = String(sv);
    if (skLbl) skLbl.textContent = `${sv}%`;
  }
  await switchGender(urlGender === 'female' ? 'female' : 'male');
  if (urlParams.get('cam') === 'back') {
    camera.position.set(0.0, 1.38, -1.25);
    controls.target.set(0.0, 1.34, 0.0);
    controls.update();
  }
  if (urlParams.get('view') === 'face') {
    skinOpacity = 0.98;
    document.getElementById('skinOpacity').value = '98';
    document.getElementById('skinOpacityVal').textContent = '98%';
    const p = getCamPreset('face');
    camera.position.set(...p.pos);
    controls.target.set(...p.target);
    refreshAll();
  }
  // 默认选中一块最核心的咬肌/翼外肌展示右侧详情
  const defM = TWIN_DATA.muscle_catalog.find((m) => m.name_en.toLowerCase().includes('masseter')) || TWIN_DATA.muscle_catalog[0];
  if (defM) selectMuscle(defM.id, false);
  animate();
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('loadingText').textContent = '加载出错：' + err.message;
});
