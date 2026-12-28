import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * 全身解剖数字孪生前端 V7
 * - 真实加载 Z-Anatomy 全部 669 块骨骼肌 + 300+ 骨骼/椎间盘 + 独立附属结构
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
const LAYER_ZH = { superficial: '表层', mid: '中层', deep: '深层', fascia: '筋膜/附属' };

// 全局状态
let TWIN_DATA = null;
let EX_DATA = null;
let appMode = 'static'; // 'static' | 'exercise'
let currentExerciseId = 'opencap_squat';
let currentExerciseCmp = 'ideal'; // 'ideal' (原始OpenCap) | 'personalized' (叠加档案基线)
let exPhaseU = 0.5;
let exPlaying = true;
let exSpeed = 0.5;
let lastFrameTimeMs = performance.now();
let equipGroup = null;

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
// 3Dbody 级四层解剖分层：默认显示表+中+深三层纯骨骼肌，隐藏遮挡视野的筋膜/滑囊/腱鞘！
const layerVisibility = { superficial: true, mid: true, deep: true, fascia: false };
let muscleOpacity = 1.0;
let spineXrayMode = false;

// Three.js 核心对象与男女双模型缓存
let scene, camera, renderer, controls, raycaster, mouseNDC;
const gltfLoader = new GLTFLoader();
const genderRigCache = {}; // { male: { root, bones, muscles, faceGuides, spineLine }, female: ... }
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
      // 中立肌肉呈温润明亮的自然解剖浅肉色（告别冷水泥灰，在无影灯下立体清晰！）
      c.setRGB(0.84, 0.60, 0.56);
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

  // 医学解剖无影灯「左右 100% 对称均衡」布光（彻底消除画面左侧背光发灰发暗的阴阳脸！）
  scene.add(new THREE.HemisphereLight(0xf1f5f9, 0x334155, 1.20));
  const frontKey = new THREE.DirectionalLight(0xffffff, 1.15);
  frontKey.position.set(0.0, 2.0, 3.2);
  scene.add(frontKey);
  const leftFill = new THREE.DirectionalLight(0xfff8f0, 0.80);
  leftFill.position.set(-2.2, 1.6, 2.0);
  scene.add(leftFill);
  const rightFill = new THREE.DirectionalLight(0xfff8f0, 0.80);
  rightFill.position.set(2.2, 1.6, 2.0);
  scene.add(rightFill);
  const backRim = new THREE.DirectionalLight(0xe2e8f0, 0.85);
  backRim.position.set(0.0, 1.8, -2.8);
  scene.add(backRim);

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

  equipGroup = createExerciseEquipmentGroup();
  equipGroup.visible = false;
  scene.add(equipGroup);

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
 * 异步加载男性或女性全套 GLB（骨骼 + 669 肌肉）并缓存
 */
async function loadGenderRig(gender) {
  if (genderRigCache[gender]) return genderRigCache[gender];

  const overlay = document.getElementById('loadingOverlay');
  const txt = document.getElementById('loadingText');
  overlay.classList.remove('hidden');
  txt.textContent = `正在加载${gender === 'male' ? '♂ 男性' : '♀ 女性'} 纯净全解剖模型（317 块骨骼/软骨 + 669 块独立肌肉与筋膜）...`;

  const loadGLB = (url) => new Promise((resolve, reject) => gltfLoader.load(url, resolve, undefined, reject));
  const bust = '?v=' + encodeURIComponent(TWIN_DATA.generated_at);

  const [bonesGltf, musclesGltf] = await Promise.all([
    loadGLB(`/models/${gender}_bones.glb${bust}`),
    loadGLB(`/models/${gender}_muscles.glb${bust}`),
  ]);

  const root = new THREE.Group();
  root.name = `Rig_${gender}`;

  const bonesGroup = new THREE.Group();
  const musclesGroup = new THREE.Group();
  root.add(bonesGroup, musclesGroup);

  const boneMat = new THREE.MeshStandardMaterial({ color: 0xebe3d2, roughness: 0.46, metalness: 0.05, side: THREE.DoubleSide });
  const cartMat = new THREE.MeshStandardMaterial({ color: 0x67c3e6, roughness: 0.32, metalness: 0.05, transparent: true, opacity: 0.78, side: THREE.DoubleSide });

  /**
   * 数学修复镜像导出导致的负有符号体积（Inside-Out 三角形绕序反转，如 Z-Anatomy 左侧 331 块肌肉法线朝里导致左半身透明/点不中！）
   */
  const fixInvertedMeshWinding = (geo) => {
    const pos = geo.attributes.position;
    const idx = geo.index;
    if (!pos || !idx) return;
    const arr = idx.array;
    const pArr = pos.array;
    let signedVol = 0;
    for (let i = 0; i < arr.length; i += 3) {
      const i0 = arr[i] * 3, i1 = arr[i + 1] * 3, i2 = arr[i + 2] * 3;
      const x0 = pArr[i0], y0 = pArr[i0 + 1], z0 = pArr[i0 + 2];
      const x1 = pArr[i1], y1 = pArr[i1 + 1], z1 = pArr[i1 + 2];
      const x2 = pArr[i2], y2 = pArr[i2 + 1], z2 = pArr[i2 + 2];
      signedVol += x0 * (y1 * z2 - z1 * y2) + y0 * (z1 * x2 - x1 * z2) + z0 * (x1 * y2 - y1 * x2);
    }
    if (signedVol < 0) {
      // 必须先拷贝新的独立索引数组！glTF 左右镜像肌肉共享同一个 index BufferView，原地翻转会把对侧一起翻反！
      const flipped = new arr.constructor(arr);
      for (let i = 0; i < flipped.length; i += 3) {
        const tmp = flipped[i + 1];
        flipped[i + 1] = flipped[i + 2];
        flipped[i + 2] = tmp;
      }
      geo.setIndex(new THREE.BufferAttribute(flipped, 1));
    }
    // 左右双侧全部统一重算外向平滑法线，确保左右光照质感 100% 完全一致！
    geo.computeVertexNormals();
  };

  // 1. 解析全部真实骨骼网格，修复镜像法线并记录初始质心与归属节段
  const bonesList = [];
  bonesGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    fixInvertedMeshWinding(obj.geometry);
    const bid = obj.name.split('.')[0]; // 兼容 Blender/glTF 导出命名
    const meta = TWIN_DATA.bones_catalog[bid] || TWIN_DATA.bones_catalog[obj.name];
    obj.material = (meta && meta.cart) ? cartMat : boneMat;
    obj.userData.boneId = bid;
    obj.userData.ulna = /^Ulna[.]/i.test(meta?.raw || '');
    obj.userData.seg = meta ? meta.seg : 'pelvis';
    obj.userData.restPos = obj.position.clone();
    obj.userData.restQuat = obj.quaternion.clone();
    bonesList.push(obj);
  });
  bonesGroup.add(bonesGltf.scene);

  // 2. 解析 100% 全部 669 块独立肌肉网格，修复全部左侧 331 块镜像翻转法线，确保左右 100% 实体对称且可被鼠标点中！
  const muscleMap = {};
  const catalogById = {};
  for (const m of TWIN_DATA.muscle_catalog) catalogById[m.id] = m;

  musclesGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    fixInvertedMeshWinding(obj.geometry);
    const mid = obj.name.split('.')[0];
    const meta = catalogById[mid] || catalogById[obj.name];
    if (!meta) return;
    obj.material = new THREE.MeshStandardMaterial({
      color: 0xc24c48,
      roughness: 0.42,
      metalness: 0.08,
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 0.0,
      side: THREE.DoubleSide,
    });
    obj.userData.muscleId = meta.id;
    obj.userData.meta = meta;
    obj.userData.restPos = obj.position.clone();
    obj.userData.restQuat = obj.quaternion.clone();

    // 按中立态顶点预计算起点、肌腹、止点的分段双四元数权重。
    const anc = gender === 'female' ? meta.anc_f : meta.anc_m;
    if (meta.seg_start !== meta.seg_end && anc && anc.length === 6) {
      const posAttr = obj.geometry.attributes.position;
      const cnt = posAttr.count;
      const restW = new Float32Array(cnt * 3);
      const sectionWeights = new Float32Array(cnt);
      const sx = anc[0], sy = anc[1], sz = anc[2];
      const dx = anc[3] - sx, dy = anc[4] - sy, dz = anc[5] - sz;
      const lenSq = Math.max(1e-5, dx * dx + dy * dy + dz * dz);
      const tmpV = new THREE.Vector3();
      const rp = obj.userData.restPos;
      const rq = obj.userData.restQuat;
      const rs = obj.scale;
      for (let i = 0; i < cnt; i++) {
        tmpV.set(posAttr.getX(i) * rs.x, posAttr.getY(i) * rs.y, posAttr.getZ(i) * rs.z)
          .applyQuaternion(rq).add(rp);
        restW[i * 3] = tmpV.x;
        restW[i * 3 + 1] = tmpV.y;
        restW[i * 3 + 2] = tmpV.z;
        const proj = ((tmpV.x - sx) * dx + (tmpV.y - sy) * dy + (tmpV.z - sz) * dz) / lenSq;
        const tc = Math.max(0.0, Math.min(1.0, proj));
        sectionWeights[i] = sectionWeight(meta,tmpV,tc,gender==='female');
      }
      obj.userData.useDqs = true;
      obj.userData.restWorldArr = restW;
      obj.userData.sectionWeights = sectionWeights;
      obj.userData.worldCenter = obj.userData.restPos.clone();
      obj.position.set(0, 0, 0);
      obj.quaternion.identity();
      obj.scale.set(1, 1, 1);
      obj.frustumCulled = false;
      // 初始化世界包围盒与包围球，确保首次加载即可 100% 被鼠标 Raycaster 命中！
      obj.geometry.boundingBox = new THREE.Box3();
      obj.geometry.boundingSphere = new THREE.Sphere();
    } else {
      obj.userData.useDqs = false;
      obj.userData.worldCenter = obj.userData.restPos.clone();
    }
    muscleMap[meta.id] = obj;
  });
  musclesGroup.add(musclesGltf.scene);

  // 3. 颅颌水平辅助线 + 脊柱中轴参考线（已彻底移除外部皮肤模型，回归纯净医学解剖！）
  const faceGuides = createFaceGuides(gender === 'female');
  faceGuides.visible = false;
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
    bonesList,
    muscleMap,
    faceGuides,
    spineLine,
    spineNames,
  };
  genderRigCache[gender] = rig;
  overlay.classList.add('hidden');
  return rig;
}

/**
 * 运动模式垂直铅垂中轴参考线（清晰对照身体中轴线在真实 OpenCap 动捕中的对称性）
 */
function createExerciseEquipmentGroup() {
  const g = new THREE.Group();
  const plumbGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(0, 0.0, 0.0),
    new THREE.Vector3(0, 2.20, 0.0),
  ]);
  const plumbLine = new THREE.Line(plumbGeo, new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.65 }));
  g.add(plumbLine);
  g.userData = { plumbLine };
  return g;
}

function updateExerciseEquipment() {
  if (!equipGroup) return;
  equipGroup.visible = (appMode === 'exercise');
}

/**
 * 在运动模式下插值计算当前相位 u ∈ [0, 1] 的全部骨骼增量、669 块肌肉指标与 OpenSim 4.5 实时诊断
 */
function getExerciseBlendedState() {
  const ex = EX_DATA.exercises[currentExerciseId];
  const modeObj = ex.modes[currentExerciseCmp];
  const gFrames = currentGender === 'female' ? modeObj.female_frames : modeObj.male_frames;
  const n = gFrames.length;
  const posF = Math.max(0, Math.min(n - 1, exPhaseU * (n - 1)));
  const i0 = Math.min(n - 2, Math.floor(posF));
  const i1 = i0 + 1;
  const frac = posF - i0;

  const f0 = gFrames[i0], f1 = gFrames[i1];


  const bone_deltas = {};
  for (const seg of Object.keys(f0.bone_deltas)) {
    const dA = f0.bone_deltas[seg];
    const dB = f1.bone_deltas[seg];
    _qA.set(...dA.dq);
    _qB.set(...dB.dq);
    _qOut.copy(_qA).slerp(_qB, frac);
    bone_deltas[seg] = {
      p0: dA.p0,
      p1: [lerp(dA.p1[0], dB.p1[0], frac), lerp(dA.p1[1], dB.p1[1], frac), lerp(dA.p1[2], dB.p1[2], frac)],
      dq: new THREE.Quaternion(_qOut.x, _qOut.y, _qOut.z, _qOut.w),
    };
  }

  // Slerping neighboring rotations while linearly interpolating joint
  // positions shortens the segment between samples. Rebuild the chain.
  for (const suffix of ['_left','_right']) {
    for (const chain of [['pelvis','femur','tibia','foot'],['clavicle','humerus','forearm','hand']]) {
      let parent=bone_deltas[chain[0]==='pelvis'?'pelvis':chain[0]+suffix];
      for (const key of chain.slice(1)) {
        const child=bone_deltas[key+suffix];
        const point=new THREE.Vector3().fromArray(child.p0);
        transformPointBySeg(point,parent,point);
        child.p1=point.toArray();
        parent=child;
      }
    }
  }

  for (const side of ['left','right']) {
    if (bone_deltas['ulna_'+side]) bone_deltas['ulna_'+side].p1=bone_deltas['forearm_'+side].p1;
  }
  const muscles = {};
  for (const meta of TWIN_DATA.muscle_catalog) {
    const a = f0.muscles[meta.id] || [0, 50, 0, 0];
    const b = f1.muscles[meta.id] || [0, 50, 0, 0];
    const dl = lerp(a[0], b[0], frac);
    const tens = lerp(a[1], b[1], frac);
    const lt = lerp(a[2], b[2], frac);
    muscles[meta.id] = {
      delta_pct: dl,
      tension_index: tens,
      length_mm: a[3] ? lerp(a[9],b[9],frac) : 0,
      neutral_mm: a[3] ? a[10] : 0,
      l_tilde: lt,
      is_opensim: a[3] === 1,
      ...(a[3] && b[3] ? {
        activation: lerp(a[4],b[4],frac), force: lerp(a[5],b[5],frac),
        passive: lerp(a[6],b[6],frac), residual: lerp(a[7],b[7],frac), key:a[8],
      } : {}),
      status_code: dl <= -2.5 ? 'short_tight' : (dl >= 2.5 ? 'long_weak' : 'balanced'),
      status_zh: a[3] === 1
        ? `OpenSim 4.5 实算 · 归一化肌纤维长 l̃=${lt.toFixed(2)}`
        : (dl <= -2.5 ? '动态向心缩短发力' : (dl >= 2.5 ? '动态离心拉长牵张' : '动态稳定中立')),
    };
  }

  // 插值 Stanford OpenCap 实测生物力学诊断指标
  const d0 = f0.diag, d1 = f1.diag;
  const diag = {
    pelvis_shift_mm: lerp(d0.pelvis_shift_mm || 0, d1.pelvis_shift_mm || 0, frac),
    spine_drift_mm: lerp(d0.spine_drift_mm || 0, d1.spine_drift_mm || 0, frac),
    shoulder_diff_mm: lerp(d0.shoulder_diff_mm || 0, d1.shoulder_diff_mm || 0, frac),
    knee_asym_deg: lerp(d0.knee_asym_deg || 0, d1.knee_asym_deg || 0, frac),
    hip_flex_avg_deg: lerp(d0.hip_flex_avg_deg || 0, d1.hip_flex_avg_deg || 0, frac),
    knee_flex_avg_deg: lerp(d0.knee_flex_avg_deg || 0, d1.knee_flex_avg_deg || 0, frac),
    equipment: { type: 'none' },
  };

  const focus = f0.focus.map((r0, idx) => {
    const r1 = f1.focus[idx];
    return {
      name: r0.name,
      osim_id: r0.osim_id,
      l_dl: lerp(r0.l_dl, r1.l_dl, frac),
      r_dl: lerp(r0.r_dl, r1.r_dl, frac),
      l_tilde: lerp(r0.l_tilde, r1.l_tilde, frac),
      r_tilde: lerp(r0.r_tilde, r1.r_tilde, frac),
      asym_pct: lerp(r0.asym_pct, r1.asym_pct, frac),
    };
  });

  const baseFj = TWIN_DATA.genders[currentGender].states.current.face_and_jaw;
  return { face_and_jaw: baseFj, bone_deltas, muscles, diag, focus };
}

function renderExercisePanel(diag, focus) {
  const phasePct = Math.round(exPhaseU * 100);
  const tagEl = document.getElementById('exPhaseTag');
  if (tagEl) tagEl.textContent = `OpenCap 周期 ${phasePct}%`;

  const grid = document.getElementById('exDiagGrid');
  if (grid && diag) {
    const pShift = diag.pelvis_shift_mm;
    const pTxt = Math.abs(pShift) < 3 ? '居中对称 ✓' : `${pShift < 0 ? '偏右' : '偏左'} ${Math.abs(pShift).toFixed(1)}mm`;
    const sDrift = diag.spine_drift_mm;
    const sTxt = Math.abs(sDrift) < 3 ? '中轴端正 ✓' : `${sDrift < 0 ? '偏右' : '偏左'} ${Math.abs(sDrift).toFixed(1)}mm`;
    const cards = [
      { k: '实测屈髋 / 屈膝角', v: `髋 ${diag.hip_flex_avg_deg.toFixed(0)}° / 膝 ${diag.knee_flex_avg_deg.toFixed(0)}°` },
      { k: '左右屈膝差 (R−L)', v: `${diag.knee_asym_deg >= 0 ? '+' : ''}${diag.knee_asym_deg.toFixed(1)}°` },
      { k: '骨盆相对足中偏移', v: pTxt },
      { k: '脊柱冠状面偏移', v: sTxt },
    ];
    grid.innerHTML = cards.map((c) => `<div class="sum-card"><div class="sum-k">${c.k}</div><div class="sum-v">${c.v}</div></div>`).join('');
  }

  const tbl = document.getElementById('exFocusTable');
  if (tbl && focus) {
    tbl.innerHTML = focus.map((r) => {
      const cls = r.asym_pct >= 2.0 ? 'high' : (r.asym_pct >= 0.8 ? 'warn' : 'ok');
      const fmt = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
      return `<div class="ex-frow">
        <div class="ex-frow-top">
          <span class="ex-frow-name">${r.name}</span>
          <span class="ex-frow-asym ${cls}">左右差 ${r.asym_pct.toFixed(1)}%</span>
        </div>
        <div class="ex-frow-vals">
          <span>左 L: <strong>${fmt(r.l_dl)}</strong> (l̃=${r.l_tilde.toFixed(2)})</span>
          <span>右 R: <strong>${fmt(r.r_dl)}</strong> (l̃=${r.r_tilde.toFixed(2)})</span>
        </div>
      </div>`;
    }).join('');
  }
}

function switchAppMode(newMode) {
  if (newMode === 'exercise' && !EX_DATA) return;
  appMode = newMode;
  document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.appmode === appMode));
  const isEx = appMode === 'exercise';

  document.getElementById('exerciseControlSec')?.classList.toggle('hidden', !isEx);
  document.getElementById('exerciseBiomechSec')?.classList.toggle('hidden', !isEx);
  document.getElementById('staticSummarySec')?.classList.toggle('hidden', isEx);
  document.getElementById('staticBottomControls')?.classList.toggle('hidden', isEx);
  document.getElementById('exerciseBottomControls')?.classList.toggle('hidden', !isEx);

  if (isEx) {
    if (activeRig) activeRig.spineLine.visible = true;
    const chkW = document.getElementById('chkWireSpine');
    if (chkW) chkW.checked = true;
    if (!EX_DATA.exercises[currentExerciseId]) {
      currentExerciseId = EX_DATA.exercise_order[0];
    }
    selectExercise(currentExerciseId);
  } else {
    updateExerciseEquipment();
    const p = getCamPreset('full');
    camLerpTarget = { pos: new THREE.Vector3(...p.pos), target: new THREE.Vector3(...p.target) };
    refreshAll();
  }
}

function selectExercise(exId) {
  if (!EX_DATA || !EX_DATA.exercises[exId]) return;
  currentExerciseId = exId;
  const ex = EX_DATA.exercises[exId];
  document.querySelectorAll('.ex-btn').forEach((b) => b.classList.toggle('active', b.dataset.exid === exId));
  const descEl = document.getElementById('exerciseDescText');
  if (descEl) descEl.textContent = ex.biomech_desc;

  // 为 Stanford OpenCap 实拍动捕配置最佳斜前 30° 科研机位（确保纵跳腾空与深蹲全程完整入镜）
  const camMap = {
    opencap_squat: { pos: [1.15, 0.95, 2.75], target: [0.0, 0.72, 0.0] },
    opencap_sts:   { pos: [1.25, 0.95, 2.75], target: [0.0, 0.75, 0.0] },
    opencap_walk:  { pos: [1.45, 1.00, 2.75], target: [0.0, 0.88, 0.0] },
    opencap_run:   { pos: [1.55, 1.05, 3.05], target: [0.0, 0.96, 0.0] },
    opencap_jump:  { pos: [1.65, 1.38, 3.95], target: [0.0, 1.22, 0.0] },
    opencap_dj:    { pos: [1.65, 1.30, 3.85], target: [0.0, 1.15, 0.0] },
  };
  const cp = camMap[exId] || { pos: [1.1, 1.0, 2.9], target: [0.0, 0.85, 0.0] };
  camLerpTarget = { pos: new THREE.Vector3(...cp.pos), target: new THREE.Vector3(...cp.target) };
  refreshAll();
}

/**
 * 实时计算当前滑块融合后的所有骨骼节段增量变换与 669 块肌肉指标
 */
function getBlendedState() {
  if (appMode === 'exercise' && EX_DATA) {
    return getExerciseBlendedState();
  }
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
      is_opensim: a[6]?.is_opensim===1,
      ...(a[6] && b[6] ? {
      l_tilde: lerp(a[6].l_tilde,b[6].l_tilde,t),
      activation: lerp(a[6]?.activation,b[6]?.activation,t),
      force: lerp(a[6]?.force_n,b[6]?.force_n,t),
      passive: lerp(a[6]?.passive_n,b[6]?.passive_n,t),
      residual: lerp(a[6]?.residual_nm,b[6]?.residual_nm,t), key:a[6].model_key,
      } : {}),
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
 * 刷新整个 3D 场景（骨骼变形 + 669 块真实肌肉变形与着色 + UI 榜单）
 */
// Rigid transform q + ε (translation * q)/2. The parallel component
// of the dual part cancels in the vector part of dual * conjugate(q).
function dualPart(d) {
  const t = new THREE.Vector3().fromArray(d.p0).applyQuaternion(d.dq).negate()
    .add(new THREE.Vector3().fromArray(d.p1)).multiplyScalar(.5);
  return new THREE.Quaternion(t.x,t.y,t.z,0).multiply(d.dq);
}

function sectionWeight(meta, p, t, female) {
  const S=meta.seg_start, M=meta.seg_mid, E=meta.seg_end;
  const smooth=THREE.MathUtils.smoothstep;
  const joint=(y,r)=>1-smooth(p.y,y-r,y+r);
  const knee=joint(female ? 0.416:.445,.078);
  const ankle=joint(female ? 0.064:.068,.065);
  const elbow=joint(female ? 1.055 : 1.128,.066);
  // [0,1] blends origin to belly, [1,2] belly to insertion.
  if (E.startsWith('tibia_') && S==='pelvis') return smooth(t,0,.18)+knee;
  if (S==='pelvis' && E.startsWith('femur_') && /adductor|pectineus/i.test(meta.name_en))
    return 1+smooth(t,0,.24);
  // Proximal fibers follow elbow flexion. Rotation accumulates down
  // the forearm, reaching the hand before the wrist.
  if (M.startsWith('forearm_') && E.startsWith('hand_')) {
    const twist=1-smooth(p.y,female ? .845 : .9,female ? 1.01 : 1.08);
    return (S.startsWith('humerus_') ? elbow : 1)+twist;
  }
  if (E.startsWith('humerus_') && /deltoid/i.test(meta.name_en))
    return smooth(t,0,.2)+smooth(t,.2,.77);
  if (S.startsWith('femur_') && E.startsWith('foot_')) return knee+ankle;
  if (S.startsWith('femur_') && E.startsWith('tibia_')) return M===S?1+knee:knee;
  if (S.startsWith('tibia_') && E.startsWith('foot_')) return 1+ankle;
  if (E.startsWith('forearm_') && M.startsWith('humerus_'))
    return (S===M?1:smooth(t,0,.27))+elbow;
  if (S.startsWith('humerus_') && E.startsWith('forearm_')) return 1+elbow;
  if (/pectoralis major|latissimus dorsi/i.test(meta.name_en)) {
    const distal=smooth(Math.abs(p.x),female ? 0.105:.132,female ? 0.16:.19);
    return S.startsWith('humerus_') ? 1-distal+smooth(t,.35,1) : smooth(t,0,.5)+distal;
  }
  if (M===S) return 1+smooth(t,0,1);
  if (M===E) return smooth(t,0,1);
  return smooth(t,0,.5)+smooth(t,.5,1);
}

function refreshAll() {
  if (!activeRig || !TWIN_DATA) return;
  latestBlended = getBlendedState();
  const { bone_deltas, face_and_jaw, muscles } = latestBlended;

  // 1. 驱动全部 300+ 真实医学骨骼/椎间盘位姿
  for (const bMesh of activeRig.bonesList) {
    const seg=bMesh.userData.seg;
    const d = (bMesh.userData.ulna && bone_deltas[seg.replace('forearm_', 'ulna_')])
      || bone_deltas[seg] || bone_deltas.pelvis;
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

    // 分段双四元数蒙皮
    const dS = bone_deltas[meta.seg_start] || bone_deltas.pelvis;
    const ulna=bone_deltas['ulna_'+meta.side];
    const ulnarInsertion=meta.seg_end.startsWith('forearm_') &&
      /triceps brachii|anconeus|brachialis/i.test(meta.name_en);
    const dE = (ulna && ulnarInsertion && ulna) || bone_deltas[meta.seg_end] || bone_deltas.pelvis;
    if (mesh.userData.useDqs) {
      const posAttr = mesh.geometry.attributes.position;
      const arr = posAttr.array;
      const rw = mesh.userData.restWorldArr;
      const sectionWeights = mesh.userData.sectionWeights;
      const cnt = sectionWeights.length;
      const dM = (meta.seg_mid.startsWith('forearm_') && ulna) || bone_deltas[meta.seg_mid] || dS;
      const pair = [dS,dM,dE].map(d=>({q:d.dq,u:dualPart(d)}));
      const signs = [0,1].map(i=>pair[i].q.dot(pair[i+1].q)<0?-1:1);
      const rot=new THREE.Quaternion(), trans=new THREE.Quaternion();
      const inv=new THREE.Quaternion(), vertex=new THREE.Vector3();
      let minX = 1e9, minY = 1e9, minZ = 1e9;
      let maxX = -1e9, maxY = -1e9, maxZ = -1e9;
      for (let i = 0; i < cnt; i++) {
        const i3 = i * 3;
        const vx = rw[i3], vy = rw[i3 + 1], vz = rw[i3 + 2];
        const j=sectionWeights[i]>=1?1:0;
        const A=pair[j], B=pair[j+1];
        const w=sectionWeights[i]-j, a=1-w, b=w*signs[j];
        rot.set(a*A.q.x+b*B.q.x,a*A.q.y+b*B.q.y,a*A.q.z+b*B.q.z,a*A.q.w+b*B.q.w);
        const n=rot.length();
        rot.normalize();
        trans.set(a*A.u.x+b*B.u.x,a*A.u.y+b*B.u.y,a*A.u.z+b*B.u.z,a*A.u.w+b*B.u.w)
          .multiply(inv.copy(rot).conjugate());
        vertex.set(vx,vy,vz).applyQuaternion(rot);
        const ox=vertex.x+2*trans.x/n, oy=vertex.y+2*trans.y/n, oz=vertex.z+2*trans.z/n;
        arr[i3] = ox; arr[i3 + 1] = oy; arr[i3 + 2] = oz;
        if (ox < minX) minX = ox; if (ox > maxX) maxX = ox;
        if (oy < minY) minY = oy; if (oy > maxY) maxY = oy;
        if (oz < minZ) minZ = oz; if (oz > maxZ) maxZ = oz;
      }
      posAttr.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
      // 零额外开销同步实时包围盒与包围球 -> 100% 解决鼠标悬停/点选失效问题！
      if (cnt > 0) {
        const cx = 0.5 * (minX + maxX), cy = 0.5 * (minY + maxY), cz = 0.5 * (minZ + maxZ);
        const rx = 0.5 * (maxX - minX), ry = 0.5 * (maxY - minY), rz = 0.5 * (maxZ - minZ);
        if (!mesh.geometry.boundingBox) mesh.geometry.boundingBox = new THREE.Box3();
        mesh.geometry.boundingBox.min.set(minX, minY, minZ);
        mesh.geometry.boundingBox.max.set(maxX, maxY, maxZ);
        if (!mesh.geometry.boundingSphere) mesh.geometry.boundingSphere = new THREE.Sphere();
        mesh.geometry.boundingSphere.center.set(cx, cy, cz);
        mesh.geometry.boundingSphere.radius = Math.sqrt(rx * rx + ry * ry + rz * rz) + 0.005;
        mesh.userData.worldCenter.set(cx, cy, cz);
      }
    } else {
      transformPointBySeg(mesh.userData.restPos, dS, _v0);
      mesh.position.copy(_v0);
      mesh.quaternion.copy(dS.dq).multiply(mesh.userData.restQuat);
      mesh.userData.worldCenter.copy(_v0);
    }

    // 实时刷红/蓝热力颜色 + 肌肉整体透明度透视（筋膜层主动开启时以半透明薄膜呈现，绝不糊死内部肌肉！）
    const hex = meta.layer === 'fascia' ? 0xdbeafe : colorMode==='active'
      ? (!mt.is_opensim ? 0x64748b : new THREE.Color(0x164e63).lerp(new THREE.Color(0xffb52e),Math.min(1,mt.activation/50))
        .lerp(new THREE.Color(0xef2929),Math.max(0,mt.activation/50-1)).getHex())
      : getMuscleColorHex(mt.delta_pct, mt.tension_index);
    mesh.material.color.setHex(hex);
    const isSel = selectedMuscleId === meta.id;
    const isHov = hoveredMuscleId === meta.id;
    const baseOp = meta.layer === 'fascia' ? Math.min(0.32, muscleOpacity) : muscleOpacity;
    const effOpacity = (isSel || isHov) ? Math.max(0.85, baseOp) : baseOp;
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
    mesh.material.emissiveIntensity = isSel ? (colorMode==="active" ? 0.08 : 0.55) : (isHov ? 0.35 : 0.0);
  }
  activeRig.bonesGroup.visible = document.getElementById('chkBones').checked;
  activeRig.musclesGroup.visible = true;
  document.getElementById('visibleCountBadge').textContent = `${visibleCount} / ${TWIN_DATA.muscle_catalog.length} 件显示`;

  // 4. 更新颅颌水平辅助线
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

  if (appMode === 'exercise' && latestBlended.diag) {
    updateExerciseEquipment();
    renderExercisePanel(latestBlended.diag, latestBlended.focus);
    if (activeRig.faceGuides) activeRig.faceGuides.visible = false;
  } else {
    updateExerciseEquipment();
    if (activeRig.faceGuides) activeRig.faceGuides.visible = document.getElementById('chkFaceGuides').checked;
    renderSummaryCards(face_and_jaw, bone_deltas);
  }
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

  const hCm = TWIN_DATA.anthropometry ? Math.round(TWIN_DATA.anthropometry.height_cm) : 175;
  const wKg = TWIN_DATA.anthropometry ? Math.round(TWIN_DATA.anthropometry.weight_kg) : 68;
  const cards = [
    { k: '当前模型与档案体格', v: `${currentGender === 'male' ? `♂ 男性 ${hCm}cm/${wKg}kg` : `♀ 女性 ${Math.round(hCm * 0.937)}cm`} · ${TWIN_DATA.muscle_catalog.length} 件` },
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
  pill.textContent = mt.is_opensim ? 'OpenSim 4.5.2 实算 · l̃='+mt.l_tilde.toFixed(3) : '3D 解剖几何补齐';
  document.getElementById('forceDetail').textContent = mt.is_opensim
    ? `${mt.key} · 激活 ${mt.activation.toFixed(1)}% · 主动 ${mt.force.toFixed(1)} N · 被动 ${mt.passive.toFixed(1)} N。通用模型 · 关节按模型限幅 · 准静态估算，支撑力推算，未计惯性。力矩残差 ${mt.residual.toFixed(2)} N·m`
    : '无对应肌束，激活度与肌力未估算。';
  pill.className = 'status-pill';
  if (mt.delta_pct <= -0.8) pill.classList.add('short');
  else if (mt.status_code === 'long_tight') pill.classList.add('long-tight');
  else if (mt.delta_pct >= 0.8) pill.classList.add('long');
  else pill.classList.add('ok');

  const dPctEl = document.getElementById('dDeltaPct');
  dPctEl.textContent = `${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(2)}%`;
  dPctEl.style.color = mt.delta_pct < -0.5 ? '#f87171' : (mt.delta_pct > 0.5 ? '#60a5fa' : '#e2e8f0');

  document.getElementById('dTension').textContent = `${mt.tension_index.toFixed(0)} / 100`;
  document.getElementById('dLengthMm').textContent = !mt.length_mm ? '—' : `${mt.length_mm.toFixed(0)} / ${mt.neutral_mm.toFixed(0)} mm`;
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
    const target = (mesh.userData.worldCenter || mesh.position).clone();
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
    if (colorMode==='active') {
      tip.innerHTML = '<strong>'+meta.name_zh+'</strong><br/>' + (mt.is_opensim
        ? '激活 '+mt.activation.toFixed(1)+'% · 主动 '+mt.force.toFixed(1)+' N'
        : '未估算主动肌力');
    }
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
    // 注意：OrbitControls 在 LEFT === ROTATE 时原生把 Ctrl/Shift+左键映射为 PAN；
    // 绝不能同时把 LEFT 改成 PAN，否则会负负得正变回 ROTATE！
    controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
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
      const p = getCamPreset(btn.dataset.cam);
      camLerpTarget = { pos: new THREE.Vector3(...p.pos), target: new THREE.Vector3(...p.target) };
    });
  });

  const muscleSlider = document.getElementById('muscleOpacity');
  muscleSlider.addEventListener('input', () => {
    muscleOpacity = Number(muscleSlider.value) / 100;
    document.getElementById('muscleOpacityVal').textContent = `${muscleSlider.value}%`;
    refreshAll();
  });

  // 一键「🦴 透视看脊柱」模式：肌肉半透明虚化 + 显示脊柱中轴线 + 飞向脊柱特写
  const btnSpineXray = document.getElementById('btnSpineXrayMode');
  if (btnSpineXray) {
    btnSpineXray.addEventListener('click', () => {
      spineXrayMode = !spineXrayMode;
      if (spineXrayMode) {
        btnSpineXray.classList.add('active');
        btnSpineXray.textContent = '🦴 退出脊柱透视';
        muscleOpacity = 0.14;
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
        muscleOpacity = 1.0;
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
  const syncLayerCheckboxes = () => {
    document.getElementById('chkSup').checked = layerVisibility.superficial;
    document.getElementById('chkMid').checked = layerVisibility.mid;
    document.getElementById('chkDeep').checked = layerVisibility.deep;
    const cf = document.getElementById('chkFascia');
    if (cf) cf.checked = layerVisibility.fascia;
  };
  document.getElementById('chkSup').addEventListener('change', (e) => { layerVisibility.superficial = e.target.checked; refreshAll(); });
  document.getElementById('chkMid').addEventListener('change', (e) => { layerVisibility.mid = e.target.checked; refreshAll(); });
  document.getElementById('chkDeep').addEventListener('change', (e) => { layerVisibility.deep = e.target.checked; refreshAll(); });
  const chkFascia = document.getElementById('chkFascia');
  if (chkFascia) {
    chkFascia.addEventListener('change', (e) => { layerVisibility.fascia = e.target.checked; refreshAll(); });
  }
  // 仿 3Dbody 一键逐层剥离快捷按钮
  document.querySelectorAll('.peel-presets .chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.peel-presets .chip').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const mode = btn.dataset.layerPreset;
      if (mode === 'all_muscles') {
        layerVisibility.superficial = true; layerVisibility.mid = true; layerVisibility.deep = true; layerVisibility.fascia = false;
      } else if (mode === 'mid_deep') {
        layerVisibility.superficial = false; layerVisibility.mid = true; layerVisibility.deep = true; layerVisibility.fascia = false;
      } else if (mode === 'deep_only') {
        layerVisibility.superficial = false; layerVisibility.mid = false; layerVisibility.deep = true; layerVisibility.fascia = false;
      } else if (mode === 'bones_only') {
        layerVisibility.superficial = false; layerVisibility.mid = false; layerVisibility.deep = false; layerVisibility.fascia = false;
      }
      syncLayerCheckboxes();
      refreshAll();
    });
  });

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
      bar.style.background='';
      if (colorMode==='active') {
        bar.classList.remove('tension');
        bar.style.background='linear-gradient(90deg,#164e63,#ffb52e,#ef2929)';
        title.textContent='OpenSim 准静态激活估算（灰色未估算）';
        labels.innerHTML='<span>0%</span><span>50%</span><span>100%</span>';
      } else if (colorMode === 'length') {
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

  document.querySelectorAll('.region-chips .chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('.region-chips .chip').forEach((c) => c.classList.remove('active'));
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

  // 绑定「静态体态 ↔ 健身动作仿真」模式切换与运动播放控制器
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchAppMode(btn.dataset.appmode));
  });
  document.querySelectorAll('.ex-cmp-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentExerciseCmp = btn.dataset.exmode;
      document.querySelectorAll('.ex-cmp-btn').forEach((b) => b.classList.toggle('active', b === btn));
      refreshAll();
    });
  });
  const btnPlay = document.getElementById('btnExPlayPause');
  if (btnPlay) {
    btnPlay.addEventListener('click', () => {
      exPlaying = !exPlaying;
      btnPlay.textContent = exPlaying ? '⏸ 暂停动作' : '▶ 播放动作';
    });
  }
  document.querySelectorAll('.spd-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      exSpeed = Number(btn.dataset.spd) || 0.5;
      document.querySelectorAll('.spd-btn').forEach((b) => b.classList.toggle('active', b === btn));
    });
  });
  const exSlider = document.getElementById('exPhaseSlider');
  if (exSlider) {
    exSlider.addEventListener('input', () => {
      exPlaying = false;
      if (btnPlay) btnPlay.textContent = '▶ 播放动作';
      exPhaseU = Number(exSlider.value) / 100;
      document.getElementById('exPhasePctVal').textContent = `${exSlider.value}%`;
      refreshAll();
    });
  }

  // 独立桌面端一键热刷新按钮（强制重载最新模型 GLB 与参数 JSON，绝不残留旧版缓存！）
  const btnReload = document.getElementById('btnReloadData');
  if (btnReload) {
    btnReload.addEventListener('click', () => {
      btnReload.textContent = '刷新中...';
      window.location.reload();
    });
  }
}

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrameTimeMs) / 1000);
  lastFrameTimeMs = now;

  if (appMode === 'exercise' && EX_DATA && exPlaying && activeRig) {
    // 1 个标准动作周期约 3.2 秒，乘以慢放倍速流畅循环
    exPhaseU = (exPhaseU + (dt * exSpeed) / 2.2) % 1.0;
    const pct = Math.round(exPhaseU * 100);
    const sl = document.getElementById('exPhaseSlider');
    const lbl = document.getElementById('exPhasePctVal');
    if (sl) sl.value = String(pct);
    if (lbl) lbl.textContent = `${pct}%`;
    refreshAll();
  }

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
  const [resp, exResp] = await Promise.all([
    fetch('/data/twin_data.json?t=' + Date.now()),
    fetch('/data/exercises_data.json?t=' + Date.now()).catch(() => null),
  ]);
  TWIN_DATA = await resp.json();
  if (exResp && exResp.ok) {
    EX_DATA = await exResp.json();
    const grid = document.getElementById('exerciseBtnGrid');
    if (grid) {
      grid.innerHTML = EX_DATA.exercise_order.map((eid) => {
        const ex = EX_DATA.exercises[eid];
        const shortName = ex.name.split(' (')[0];
        return `<button class="ex-btn" data-exid="${eid}"><span>${shortName}</span><small>${ex.category}</small></button>`;
      }).join('');
      grid.querySelectorAll('.ex-btn').forEach((b) => b.addEventListener('click', () => selectExercise(b.dataset.exid)));
    }
  }

  document.getElementById('profileMetaText').textContent =
    `Z-Anatomy · 462 块肌肉 + 207 件附属结构 + ${Object.keys(TWIN_DATA.bones_catalog).length} 块骨骼/软骨 · 男女双模型`;

  bindUI();
  const urlParams = new URLSearchParams(window.location.search);
  const urlGender = urlParams.get('gender');
  if (urlParams.has('peel')) {
    const pv = urlParams.get('peel');
    const btnP = document.querySelector(`.peel-presets .chip[data-layer-preset="${pv}"]`);
    if (btnP) btnP.click();
  }
  await switchGender(urlGender === 'female' ? 'female' : 'male');
  if (urlParams.get('cam') === 'back') {
    camera.position.set(0.0, 1.38, -1.25);
    controls.target.set(0.0, 1.34, 0.0);
    controls.update();
  }
  if (urlParams.get('mode') === 'exercise' && EX_DATA) {
    const reqEx = urlParams.get('ex') || EX_DATA.exercise_order[0] || 'opencap_squat';
    const reqU = urlParams.has('u') ? Number(urlParams.get('u')) / 100 : 0.5;
    exPlaying = false;
    exPhaseU = Math.max(0, Math.min(1, reqU));
    currentExerciseId = reqEx;
    switchAppMode('exercise');
    const sl = document.getElementById('exPhaseSlider');
    const lbl = document.getElementById('exPhasePctVal');
    if (sl) sl.value = String(Math.round(exPhaseU * 100));
    if (lbl) lbl.textContent = `${Math.round(exPhaseU * 100)}%`;
    const btnPlay = document.getElementById('btnExPlayPause');
    if (btnPlay) btnPlay.textContent = '▶ 播放动作';
    if (camLerpTarget) {
      camera.position.copy(camLerpTarget.pos);
      controls.target.copy(camLerpTarget.target);
      camLerpTarget = null;
      controls.update();
    }
    refreshAll();
  }
  if(urlParams.get('pose')==='neutral') {
    const slider=document.getElementById('morphSlider');
    slider.value='100';
    slider.dispatchEvent(new Event('input'));
  }
  if(urlParams.get('color')==='active') document.querySelector('[data-mode="active"]').click();
  if(urlParams.has('view')) {
    const side=urlParams.get('view')==='side';
    const y=Number(urlParams.get('y')||.9), z=Number(urlParams.get('z')||0);
    const dist=Number(urlParams.get('dist')||3.2);
    camLerpTarget=null;
    controls.target.set(0,y,z);
    camera.position.set(side?dist:0,y,z+(side?0:dist));
    controls.update();
  }
  const defM = TWIN_DATA.muscle_catalog.find((m) => m.name_en.toLowerCase().includes(
    colorMode==='active' ? 'vastus lateralis' : 'masseter')) || TWIN_DATA.muscle_catalog[0];
  if (defM) selectMuscle(defM.id, false);
  animate();
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('loadingText').textContent = '加载出错：' + err.message;
});
