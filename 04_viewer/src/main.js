import { KinematicSandbox, Skeleton, canAdjust, limits } from './kinematics_sandbox.js';
import { MAX_POSE_SIZE, aiTemplate, exportPoseJSON, previewPose } from './pose_json_io.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';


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
let currentExerciseId = 'fitness_squat';
let exPhaseU = 0.5;
let exPlaying = true;
let exSpeed = 0.5;
let lastFrameTimeMs = performance.now();
let equipGroup = null;

let currentGender = 'male'; // 'male' | 'female'
let targetStateKey = 'neutral';
let morphAlpha = 0.0;
let colorMode = 'length', staticColorMode = 'length';
let activeRegion = 'all';
let activeTab = 'short';
let searchQuery = '';
let selectedMuscleId = null;
let highlightSelection = false; // An initial detail preview must not tint one side of the face.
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

const NEUTRAL_MUSCLE = 0xe3c7be;
const ACTIVE_ORANGE = 0xff9500;
const ACTIVE_RED = 0xef2929;
const ORANGE_AT = 45; // activation is stored in percent
const cssHex = hex => '#' + hex.toString(16).padStart(6, '0');

function activeMuscleColorHex(mt, light) {
  if (!mt.is_opensim || !Number.isFinite(mt.activation)) return light ? 0xdad4ce : 0x8a9099;
  const a = Math.max(0, Math.min(100, mt.activation));
  const [lo, hi, t] = a <= ORANGE_AT
    ? [NEUTRAL_MUSCLE, ACTIVE_ORANGE, a / ORANGE_AT]
    : [ACTIVE_ORANGE, ACTIVE_RED, (a - ORANGE_AT) / (100 - ORANGE_AT)];
  // Match the legend's sRGB stops before applying the shared studio lighting.
  const channel = shift => Math.round(lerp((lo >> shift) & 255, (hi >> shift) & 255, t));
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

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
      return NEUTRAL_MUSCLE;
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

const isLight = () => document.documentElement.dataset.theme === 'light';
const ranges = document.querySelectorAll('input[type=range]');
function syncTracks() {
  for (const input of ranges) input.style.setProperty('--fill', input.value + '%');
}
ranges.forEach(input => input.addEventListener('input', syncTracks));
syncTracks();

function initScene() {
  const wrap = document.getElementById('canvas-wrap');
  const canvas = document.getElementById('three-canvas');

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x111114);
  scene.fog = new THREE.Fog(0x111114, 4.0, 9.5);

  camera = new THREE.PerspectiveCamera(35, wrap.clientWidth / wrap.clientHeight, 0.03, 25);
  camera.position.set(0.0, 0.86, 3.78);

  renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
  // 透明画布使用下层影棚渐变，不透明上下文保留石墨背景。
  if (renderer.getContext().getContextAttributes().alpha) {
    renderer.setClearColor(scene.background, 0);
    scene.background = null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(wrap.clientWidth, wrap.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.07;
  controls.screenSpacePanning = true; // 允许沿当前屏幕上下左右自由平移
  controls.panSpeed = 0.95;
  controls.target.set(0, 0.82, 0);
  controls.minDistance = 0.22;
  controls.maxDistance = 4.8;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.PAN,
  };
  setupViewportNavigationControls(canvas);

  // 医学解剖无影灯「左右 100% 对称均衡」布光（彻底消除画面左侧背光发灰发暗的阴阳脸！）
  const ambient = new THREE.HemisphereLight(0xf1f5f9, 0x334155, 1.20);
  scene.add(ambient);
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
  let grid;
  const ringGeo = new THREE.RingGeometry(0.336, 0.34, 96);
  ringGeo.rotateX(-Math.PI / 2);
  const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xd8d8dd, transparent: true, opacity: 0.16, side: THREE.DoubleSide }));
  ring.position.y = 0.002;
  scene.add(ring);

  const shadow = document.createElement('canvas');
  shadow.width = shadow.height = 256;
  const ctx = shadow.getContext('2d');
  const fade = ctx.createRadialGradient(128,128,0,128,128,128);
  fade.addColorStop(0,'rgba(15,23,42,.14)');
  fade.addColorStop(1,'rgba(15,23,42,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(0,0,256,256);
  const contact = new THREE.Mesh(new THREE.PlaneGeometry(.91,.68),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(shadow), transparent:true, depthWrite:false}));
  contact.rotation.x = -Math.PI/2;
  contact.position.y = .001;
  scene.add(contact);

  const toggle = document.querySelector('.theme-switch');
  function syncStudio() {
    const light = isLight();
    toggle.title = light ? '切换至深色' : '切换至浅色';
    toggle.setAttribute('aria-label', toggle.title);
    const background = light ? 0xf2f4f8 : 0x111114;
    if (scene.background) scene.background.setHex(background);
    else renderer.setClearColor(background,0);
    scene.fog.color.setHex(light ? 0xeff1f6 : 0x111114);
    ambient.intensity = light ? 1.06 : 1.2;
    ambient.groundColor.setHex(light ? 0x404550 : 0x334155);
    if (grid) { scene.remove(grid); grid.dispose(); }
    grid = new THREE.GridHelper(2.4,24,light ? 0xcfd4df : 0x26262c,light ? 0xe3e6ee : 0x1a1a1f);
    scene.add(grid);
    contact.visible = light;
    ring.material.color.setHex(light ? 0xb4bccb : 0xd8d8dd);
    ring.material.opacity = light ? .45 : .16;
    const old = window.__lrMarkersGroup;
    const labels = createLRMarkersGroup();
    labels.name = 'LRMarkersGroup';
    if (old) {
      labels.visible = old.visible;
      scene.remove(old);
      old.traverse(node => {
        node.material?.map?.dispose();
        node.material?.dispose();
      });
    }
    scene.add(labels);
    window.__lrMarkersGroup = labels;
  }
  syncStudio();
  toggle.onclick = () => {
    const theme = isLight() ? 'dark' : 'light';
    document.documentElement.dataset.theme = theme;
    try { localStorage.setItem('msk-theme',theme); } catch { /* 私密浏览 */ }
    syncStudio();
    refreshAll();
  };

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
function createTextBadgeSprite(mainText, subText) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 112;
  const ctx = c.getContext('2d');
  if (isLight()) {
    ctx.shadowColor = 'rgba(15,23,42,.16)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 3;
  }
  ctx.fillStyle = isLight() ? 'rgba(255,255,255,.9)' : 'rgba(20,20,24,.68)';
  ctx.strokeStyle = isLight() ? 'rgba(29,29,31,.12)' : 'rgba(255,255,255,.36)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(6, 14, 244, 84, 42);
  ctx.fill();
  ctx.stroke();
  ctx.shadowColor = 'transparent';
  ctx.beginPath();
  ctx.arc(36, 56, 9, 0, Math.PI * 2);
  ctx.fillStyle = mainText === 'L' ? '#409cff' : mainText === 'R' ? '#ff635c' : '#b7b7bb';
  ctx.fill();
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isLight() ? '#1d1d1f' : '#efeff1';
  ctx.font = '700 46px "Segoe UI", "Microsoft YaHei UI"';
  ctx.fillText(mainText, 58, 55);
  ctx.fillStyle = isLight() ? '#1d1d1f' : '#cdcdd2';
  ctx.font = '600 34px "Microsoft YaHei UI"';
  ctx.fillText(subText.slice(0, 2), 128, 57);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, toneMapped: false, fog: false });
  const sp = new THREE.Sprite(mat);
  sp.renderOrder = 999;
  return sp;
}

function createLRMarkersGroup() {
  const g = new THREE.Group();
  // 上部（双肩/头部外侧）：看正面/人脸/颈肩/脊柱时始终在视野内
  const topL = createTextBadgeSprite('L', '左侧');
  topL.position.set(0.36, 1.56, 0.0);
  topL.scale.set(0.1700, 0.0748, 1);

  const topR = createTextBadgeSprite('R', '右侧');
  topR.position.set(-0.36, 1.56, 0.0);
  topR.scale.set(0.1700, 0.0748, 1);

  // 下部（地台左右两侧）：看骨盆/下肢/全身时一目了然
  const botL = createTextBadgeSprite('L', '左侧');
  botL.position.set(0.42, 0.14, 0.0);
  botL.scale.set(0.1530, 0.0663, 1);

  const botR = createTextBadgeSprite('R', '右侧');
  botR.position.set(-0.42, 0.14, 0.0);
  botR.scale.set(0.1530, 0.0663, 1);

  // 前后地台方向提示（辅助背面/侧面旋转识别）
  const frontTag = createTextBadgeSprite('前', '正面 Front');
  frontTag.position.set(0.0, 0.08, 0.48);
  frontTag.scale.set(0.1445, 0.0629, 1);

  const backTag = createTextBadgeSprite('后', '背面 Back');
  backTag.position.set(0.0, 0.08, -0.48);
  backTag.scale.set(0.1445, 0.0629, 1);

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
 * 异步加载男性或女性全套 GLB（骨骼、骨骼肌及附属结构）并缓存
 */
async function loadGenderRig(gender) {
  if (genderRigCache[gender]) return genderRigCache[gender];

  const overlay = document.getElementById('loadingOverlay');
  const txt = document.getElementById('loadingText');
  overlay.classList.remove('hidden');
  txt.textContent = `正在加载${gender === 'male' ? '男性' : '女性'} 纯净全解剖模型（317 块骨骼/软骨 + 462 块骨骼肌及 207 件附属结构）...`;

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
    obj.userData.nameZh = meta?.name_zh;
    obj.userData.ulna = /^Ulna[.]/i.test(meta?.raw || '');
    obj.userData.seg = meta ? meta.seg : 'pelvis';
    obj.userData.restPos = obj.position.clone();
    obj.userData.restQuat = obj.quaternion.clone();
    obj.userData.curled=curledFinger(meta?.raw || "",gender,obj.position,obj.quaternion);
    bonesList.push(obj);
  });
  bonesGroup.add(bonesGltf.scene);

  // 2. 解析 100% 全部 669 件肌肉与附属结构网格，修复全部左侧 331 块镜像翻转法线，确保左右 100% 实体对称且可被鼠标点中！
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
    const handOnly=meta.seg_start.startsWith('hand_') && meta.seg_end===meta.seg_start;
    if ((handOnly || meta.seg_start !== meta.seg_end) && anc && anc.length === 6) {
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
      obj.updateMatrix();
      const normalTransform=new THREE.Matrix3().getNormalMatrix(obj.matrix);
      obj.userData.restNormals=obj.geometry.attributes.normal.clone().applyNormalMatrix(normalTransform).array;
      if (meta.seg_end.startsWith('hand_')) obj.userData.gripWorldArr=curlHandTissue(restW,gender);
      obj.userData.sectionWeights = sectionWeights;
      obj.userData.surface=shoulderSurface(obj.geometry,meta,restW,sectionWeights);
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

function createExerciseEquipmentGroup() {
  const g = new THREE.Group(), shaft = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({color:0x8b98aa, roughness:.46, metalness:.36,
    transparent:true, opacity:.57, depthWrite:false});
  const edge = metal.clone(), pad = metal.clone();
  edge.opacity=.25;
  pad.opacity=.20;
  function cylinder(parent, r, length, x, mat) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r,r,length,28),mat);
    mesh.rotation.z=Math.PI/2;
    mesh.position.x=x;
    parent.add(mesh);
  }
  cylinder(shaft,.013,1.75,0,metal);
  const plates = new THREE.Group(), rims = new THREE.Group();
  plates.add(rims);
  for (const s of [-1,1]) {
    cylinder(plates,.022,.199,s*.775,metal);
    cylinder(plates,.036,.038,s*.677,edge);
    for (const radius of [.156,.147]) {
      const rim = new THREE.Mesh(new THREE.TorusGeometry(radius,.0035,8,68),edge);
      rim.rotation.y=Math.PI/2;
      rim.position.x=s*.717;
      rims.add(rim);
    }
  }
  shaft.add(plates);
  const bench = new THREE.Group();
  const top = new THREE.Mesh(new THREE.BoxGeometry(.288,.053,1.23),pad);
  const outline = new THREE.LineSegments(new THREE.EdgesGeometry(top.geometry),
    new THREE.LineBasicMaterial({transparent:true,opacity:.36,color:0x8192a5,depthWrite:false}));
  bench.add(top,outline);
  for (const z of [-.44,.44]) {
    const leg=new THREE.Mesh(new THREE.BoxGeometry(.048,.4,.049),pad);
    leg.position.set(0,-.222,z);
    bench.add(leg);
    cylinder(bench,.017,.39,0,edge);
    bench.children.at(-1).position.set(0,-.406,z);
  }
  g.add(shaft,bench);
  g.traverse(o=>{o.raycast=()=>{};});
  g.userData={shaft,plates,rims,bench,metal,edge,pad};
  g.visible=false;
  return g;
}

function updateExerciseEquipment() {
  if (!equipGroup) return;
  const e=latestBlended?.diag?.equipment;
  equipGroup.visible=appMode==='exercise' && !!e;
  if (!equipGroup.visible) return;
  const {shaft,plates,rims,bench,metal,edge,pad}=equipGroup.userData;
  metal.color.setHex(isLight()?0x7c899c:0xd3dfea);
  edge.color.copy(metal.color);
  pad.color.copy(metal.color);
  shaft.position.fromArray(e.center);
  updatePlateOpacity();
  plates.visible=e.type!=='pullup';
  // 450 mm outer diameter including the wire radius. Leave sleeves and
  // collars at their original size. Shaft height comes from the grip IK.
  const rimScale=e.type==='deadlift' ? .225/(.156+.0035) : 1;
  rims.scale.set(1,rimScale,rimScale);
  bench.visible=e.type==='bench';
  bench.position.set(0,e.bench_y-.0265,-.195);
}

function updatePlateOpacity() {
  const {shaft,edge}=equipGroup.userData;
  const sight=camera.position.clone().sub(shaft.position).normalize();
  const edgeAlpha=.28-.20*THREE.MathUtils.smoothstep(Math.abs(sight.x),.80,.99);
  edge.opacity=edgeAlpha;
}

// Keep the two hands on a single shaft between sampled IK poses. The elbow
// pole comes from the interpolated pose. Each correction is a rigid rotation.
function closeGrip(deltas, equipment, gender) {
  const v=a=>new THREE.Vector3().fromArray(a);
  const rest=TWIN_DATA.rest_joints[gender];
  for (const side of ['left','right']) {
    const sign=side==='left'?1:-1;
    const arm=deltas['humerus_'+side], fore=deltas['forearm_'+side];
    const hand=deltas['hand_'+side], ulna=deltas['ulna_'+side];
    const start=v(arm.p1), elbow=v(fore.p1), wrist=v(hand.p1);
    const grip=v(rest.grip);
    grip.x*=sign;
    const end=transformPointBySeg(grip,hand,new THREE.Vector3());
    const target=v(equipment.center);
    target.x+=sign*equipment.half_grip;
    const axis=target.clone().sub(start), length=axis.length();
    axis.normalize();
    const upper=elbow.clone().sub(start), low=end.clone().sub(elbow);
    const along=(length*length+upper.lengthSq()-low.lengthSq())/(2*length);
    const radius=Math.sqrt(Math.max(0,upper.lengthSq()-along*along));
    const pole=upper.clone().addScaledVector(axis,-upper.dot(axis)).normalize();
    const joint=start.clone().addScaledVector(axis,along).addScaledVector(pole,radius);
    const q=new THREE.Quaternion().setFromUnitVectors(upper.normalize(),joint.clone().sub(start).normalize());
    arm.dq.premultiply(q);
    const distal=target.clone().sub(joint).normalize();
    q.setFromUnitVectors(low.normalize(),distal);
    fore.p1=joint.toArray();
    fore.dq.premultiply(q);
    ulna.p1=fore.p1;
    ulna.dq.premultiply(q);
    hand.p1=wrist.sub(elbow).applyQuaternion(q).add(joint).toArray();
    hand.dq.premultiply(q);
    // Pronate toward the bar without shifting the wrist or palm station.
    const x=new THREE.Vector3(1,0,0).applyQuaternion(hand.dq).projectOnPlane(distal).normalize();
    const shaft=new THREE.Vector3(-1,0,0).projectOnPlane(distal).normalize();
    const roll=Math.atan2(x.clone().cross(shaft).dot(distal),x.dot(shaft));
    hand.dq.premultiply(q.setFromAxisAngle(distal,roll));
  }
}

// Rest-space phalangeal joint centres taken from the two exported GLBs.
// A flexed grip is a display pose only. It supplies no forces to OpenSim.
// Precompute tendon flexion in the same rest frame as the phalanges. Blend
// across adjacent digit joints so the sheath and long tendons stay continuous.
function curlHandTissue(rest,gender) {
  const scale=gender==='female'?.936:1;
  const out=rest.slice();
  const smooth=THREE.MathUtils.smoothstep;
  for (let i=0;i<rest.length;i+=3) {
    const y0=rest[i+1]/scale;
    if (y0>.817) continue;
    const little=1-smooth(Math.abs(rest[i]),.242,.267);
    const outer=smooth(Math.abs(rest[i]),.293,.324);
    let y=y0, z=rest[i+2]/scale;
    const bend=(cy,cz,angle)=>{
      const a=-angle*(1-smooth(y0,cy-.007,cy+.008))*Math.PI/180;
      const c=Math.cos(a), s=Math.sin(a);
      const dy=y-cy,dz=z-cz;
      y=cy+dy*c-dz*s;
      z=cz+dy*s+dz*c;
    };
    bend(.728+.021*little+.004*outer,.069-.009*(outer+little),49);
    bend(.748+.018*little,.047,72);
    bend(.786+.014*little,.026,48);
    out[i+1]=y*scale;
    out[i+2]=z*scale;
  }
  return out;
}

function curledFinger(raw,gender,pos,rot) {
  const m=/^(Proximal|Middle|Distal) phalanx of (first|second|third|fourth|fifth) finger of hand\.([lr])$/i.exec(raw);
  if (!m) return null;
  const sign=m[3]==='l'?1:-1, female=gender==='female';
  const p=pos.clone(), q=rot.clone();
  const rotate=(x,y,z,axis,deg)=>{
    const origin=new THREE.Vector3(x*sign,y,z).multiplyScalar(.001);
    const r=new THREE.Quaternion().setFromAxisAngle(axis,THREE.MathUtils.degToRad(deg));
    p.sub(origin).applyQuaternion(r).add(origin);
    q.premultiply(r);
  };
  const axis=new THREE.Vector3(1,0,0);
  if (m[2]==='first') {
    if (m[1]==='Distal') rotate(...(female?[345,754,46]:[334,804,50]),new THREE.Vector3(0,1,0),-48*sign);
    rotate(...(female?[340,779,27]:[323,829,29]),new THREE.Vector3(0,1,0),-53*sign);
  } else {
    const i=['second','third','fourth','fifth'].indexOf(m[2]);
    const [a,b,c]=female?[[736,699,685],[737,698,679],[740,703,684],[749,716,700]][i]
                         :[[785,748,732],[786,746,725],[790,752,730],[800,766,749]][i];
    if (m[1]==='Distal') rotate(0,c,[60,69,69,60][i]*(female ? .936 : 1),axis,-49);
    if (m[1]!=='Proximal') rotate(0,b,[43,48,47,45][i]*(female ? .936 : 1),axis,-72);
    rotate(0,a,26*(female ? .936 : 1),axis,-48);
  }
  return {p,q};
}

// Keep the hinge and the jaw translation in skull space through the slider
// and during playback. Interpolating two world coordinates can open a rigid jaw.
function attachJaw(deltas, from, to, t) {
  const head = deltas.skull, jaw = deltas.mandible;
  const local = state => {
    const q = new THREE.Quaternion(...state.skull.dq).normalize().invert();
    const offset = new THREE.Vector3(...state.mandible.p1)
      .sub(new THREE.Vector3(...state.skull.p1)).applyQuaternion(q);
    return {offset, q:q.multiply(new THREE.Quaternion(...state.mandible.dq).normalize())};
  };
  const a = local(from), b = local(to);
  jaw.p1 = a.offset.lerp(b.offset,t).applyQuaternion(head.dq)
    .add(new THREE.Vector3(...head.p1)).toArray();
  jaw.dq.copy(head.dq).multiply(a.q.slerp(b.q,t)).normalize();
}

// Interpolate OpenSim samples separately. All other displayed lengths use
// the actual interpolated bone transforms, including between sampled poses.
function updateAnchorLengths(deltas, muscles) {
  const start = new THREE.Vector3(), end = new THREE.Vector3();
  for (const m of TWIN_DATA.muscle_catalog) {
    const mt = muscles[m.id];
    if (mt.is_opensim) continue;
    const anchors = currentGender === 'female' ? m.anc_f : m.anc_m;
    start.fromArray(anchors);
    end.fromArray(anchors, 3);
    const rest = start.distanceTo(end);
    transformPointBySeg(start, deltas[m.seg_start], start);
    transformPointBySeg(end, deltas[m.seg_end], end);
    const length = start.distanceTo(end);
    mt.neutral_mm = rest * 1000;
    mt.length_mm = length * 1000;
    // Keep accessory anchor distances for placement checks, never infer strain.
    const pct = m.layer === 'fascia' ? 0 : Math.round((length / rest - 1) * 10000) / 100;
    mt.delta_pct = Object.is(pct,-0) ? 0 : pct;
  }
}

function getExerciseBlendedState() {
  const ex = EX_DATA.exercises[currentExerciseId];
  const modeObj = ex.modes.ideal;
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
    _qA.set(...dA.dq).normalize();
    _qB.set(...dB.dq).normalize();
    _qOut.copy(_qA).slerp(_qB, frac);
    bone_deltas[seg] = {
      p0: dA.p0,
      p1: [lerp(dA.p1[0], dB.p1[0], frac), lerp(dA.p1[1], dB.p1[1], frac), lerp(dA.p1[2], dB.p1[2], frac)],
      dq: new THREE.Quaternion(_qOut.x, _qOut.y, _qOut.z, _qOut.w),
    };
  }

  attachJaw(bone_deltas, f0.bone_deltas, f1.bone_deltas, frac);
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
        ? `OpenSim 4.5.2 估算 · 归一化肌纤维长 l̃=${lt.toFixed(2)}`
        : (dl <= -2.5 ? '几何估计 · 缩短' : (dl >= 2.5 ? '几何估计 · 拉长' : '动态稳定中立')),
    };
  }

  const d0=f0.diag, d1=f1.diag;
  const diag={};
  for (const key of Object.keys(d0)) {
    if (typeof d0[key]==='number') diag[key]=lerp(d0[key],d1[key],frac);
  }
  const e=d0.equipment;
  diag.equipment={...e,center:e.center.map((v,i)=>lerp(v,d1.equipment.center[i],frac)),
    half_grip:lerp(e.half_grip,d1.equipment.half_grip,frac)};
  closeGrip(bone_deltas,diag.equipment,currentGender);
  const focus=f0.focus.map((a,i)=>{
    const b=f1.focus[i], row={name:a.name,osim_id:a.osim_id};
    for (const k of ['l_activation','r_activation','l_n','r_n']) row[k]=lerp(a[k],b[k],frac);
    row.delta=row.r_activation-row.l_activation;
    return row;
  });
  return {face_and_jaw:TWIN_DATA.genders[currentGender].states.neutral.face_and_jaw,bone_deltas,muscles,diag,focus};
}

function renderExercisePanel(diag, focus) {
  const signed=v=>(v>=.005?'+':'')+(Math.abs(v)<.005?0:v).toFixed(2);
  document.getElementById('exPhaseTag').textContent=`拟合周期 ${Math.round(exPhaseU*100)}%`;
  const cards=[
    ['屈髋 / 屈膝',`${diag.hip_flex_avg_deg.toFixed(0)}° / ${diag.knee_flex_avg_deg.toFixed(0)}°`],
    ['肩高差 · 右减左',signed(diag.shoulder_diff_mm)+' mm'],
    ['骨盆侧移 · 左为正',signed(diag.pelvis_shift_mm)+' mm'],
    ['C7 相对骶骨 · 左为正',signed(diag.spine_drift_mm)+' mm']
  ];
  document.getElementById('exDiagGrid').innerHTML=cards.map(([k,v])=>
    `<div class="sum-card"><div class="sum-k">${k}</div><div class="sum-v">${v}</div></div>`).join('');
  const entries=focus.map(r=>`<div class="ex-frow" title="${r.osim_id}">
    <div class="ex-frow-top"><strong>${r.name}</strong>
    <span class="ex-frow-asym">差 ${signed(r.delta)} pp</span></div>
    <div class="ex-frow-vals"><span>左 <strong>${r.l_activation.toFixed(1)}%</strong> · ${r.l_n.toFixed(0)} N</span>
    <span>右 <strong>${r.r_activation.toFixed(1)}%</strong> · ${r.r_n.toFixed(0)} N</span></div></div>`).join('');
  document.getElementById('exFocusTable').innerHTML=entries+
    `<div class="ex-foot">按标准周期平均主动肌力选取前五。差值为右减左的激活百分点。<br>
      关节残差 ${diag.residual_nm.toFixed(1)} N·m　支撑余矩 ${diag.support_nm.toFixed(1)} N·m
      ${Math.max(diag.residual_nm,diag.support_nm)>5?'<b>力矩未充分平衡，谨慎解读</b>':''}</div>`;
}

function switchAppMode(newMode) {
  if (newMode === 'exercise' && !EX_DATA) return;
  const entering=newMode==='exercise' && appMode!=='exercise';
  const leaving=newMode==='static' && appMode==='exercise';
  if (entering) {
    if (boneMode) setBoneMode(false);
    flushEdit();
    document.querySelector('[data-mode=active]').disabled=false;
    if (!EX_DATA.exercises[currentExerciseId]) currentExerciseId=EX_DATA.exercise_order[0];
    staticColorMode=colorMode;
  }
  appMode = newMode;
  if (entering || leaving) {
    setColorMode(entering?'active':staticColorMode);
  }
  document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b.dataset.appmode === appMode));
  const isEx = appMode === 'exercise';
  ui('btnCurrentTemplate').disabled=isEx;
  ui('btnCurrentTemplate').querySelector('small').textContent=isEx ?
    '请先切回静态体态' : '含静态体态和体格，请谨慎分享';
  ui('jsonDropHint').classList.add('hidden');

  document.getElementById('exerciseControlSec')?.classList.toggle('hidden', !isEx);
  document.getElementById('exerciseBiomechSec')?.classList.toggle('hidden', !isEx);
  document.getElementById('staticSummarySec')?.classList.toggle('hidden', isEx);
  document.getElementById('staticBottomControls')?.classList.toggle('hidden', isEx);
  document.getElementById('exerciseBottomControls')?.classList.toggle('hidden', !isEx);

  if (isEx) {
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

  const camMap = {
    fitness_squat: {pos:[1.65,1.12,2.96],target:[0,.86,0]},
    fitness_deadlift: {pos:[2.1,1.12,2.60],target:[0,.85,.04]},
    fitness_bench: {pos:[2.05,1.46,1.53],target:[0,.59,.08]},
    fitness_pullup: {pos:[1.19,1.53,3.97],target:[0,1.26,-.1]},
    fitness_row: {pos:[2.31,1.3,2.17],target:[0,.75,.12]},
    fitness_ohp: {pos:[1.3,1.13,3.99],target:[0,1.04,0]},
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
  if (edit) return customState();
  const gStates = TWIN_DATA.genders[currentGender].states;
  const sFrom = gStates.example;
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
    _qA.set(...dA.dq).normalize();
    _qB.set(...dB.dq).normalize();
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
  if (t > 0 && t < 1) {
    // 中间姿态须与编辑入口使用相同关节参数，避免对世界点线性插值导致断链。
    preview ||= new Skeleton(TWIN_DATA,currentGender);
    preview.solve(sourcePose());
    Object.assign(bone_deltas,readDeltas(preview));
  } else attachJaw(bone_deltas, sFrom.bone_deltas, sTo.bone_deltas, t);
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
  const name=meta.name_en;
  const rest=TWIN_DATA.rest_joints[female?'female':'male'];
  const side=meta.side==='left'?1:-1;
  const [sx,sy,sz]=rest.shoulder;
  const level=female ? .936 : 1;
  const dJoint=Math.hypot(p.x-side*sx,p.y-sy,p.z-sz);
  // The attachment is just inferior and anterior to the glenohumeral centre.
  // At 110 mm and beyond, humeral influence is identically zero.
  if (/latissimus dorsi|pectoralis major/i.test(name)) {
    const dHum=Math.hypot(p.x-side*(sx+.005*level),p.y-(sy-.03*level),p.z-(sz+.018*level));
    const tendon=1-smooth(dHum,.018,.110);
    if (S.startsWith('humerus_')) {
      return tendon>0 ? 1-tendon : 2-smooth(p.y,1.005*level,1.236*level);
    }
    // Both the sternal and clavicular origins stay on the thorax.
    const chest=/clavicular/i.test(name)?1-smooth(p.y,sy-.078,sy+.012):
      smooth(p.y,sy-.215,sy-.085);
    return chest+(1-chest)*smooth(.149-dHum,0,.039)+tendon;
  }
  if (E.startsWith('humerus_') && /deltoid/i.test(name)) {
    const toArm=1-smooth(p.y,sy-.115*level,sy+.02*level);
    return S===M?1+toArm:smooth(t,0,.28)+smooth(t,.28,.90);
  }
  if (E.startsWith('humerus_') && /teres major|teres minor|spinatus|subscapularis/i.test(name))
    return 2-smooth(dJoint,.024,.100);
  if (/coracobrachialis/i.test(name) && E.startsWith('humerus_'))
    return 1+smooth(t,.025,.52);
  if (S.startsWith('femur_') && E.startsWith('foot_')) return knee+ankle;
  if (S.startsWith('femur_') && E.startsWith('tibia_')) return M===S?1+knee:knee;
  if (S.startsWith('tibia_') && E.startsWith('foot_')) return 1+ankle;
  if (E.startsWith('forearm_') && M.startsWith('humerus_'))
    return (S===M?1:smooth(t,0,.30))+elbow;
  if (S.startsWith('humerus_') && E.startsWith('forearm_')) return 1+elbow;
  if (M===S) return 1+smooth(t,0,1);
  if (M===E) return smooth(t,0,1);
  return smooth(t,0,.5)+smooth(t,.5,1);
}

// Limit local surface strain after DQS. Weld coincident seam vertices once,
// then solve on the unique edges of the neutral triangle mesh. The values
// here are display constraints, independent of force or activation.
function shoulderSurface(geometry,meta,rest,weights) {
  if (!/latissimus dorsi|pectoralis major|deltoid|teres major|teres minor|spinatus|subscapularis|coracobrachialis|biceps brachii|triceps brachii|brachioradialis/i.test(meta.name_en)) return null;
  const sheet=/latissimus dorsi|pectoralis major/i.test(meta.name_en);
  const start=meta.seg_start.startsWith('humerus_');
  const nodes=new Map(), edges=[], seen=new Set(), seams=[];
  const indices=geometry.index?.array, n=weights.length;
  const ids=new Uint32Array(n), free=new Uint8Array(n);
  for(let i=0;i<n;i++){
    const j=3*i, key=rest[j]+','+rest[j+1]+','+rest[j+2];
    if(!nodes.has(key))nodes.set(key,i);
    ids[i]=nodes.get(key);
    if(ids[i]!==i)seams.push(j,3*ids[i]);
    // Never displace the area of a sheet outside the humeral transition.
    free[i]=(!sheet || (start ? weights[i]<1 : weights[i]>1)) ? 1 : 0;
  }
  for(let i=0;i<(indices?.length??n);i++){
    const j=i%3===2 ? i-2 : i+1;
    const a=ids[indices?indices[i]:i], b=ids[indices?indices[j]:j];
    if(a===b || !(free[a]+free[b])) continue;
    const key=Math.min(a,b)*n+Math.max(a,b);
    if(seen.has(key))continue;
    seen.add(key);
    const l=3*a,r=3*b;
    const len=Math.hypot(rest[r]-rest[l],rest[r+1]-rest[l+1],rest[r+2]-rest[l+2]);
    if(len>1e-6)edges.push([l,r,len,free[a]/(free[a]+free[b])]);
  }
  return {edges:new Float32Array(edges.sort((p,q)=>q[2]-p[2]).flat()),seams:new Uint32Array(seams)};
}

function relaxShoulderSurface(pos,{edges,seams}){
  // Process short edges last so larger corrections cannot open a seam.
  for(let pass=0;pass<32;pass++){
    let changed=false;
    for(let j=0;j<edges.length;j+=4){
      const a=edges[j], b=edges[j+1], len=edges[j+2], share=edges[j+3];
      const dx=pos[b]-pos[a],dy=pos[b+1]-pos[a+1],dz=pos[b+2]-pos[a+2];
      const d2=dx*dx+dy*dy+dz*dz;
      const min=.70*len,max=1.42*len;
      if((d2>=min*min && d2<=max*max) || d2<1e-16)continue;
      const change=1-(d2>max*max?max:min)/Math.sqrt(d2);
      if(Math.abs(change)>.001)changed=true;
      const l=change*share, r=change*(1-share);
      pos[a]+=dx*l;pos[a+1]+=dy*l;pos[a+2]+=dz*l;
      pos[b]-=dx*r;pos[b+1]-=dy*r;pos[b+2]-=dz*r;
    }
    if(!changed)break;
  }
  for(let j=0;j<seams.length;j+=2){
    const a=seams[j],b=seams[j+1];
    pos[a]=pos[b];pos[a+1]=pos[b+1];pos[a+2]=pos[b+2];
  }
}

// 四元数线性组合的实部和对偶部分共同除以范数。直接展开 q·v·q* 与 2u·q*，
// 避免在顶点内循环构建临时对象。运动时同步旋转中立法线，停手再按三角面精确重建。
function skinVertices(arr,normals,restNormals,rw,weights,pair,signs) {
  let minX=Infinity,minY=Infinity,minZ=Infinity,maxX=-Infinity,maxY=-Infinity,maxZ=-Infinity;
  for(let i=0;i<weights.length;i++) {
    const i3=i*3, j=weights[i]>=1?1:0;
    const A=pair[j], B=pair[j+1], w=weights[i]-j, a=1-w, b=w*signs[j];
    const x=a*A.q.x+b*B.q.x,y=a*A.q.y+b*B.q.y,z=a*A.q.z+b*B.q.z,t=a*A.q.w+b*B.q.w;
    const u=a*A.u.x+b*B.u.x,v=a*A.u.y+b*B.u.y,s=a*A.u.z+b*B.u.z,h=a*A.u.w+b*B.u.w;
    const f=2/(x*x+y*y+z*z+t*t);
    const vx=rw[i3],vy=rw[i3+1],vz=rw[i3+2];
    const ax=y*vz-z*vy+u,ay=z*vx-x*vz+v,az=x*vy-y*vx+s;
    const ox=vx+f*(t*ax+y*az-z*ay-h*x);
    const oy=vy+f*(t*ay+z*ax-x*az-h*y);
    const oz=vz+f*(t*az+x*ay-y*ax-h*z);
    arr[i3]=ox;arr[i3+1]=oy;arr[i3+2]=oz;
    if(ox<minX) minX=ox;if(ox>maxX) maxX=ox;
    if(oy<minY) minY=oy;if(oy>maxY) maxY=oy;
    if(oz<minZ) minZ=oz;if(oz>maxZ) maxZ=oz;
    if (normals) {
      const nx=restNormals[i3], ny=restNormals[i3+1], nz=restNormals[i3+2];
      const rx=y*nz-z*ny, ry=z*nx-x*nz, rz=x*ny-y*nx;
      normals[i3]=nx+f*(t*rx+y*rz-z*ry);
      normals[i3+1]=ny+f*(t*ry+z*rx-x*rz);
      normals[i3+2]=nz+f*(t*rz+x*ry-y*rx);
    }
  }
  return [minX,minY,minZ,maxX,maxY,maxZ];
}

function keepUnchangedSegments(deltas) {
  const old=activeRig.lastDeltas;
  if (old) for(const k in deltas) {
    const a=old[k], b=deltas[k];
    if (a && a.p0.every((x,i)=>x===b.p0[i]) && a.p1.every((x,i)=>Math.abs(x-b.p1[i])<1e-12)
        && Math.abs(a.dq.x-b.dq.x)<1e-12 && Math.abs(a.dq.y-b.dq.y)<1e-12
        && Math.abs(a.dq.z-b.dq.z)<1e-12 && Math.abs(a.dq.w-b.dq.w)<1e-12)
      deltas[k]=a;
  }
  activeRig.lastDeltas=deltas;
}

function refreshAll() {
  syncTracks();
  if (!activeRig || !TWIN_DATA) return;
  latestBlended = getBlendedState();
  const { bone_deltas, face_and_jaw, muscles } = latestBlended;
  if (!latestBlended.custom) updateAnchorLengths(bone_deltas, muscles);
  keepUnchangedSegments(bone_deltas);
  const moving=interactive();
  document.body.classList.toggle('pose-moving',moving);
  ui('btnBoneDrag').classList.toggle('hidden',appMode!=='static');
  ui('customBar').classList.toggle('hidden',appMode!=='static' || !edit);
  ui('btnUndo').disabled=!undoStack.length;
  document.querySelector('[data-mode=active]').disabled=appMode==='static' && !!edit;
  const source=edit?.name || '自定义体态';
  if (ui('poseState').textContent!==source) {
    ui('poseState').textContent=source;
    ui('poseState').title=source;
  }
  ui('boneDetail').classList.toggle('hidden',!boneMode);

  // 1. 驱动全部 300+ 真实医学骨骼/椎间盘位姿
  for (const bMesh of activeRig.bonesList) {
    const seg=bMesh.userData.seg;
    const d = (bMesh.userData.ulna && bone_deltas[seg.replace('forearm_', 'ulna_')])
      || bone_deltas[seg] || bone_deltas.pelvis;
    const curled=appMode==="exercise" && bMesh.userData.curled;
    transformPointBySeg(curled ? curled.p : bMesh.userData.restPos, d, _v0);
    bMesh.position.copy(_v0);
    bMesh.quaternion.copy(d.dq).multiply(curled ? curled.q : bMesh.userData.restQuat);
  }

  // 2. 驱动脊柱中轴参考线
  const axAttr = activeRig.spineLine.geometry.attributes.position;
  activeRig.spineNames.forEach((sName, idx) => {
    const p1 = bone_deltas[sName].p1;
    axAttr.setXYZ(idx, p1[0], p1[1], p1[2]);
  });
  axAttr.needsUpdate = true;

  // 3. 驱动 100% 全部 669 件肌肉与附属结构网格变形、显隐、红蓝热力着色与选中高亮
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
    const dM = (meta.seg_mid.startsWith('forearm_') && ulna) || bone_deltas[meta.seg_mid] || dS;
    const u=mesh.userData;
    const changed=u.dS!==dS || u.dM!==dM || u.dE!==dE || u.mode!==appMode;
    u.dS=dS;u.dM=dM;u.dE=dE;u.mode=appMode;
    if (u.useDqs && changed) {
      const posAttr = mesh.geometry.attributes.position;
      const arr = posAttr.array;
      const rw = (appMode==='exercise' && mesh.userData.gripWorldArr) || mesh.userData.restWorldArr;
      const sectionWeights = mesh.userData.sectionWeights;
      const cnt = sectionWeights.length;
      const pair = [dS,dM,dE].map(d=>({q:d.dq,u:dualPart(d)}));
      // A broad sheet slides over the axilla. Rotate its insertion station
      // rigidly with the humerus, keeping the surrounding tendon cross-section
      // in the thoracic frame. Applying arm roll to the whole blended strip
      // would sweep the posterior fibres out in front of the chest.
      if (/latissimus dorsi|pectoralis major/i.test(meta.name_en)) {
        const index=meta.seg_start.startsWith('humerus_')?0:2;
        const hum=index===0?dS:dE;
        const side=meta.side==='left'?1:-1;
        const scale=hum.p0[1]/1.415;
        const insertion=new THREE.Vector3().fromArray(hum.p0);
        insertion.addScaledVector(new THREE.Vector3(side*.005,-.030,.018),scale);
        const to=transformPointBySeg(insertion,hum,new THREE.Vector3());
        const slide={p0:insertion.toArray(),p1:to.toArray(),dq:dM.dq};
        pair[index]={q:slide.dq,u:dualPart(slide)};
      }
      const signs = [0,1].map(i=>pair[i].q.dot(pair[i+1].q)<0?-1:1);
      const norm=mesh.geometry.attributes.normal;
      let [minX,minY,minZ,maxX,maxY,maxZ]=skinVertices(arr,moving ? norm.array : null,
        u.restNormals,rw,sectionWeights,pair,signs);
      if (appMode==='exercise' && mesh.userData.surface) {
        relaxShoulderSurface(arr,mesh.userData.surface);
        minX=minY=minZ=Infinity;
        maxX=maxY=maxZ=-Infinity;
        for(let i=0;i<arr.length;i+=3){
          minX=Math.min(minX,arr[i]);maxX=Math.max(maxX,arr[i]);
          minY=Math.min(minY,arr[i+1]);maxY=Math.max(maxY,arr[i+1]);
          minZ=Math.min(minZ,arr[i+2]);maxZ=Math.max(maxZ,arr[i+2]);
        }
      }
      posAttr.needsUpdate = true;
      if (moving) norm.needsUpdate=true;
      else mesh.geometry.computeVertexNormals();
      u.updateNormals=moving;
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
    } else if (u.useDqs && u.updateNormals && !moving) {
      mesh.geometry.computeVertexNormals();
      u.updateNormals=false;
    } else if (!u.useDqs && changed) {
      transformPointBySeg(mesh.userData.restPos, dS, _v0);
      mesh.position.copy(_v0);
      mesh.quaternion.copy(dS.dq).multiply(mesh.userData.restQuat);
      mesh.userData.worldCenter.copy(_v0);
    }

    // 实时刷红/蓝热力颜色 + 肌肉整体透明度透视（筋膜层主动开启时以半透明薄膜呈现，绝不糊死内部肌肉！）
    const hex = meta.layer === 'fascia' ? 0xdbeafe : colorMode==='active'
      ? activeMuscleColorHex(mt, isLight())
      : getMuscleColorHex(mt.delta_pct, mt.tension_index);
    mesh.material.color.setHex(hex);
    const isSel = !boneMode && highlightSelection && selectedMuscleId === meta.id;
    const isHov = hoveredMuscleId === meta.id;
    const baseOp = meta.layer === 'fascia' ? Math.min(0.32, muscleOpacity) : muscleOpacity;
    const effOpacity = (isSel || isHov) ? Math.max(0.85, baseOp) : baseOp;
    const isTrans = effOpacity < 0.99;
    if (mesh.material.transparent !== isTrans) {
      mesh.material.transparent = isTrans;
      mesh.material.depthWrite = !isTrans;
      mesh.material.needsUpdate = true;
    }
    // 半透明双面材质在拖动时合并成单遍绘制，松开后恢复双遍背面排序。
    mesh.material.forceSinglePass=moving && isTrans;
    mesh.material.opacity = effOpacity;
    if (muscleOpacity <= 0.01 && !isSel) {
      mesh.visible = false;
    }
    mesh.material.emissive.setHex(isSel ? 0x38bdf8 : (isHov ? 0xfbbf24 : 0x000000));
    mesh.material.emissiveIntensity = isSel ? (edit && appMode==='static' ? .13 : .55) : (isHov ? 0.35 : 0.0);
  }
  activeRig.bonesGroup.visible = document.getElementById('chkBones').checked;
  activeRig.musclesGroup.visible = true;
  document.getElementById('visibleCountBadge').textContent = `${visibleCount} / ${TWIN_DATA.muscle_catalog.length} 件显示`;

  // 4. Reference lines follow the same rigid transforms as the meshes.
  const { midLine, eyeLine, mouthLine, jawLine, s } = activeRig.faceGuides.userData;
  const guide = (line, d, x, y, z) => {
    const attr = line.geometry.attributes.position;
    for (let i=0; i<2; ++i) {
      _v0.set(x ? (2*i-1)*x : 0, 1.615 + (x ? y : (1-2*i)*y), z).multiplyScalar(s);
      transformPointBySeg(_v0, d, _v0);
      attr.setXYZ(i, _v0.x, _v0.y, _v0.z);
    }
    attr.needsUpdate = true;
    line.geometry.computeBoundingSphere();
  };
  guide(midLine, bone_deltas.skull, 0, .11, .115);
  guide(eyeLine, bone_deltas.skull, .068, .015, .115);
  guide(mouthLine, bone_deltas.skull, .052, -.048, .115);
  guide(jawLine, bone_deltas.mandible, .072, -.082, .095);

  if (appMode === 'exercise' && latestBlended.diag) {
    updateExerciseEquipment();
    renderExercisePanel(latestBlended.diag, latestBlended.focus);
    if (activeRig.faceGuides) activeRig.faceGuides.visible = false;
  } else {
    updateExerciseEquipment();
    if (activeRig.faceGuides) activeRig.faceGuides.visible = document.getElementById('chkFaceGuides').checked;
    renderSummaryCards(face_and_jaw, bone_deltas);
  }
  if (!moving || performance.now()-lastRankTime>=120) renderMuscleList();
  if (selectedMuscleId) renderSelectedDetail(selectedMuscleId);
  else if (boneMode) renderBoneDetail();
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

  const { height_cm: height, weight_kg: weight } = edit?.engine.profile.anthropometry ?? TWIN_DATA.anthropometry ?? {};
  const showSize=x=>Number(x.toFixed(2));
  const size = edit?.imported
    ? (currentGender==='male'?'男性 ':'女性 ')+showSize(height)+'cm/'+showSize(weight)+'kg'
    : Number.isFinite(height)
    ? (currentGender === 'male'
      ? `男性 ${Math.round(height)}cm${Number.isFinite(weight) ? `/${Math.round(weight)}kg` : ''}`
      : `女性 ${Math.round(height * 1.64 / 1.75)}cm`)
    : '—';
  const thorax = Math.abs(tMax) < 0.05 ? '居中' : `${tMax < 0 ? '右' : '左'}${Math.abs(tMax).toFixed(1)}mm`;
  const cards = [
    { k: '当前模型', v: size },
    { k: '下颌偏移 / 局部倾角', v: `${jawText} / ${fj.mandible_roll_deg.toFixed(1)}°` },
    { k: '头前引 / 胸椎最大侧移', v: `${fj.head_forward_shift_mm.toFixed(1)}mm / ${thorax}` },
    { k: '模型肩高差', v: shText },
  ];
  document.getElementById('bodySummaryGrid').innerHTML = cards
    .map((c) => `<div class="sum-card"><div class="sum-k">${c.k}</div><div class="sum-v">${c.v}</div></div>`)
    .join('');
}

// 静态榜单复用行节点。连续调节时只刷新可见区域，松手重排全榜。
const rankRows = new Map();
function renderRankRows(wrap,sorted,muscles) {
  const moving=interactive();
  if (moving && wrap.firstElementChild?.dataset.rank) {
    const top=Math.max(0,Math.floor(wrap.scrollTop/49)-1);
    const end=Math.min(wrap.childElementCount,sorted.length,top+Math.ceil(wrap.clientHeight/49)+3);
    for(let i=top;i<end;i++) fillRow(wrap.children[i],sorted[i]);
    return;
  }
  function fillRow(row,m) {
    const mt=muscles[m.id], value=mt.delta_pct;
    const set=(el,str)=>{if(el.textContent!==str) el.textContent=str;};
    row.dataset.mid=m.id;
    row.classList.toggle('selected',selectedMuscleId===m.id);
    const head=row.firstElementChild, val=row.lastElementChild;
    set(head.firstElementChild,m.name_zh+(hiddenMuscles.has(m.id)?' [已隐藏]':''));
    set(head.lastElementChild,REGION_ZH[m.region]+' · '+LAYER_ZH[m.layer]+' · '+
      (m.layer==='fascia'?'仅显示位置':'紧张度 '+mt.tension_index.toFixed(0)));
    val.className='m-item-val '+(value<-.5?'val-short':value>.5?'val-long':'');
    set(val,m.layer==='fascia'?'—':(value>=0?'+':'')+value.toFixed(1)+'%');
  }
  if (wrap.firstElementChild && !wrap.firstElementChild.dataset.rank) wrap.replaceChildren();
  for(let i=0;i<sorted.length;i++) {
    let row=rankRows.get(i);
    if (!row) {
      row=document.createElement('div');
      row.className='m-item';
      row.dataset.rank=String(i);
      row.innerHTML='<div><div class="m-item-name"></div><div class="m-item-sub"></div></div><div></div>';
      row.onclick=()=>selectMuscle(row.dataset.mid,true);
      rankRows.set(i,row);
    }
    fillRow(row,sorted[i]);
    if (row.parentElement!==wrap) wrap.append(row);
  }
  while(wrap.childElementCount>sorted.length) wrap.lastChild.remove();
}
function renderMuscleList() {
  lastRankTime=performance.now();
  const wrap = document.getElementById('muscleList');
  const { muscles } = latestBlended;
  const q = searchQuery.trim().toLowerCase();

  const filtered = TWIN_DATA.muscle_catalog.filter((m) => {
    if (!(layerVisibility[m.layer] && (activeRegion === 'all' || m.region === activeRegion))) return false;
    if (q) {
      return m.name_zh.toLowerCase().includes(q) || m.name_en.toLowerCase().includes(q) ||
        (q.includes('髂腰肌') && /iliacus|psoas major/i.test(m.name_en) && m.name_zh.includes(q.replace('髂腰肌',''))) ||
        (q.includes('上斜方肌') && /descending part of trapezius/i.test(m.name_en) && m.name_zh.includes(q.replace('上斜方肌','')));
    }
    // 默认排行过滤掉滑囊/腱鞘等非收缩附属件（搜索时仍可全量搜到，3D画面100%完整保留）
    return m.layer !== 'fascia';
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

    wrap.innerHTML = (appMode==='static'?items:items.slice(0,60)).map((it) => {
      const baseZh = it.left.meta.name_zh.replace(/^左侧/, '');
      const accessory = it.left.meta.layer === 'fascia' || it.right.meta.layer === 'fascia';
      const focusId = Math.abs(it.left.metric.delta_pct) > Math.abs(it.right.metric.delta_pct) ? it.left.meta.id : it.right.meta.id;
      return `
        <div class="m-item ${selectedMuscleId === focusId ? 'selected' : ''}" data-mid="${focusId}">
          <div>
            <div class="m-item-name">${baseZh}</div>
            <div class="m-item-sub">${accessory ? '左 — / 右 — · 不计应变' : `左 ${it.left.metric.delta_pct >= 0 ? '+' : ''}${it.left.metric.delta_pct.toFixed(1)}% / 右 ${it.right.metric.delta_pct >= 0 ? '+' : ''}${it.right.metric.delta_pct.toFixed(1)}%`}</div>
          </div>
          <div class="m-item-val val-asym">${accessory ? '—' : `差 ${it.diff.toFixed(1)}%`}</div>
        </div>`;
    }).join('');
  } else {
    const sorted = [...filtered].sort((a, b) => {
      const va = muscles[a.id].delta_pct;
      const vb = muscles[b.id].delta_pct;
      return activeTab === 'short' ? va - vb : vb - va;
    });
    if (appMode==='static') {
      renderRankRows(wrap,sorted,muscles);
      return;
    }
    wrap.innerHTML = sorted.slice(0, 80).map((m) => {
      const mt = muscles[m.id];
      const cls = mt.delta_pct < -0.5 ? 'val-short' : (mt.delta_pct > 0.5 ? 'val-long' : '');
      const hidTag = hiddenMuscles.has(m.id) ? ' [已隐藏]' : '';
      return `
        <div class="m-item ${selectedMuscleId === m.id ? 'selected' : ''}" data-mid="${m.id}">
          <div>
            <div class="m-item-name">${m.name_zh}${hidTag}</div>
            <div class="m-item-sub">${REGION_ZH[m.region]} · ${LAYER_ZH[m.layer]} · ${m.layer === 'fascia' ? '仅显示位置' : '紧张度 ' + mt.tension_index.toFixed(0)}</div>
          </div>
          <div class="m-item-val ${cls}">${m.layer === 'fascia' ? '—' : `${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(1)}%`}</div>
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

  document.getElementById('btnIsolateSelected').textContent = isolatedMuscleId === mid ? '退出单显' : '单独显示';

  const accessory = meta.layer === 'fascia';
  const pill = document.getElementById('dStatusPill');
  pill.textContent = mt.is_opensim ? 'OpenSim 4.5.2 估算 · l̃='+mt.l_tilde.toFixed(3) : (accessory ? '附属结构 · 仅作几何参考' : '3D 骨段锚点间距');
  document.getElementById('forceDetail').textContent = mt.is_opensim
    ? `${mt.key} · 激活 ${mt.activation.toFixed(1)}% · 主动 ${mt.force.toFixed(1)} N · 被动 ${mt.passive.toFixed(1)} N。通用模型 · 关节按模型限幅 · 准静态估算，支撑力推算，未计惯性。力矩残差 ${mt.residual.toFixed(2)} N·m`
    : (accessory ? '非收缩附属结构（滑囊/筋膜/腱鞘）· 仅呈现 3D 解剖位置，不计算肌纤维应变' : '激活度与肌力未估算。代偿指数为启发式指标。');
  pill.className = 'status-pill';
  pill.classList.toggle('computed', Boolean(mt.is_opensim));
  if (mt.delta_pct <= -0.8) pill.classList.add('short');
  else if (mt.status_code === 'long_tight') pill.classList.add('long-tight');
  else if (mt.delta_pct >= 0.8) pill.classList.add('long');
  else pill.classList.add('ok');

  const dPctEl = document.getElementById('dDeltaPct');
  dPctEl.textContent = accessory ? '—' : `${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(2)}%`;
  dPctEl.style.color = mt.delta_pct < -0.5 ? 'var(--short,var(--red))' : (mt.delta_pct > 0.5 ? 'var(--long,var(--blue))' : 'var(--ink)');

  document.getElementById('dTension').textContent = accessory ? '—' : `${mt.tension_index.toFixed(0)} / 100`;
  document.getElementById('dLengthMm').textContent = accessory || !mt.length_mm ? '—' : `${mt.length_mm.toFixed(0)} / ${mt.neutral_mm.toFixed(0)} mm`;
  const rigid = meta.seg_start === meta.seg_end && meta.layer !== 'fascia';
  document.getElementById('dDesc').textContent = rigid
    ? '单骨附着肌 · 骨骼刚体无相对位移' + (meta.region === 'face_jaw'
      ? '（与现实表情肌张力差异来自软组织习惯）' : '（模型未单独求解节段内运动）')
    : meta.desc;

  const setBar = (barId, valId, v) => {
    const pct = Math.min(100, Math.abs(v) * 8 + 8);
    const bar = document.getElementById(barId);
    bar.style.width = `${pct}%`;
    bar.style.background = v < -0.5 ? '#ff453a' : (v > 0.5 ? '#409cff' : '#a1a1a7');
    document.getElementById(valId).textContent = `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`;
  };
  renderAdjustment(meta);
  if (accessory || !peerL || !peerR) {
    for (const side of ['Left', 'Right']) {
      document.getElementById('lrVal' + side).textContent = '—';
      document.getElementById('lrBar' + side).style.width = '0%';
    }
  } else if (peerL && peerR) {
    setBar('lrBarLeft', 'lrValLeft', latestBlended.muscles[peerL.id].delta_pct);
    setBar('lrBarRight', 'lrValRight', latestBlended.muscles[peerR.id].delta_pct);
  }
}

function selectMuscle(mid, flyCamera = false, highlight = true) {
  if (boneMode) setBoneMode(false);
  flushEdit();
  highlightSelection = highlight;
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
    btn.textContent = `恢复显示 (${hiddenMuscles.size})`;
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
  if (boneMode) {
    if (!draggingBone && !event.buttons) lightBone(pickBone(event),event);
    return;
  }
  if (!activeRig || !latestBlended) return;
  const hitId = getHitMuscleId(event);
  const tip = document.getElementById('hover-tooltip');
  if (hitId) {
    renderer.domElement.style.cursor = 'pointer';
    const meta = activeRig.muscleMap[hitId].userData.meta;
    const mt = latestBlended.muscles[hitId];
    const tag = mt.delta_pct < -0.8 ? '缩短偏紧' : (mt.delta_pct > 0.8 ? '被拉长' : '中立');
    tip.innerHTML = `<strong>${meta.name_zh}</strong> <span style="color:var(--sub)">(${meta.name_en})</span><br/>ΔL: <strong>${mt.delta_pct >= 0 ? '+' : ''}${mt.delta_pct.toFixed(1)}%</strong> · ${tag}`;
    if (meta.layer === 'fascia') {
      tip.innerHTML = `<strong>${meta.name_zh}</strong><br/>仅显示解剖位置，不计算肌纤维应变`;
    } else if (colorMode==='active') {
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
    if (prev && activeRig.muscleMap[prev] && (!highlightSelection || selectedMuscleId !== prev)) {
      activeRig.muscleMap[prev].material.emissive.setHex(0x000000);
      activeRig.muscleMap[prev].material.emissiveIntensity = 0.0;
    }
    if (hitId && activeRig.muscleMap[hitId] && (!highlightSelection || selectedMuscleId !== hitId)) {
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
        ? '<strong>平移模式已开启</strong>：按住鼠标左键上下左右拖动画布（松开 Ctrl 恢复 3D 旋转）'
        : '左键旋转　·　滚轮缩放　·　<strong>Ctrl + 左键</strong> 或右键平移';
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
  if (boneMode || event.ctrlKey || isDraggingViewport) return;
  const hitId = getHitMuscleId(event);
  if (hitId) selectMuscle(hitId, false);
}

function getCamPreset(camKey) {
  const s = currentGender === 'female' ? 0.937 : 1.0;
  const map = {
    full:          { pos: [0.0, 0.86 * s, 3.78], target: [0.0, 0.82 * s, 0.0] },
    face:          { pos: [0.0, 1.63 * s, 0.56], target: [0.0, 1.61 * s, 0.03] },
    neck_shoulder: { pos: [0.16, 1.50 * s, 0.85], target: [0.0, 1.43 * s, 0.0] },
    spine:         { pos: [0.35, 1.22 * s, -1.08], target: [0.0, 1.16 * s, 0.0] },
    pelvis_legs:   { pos: [0.0, 0.54 * s, 1.68], target: [0.0, 0.48 * s, 0.0] },
    back:          { pos: [0.0, 0.86 * s, -3.78], target: [0.0, 0.82 * s, 0.0] },
  };
  if (appMode==='exercise' && latestBlended?.diag?.equipment) {
    const d=latestBlended.bone_deltas;
    const target={face:'skull',neck_shoulder:'T2',spine:'T8',pelvis_legs:'femur_left'}[camKey];
    if (target && d[target]) {
      const focus=new THREE.Vector3().fromArray(d[target].p1);
      const offset=new THREE.Vector3(...map[camKey].pos).sub(new THREE.Vector3(...map[camKey].target));
      if (camKey==='pelvis_legs') focus.lerp(new THREE.Vector3().fromArray(d.foot_left.p1),.45);
      if (camKey==='face') focus.y+=.07*s;
      if (latestBlended.diag.equipment.type==='bench') offset.applyAxisAngle(new THREE.Vector3(1,0,0),-Math.PI/2);
      return {pos:focus.clone().add(offset).toArray(),target:focus.toArray()};
    }
    const kind=latestBlended.diag.equipment.type;
    const [y,dist]=({pullup:[1.2,4.09],bench:[.53,2.65],ohp:[1.02,4.17],row:[.74,3.19]})[kind]||[.85,3.59];
    return {pos:[0,y+(kind==='bench'?1.05:.04),camKey==='back'?-dist:dist],target:[0,y,0]};
  }
  return map[camKey] || map.full;
}

async function switchGender(gender) {
  ui('btnOpenJSON').disabled=true;
  ui('btnImportPose').disabled=true;
  ui('btnCopyTemplate').disabled=true;
  ui('btnTemplateOptions').disabled=true;
  closeTemplateOptions();
  if (boneMode) setBoneMode(false);
  flushEdit();
  if (activeRig) sessions.set(currentGender,{pose:poseSnapshot(),undoStack});
  preview=null;
  const session=sessions.get(gender);
  edit=null;
  undoStack=session?.undoStack || [];
  currentGender = gender;
  document.querySelectorAll('.gender-btn').forEach((b) => b.classList.toggle('active', b.dataset.gender === gender));
  if (activeRig) scene.remove(activeRig.root);
  const nextRig=await loadGenderRig(gender);
  if (gender!==currentGender) return;
  activeRig=nextRig;
  const bones = activeRig.bonesList.length, muscles = Object.keys(activeRig.muscleMap).length;
  if (bones !== 317 || muscles !== 669) throw new Error('解剖网格不完整');
  Object.assign(renderer.domElement.dataset, {gender, bones, muscles});
  renderer.domElement.setAttribute('aria-label',
    (gender === 'male' ? '男性' : '女性') + '模型，' + bones + ' 件骨骼及相关结构，' + muscles + ' 件肌肉及附属结构');
  scene.add(activeRig.root);
  // 同步当前开关状态
  activeRig.bonesGroup.visible = document.getElementById('chkBones').checked;
  activeRig.faceGuides.visible = document.getElementById('chkFaceGuides').checked;
  activeRig.spineLine.visible = document.getElementById('chkWireSpine').checked;
  if (session) setPose(session.pose);
  else refreshAll();
  for (const id of ['btnOpenJSON','btnImportPose','btnCopyTemplate','btnTemplateOptions']) ui(id).disabled=false;
}

// 静态沙盒只保留内存状态。每个性别独立保留调节、锁定和撤销历史。
const ui = id => document.getElementById(id);
const sessions = new Map();
let edit = null, undoStack = [], preview = null;
let boneMode = false, draggingBone = null, hoveredBone = '', lastBone = null;
let boneFade = null;
let originalView = null, pendingEdit = null, sliderGesture = null, repeated = null;
let lastRankTime = -Infinity, lastTicks = '';
const interactive = () => Boolean(draggingBone || sliderGesture || repeated);

function sourcePose() {
  const p = TWIN_DATA.profile_params;
  const out = structuredClone(p.example);
  if (morphAlpha) {
    const blend = (a,b) => {
      for (const key of Object.keys(a)) {
        if (typeof a[key] === 'number' && Number.isFinite(b?.[key])) a[key] = lerp(a[key],b[key],morphAlpha);
        else if (a[key] && typeof a[key] === 'object' && b?.[key]) blend(a[key],b[key]);
      }
    };
    const to = p[targetStateKey];
    for (const key of Object.keys(out)) {
      if (key !== 'meta' && key !== 'anthropometry') blend(out[key],to[key]);
    }
  }
  return out;
}
function newEditor(profile=sourcePose(),name='') {
  const engine = new KinematicSandbox(TWIN_DATA,currentGender,profile);
  return {engine,name,imported:!!name,q:engine.base.slice(),base:engine.base.slice(),locks:new Map(),blocked:null,anchor:null};
}
function startEdit() {
  if (!edit) {
    edit = newEditor();
    if (colorMode !== 'length') document.querySelector('[data-mode=length]').click();
  }
  return edit;
}
function poseSnapshot() {
  return {edit:edit && {...edit,locks:new Map(edit.locks)},targetStateKey,morphAlpha,
    staticColor:appMode==='static'?colorMode:staticColorMode};
}
function record(snapshot) {
  undoStack.push(snapshot);
  if (undoStack.length>100) undoStack.shift();
}
function setPose(snapshot) {
  edit=snapshot.edit;
  targetStateKey=snapshot.targetStateKey;
  morphAlpha=snapshot.morphAlpha;
  const state=TWIN_DATA.genders[currentGender].states[targetStateKey];
  ui('targetPoseSelect').value=targetStateKey;
  ui('morphSlider').value=String(Math.round(100*morphAlpha));
  ui('morphPctVal').textContent=ui('morphSlider').value+'%';
  ui('morphToLabel').textContent=state.name.split('：')[0];
  ui('poseNoteText').textContent=state.description;
  lastBone=null;
  if (edit) edit.engine.set(edit.q);
  if (snapshot.staticColor) {
    if (appMode==='static' && snapshot.staticColor!==colorMode) setColorMode(snapshot.staticColor);
    else if (appMode==='exercise') staticColorMode=snapshot.staticColor;
  }
  refreshAll();
}
function undoEdit() {
  if (interactive() || appMode!=='static') return;
  flushEdit();
  if (undoStack.length) setPose(undoStack.pop());
}
function restorePose(neutral) {
  flushEdit();
  record(poseSnapshot());
  if (boneMode) setBoneMode(false);
  setPose({edit:null,targetStateKey:'neutral',morphAlpha:neutral ? 1 : 0});
  if (neutral) {
    startEdit();
    refreshAll();
  }
}
function leaveCustomPose() {
  flushEdit();
  if (edit) record(poseSnapshot());
  edit=null;
  lastBone=null;
}
function readDeltas(fk) {
  const deltas={};
  for (const k of fk.keys) {
    const d=fk.d[k];
    deltas[k]={p0:d.p0,p1:d.p1.slice(),dq:new THREE.Quaternion().fromArray(d.dq).normalize()};
  }
  return deltas;
}
function customState() {
  const {engine}=edit;
  const muscles=engine.metrics();
  return {custom:true,bone_deltas:readDeltas(engine.fk),face_and_jaw:{...engine.profile.face_and_jaw},muscles};
}
function measureSelected(m) {
  if (edit) return edit.engine.at(m.id);
  // 部分静态读数是 OpenSim 肌腱单元长度。调节始终以同一套 GLB 锚点为准。
  const pts=currentGender==='female'?m.anc_f:m.anc_m;
  const a=new THREE.Vector3().fromArray(pts), b=new THREE.Vector3().fromArray(pts,3);
  const rest=a.distanceTo(b), d=latestBlended.bone_deltas;
  transformPointBySeg(a,d[m.seg_start],a);
  transformPointBySeg(b,d[m.seg_end],b);
  return (a.distanceTo(b)/rest-1)*100;
}
// 骶骨跟随骨盆，手与尺骨跟随前臂。即使骨段名不同，
// 这些组合也没有独立的相对转动，不能用目标长度反解关节。
function motionGroup(seg) {
  if (seg==='sacrum') return 'pelvis';
  return seg.replace(/^(hand|ulna)_/,'forearm_');
}
function renderAdjustment(m) {
  const isStatic=appMode==='static', adjustable=canAdjust(m);
  ui('adjustCard').classList.toggle('hidden',!isStatic || !adjustable || boneMode);
  ui('fixedHint').classList.toggle('hidden',!isStatic || adjustable || boneMode);
  ui('fixedHint').textContent=(m.layer==='fascia'?'非收缩附属结构':'单骨肌')+'无法驱动骨骼联动';
  if (isStatic) {
    ui('poseNoteText').textContent=edit ? '自定义仅保存在内存中。切换目标或拖动底栏可返回预设，支持撤销。'
      : TWIN_DATA.genders[currentGender].states[targetStateKey].description;
  }
  if (boneMode) renderBoneDetail();
  if (!isStatic || !adjustable || boneMode) return;
  const v=measureSelected(m), [lo,hi]=limits(m), slider=ui('adjustSlider');
  const out=v<lo-.001 || v>hi+.001;
  const left=Math.min(lo,Math.floor(v+.001)),right=Math.max(hi,Math.ceil(v-.001));
  const key=[left,right,lo,hi].join();
  if (lastTicks!==key) {
    lastTicks=key;
    slider.min=left;
    slider.max=right;
    ui('adjustRail').style.setProperty('--zero',-left/(right-left));
    let html='';
    for(let k=left;k<=right;k++) {
      const cls=k===0?'zero':k===lo || k===hi?'limit':k%5===0?'major':'';
      html+='<i class="'+cls+'" style="left:'+100*(k-left)/(right-left)+'%"></i>';
    }
    ui('adjustTicks').innerHTML=html;
  }
  // 刻度输入为 1%，指示器保留真实小数（包括几何不可达的终点）。
  slider.step='any';
  slider.value=String(v);
  slider.setAttribute('aria-valuetext',v.toFixed(2)+'%');
  ui('adjustValue').textContent='ΔL '+(v>=0?'+':'')+v.toFixed(2)+'%';
  ui('adjustValue').style.color=v<-.5?'var(--short,var(--red))':v>.5?'var(--long,var(--blue))':'';
  ui('adjustRange').textContent='模拟范围 '+lo+'% ~ +'+hi+'%';
  const blocked=edit?.blocked?.id===m.id ? edit.blocked : null;
  const coupled=motionGroup(m.seg_start)===motionGroup(m.seg_end);
  slider.disabled=coupled;
  ui('btnShorten').disabled=coupled || v<=lo+.001 || blocked?.dir===-1;
  ui('btnLengthen').disabled=coupled || v>=hi-.001 || blocked?.dir===1;
  ui('btnResetMuscle').disabled=!edit?.locks.has(m.id);
  const count=edit?.locks.size || 0;
  ui('btnClearLocks').classList.toggle('hidden',!count);
  ui('lockCount').textContent=count?'协同约束 '+count+' 块肌':'';
  const note=ui('adjustHint');
  note.classList.toggle('warn',!!blocked || out);
  note.textContent=coupled ? '两端骨段在当前模型中同步运动，锚点间距固定。' : blocked?.text || (out?'原始基线已越界，仅可向范围内调整。':
    latestBlended.muscles[m.id].is_opensim?'刻度按三维锚点计算，与下方肌腱单元长度口径不同。':'每格 1% · 仅用于体态模拟');
}

function adjustTarget(id,goal) {
  const before=poseSnapshot(), state=startEdit();
  const {engine,q,base,locks}=state, ref=engine.byId.get(id);
  if (!ref?.active) return;
  const old=engine.at(id), target=THREE.MathUtils.clamp(goal,Math.min(old,ref.min),Math.max(old,ref.max));
  const dir=Math.sign(target-old);
  if (!dir || (state.blocked?.id===id && state.blocked.dir===dir)) {
    if (!before.edit) edit=null;
    refreshAll();
    return;
  }
  const gesture=sliderGesture || repeated;
  if (!gesture?.saved) {
    record(before);
    if (gesture) gesture.saved=true;
  }
  locks.set(id,target);
  // 同一块肌肉的连续操作共用一个可行返回点。q 是上一步的只读快照。
  if (state.anchor?.id!==id) state.anchor={id,q};
  const result=engine.solve(base,locks,q,[],state.anchor);
  let actual=engine.at(id);
  if ((actual-old)*dir<0 || Math.abs(actual-target)>Math.abs(old-target)) {
    engine.set(q);
    actual=old;
  } else state.q=result.q;
  const missed=Math.abs(actual-target)>.012;
  if (missed) locks.set(id,actual);
  const edge=dir<0 ? actual<=ref.min+.001 : actual>=ref.max-.001;
  state.blocked=missed || edge ? {id,dir,text:missed ?
    (result.bound ? result.bound.meta.name_zh+'达到模拟限位，已停在可达长度。' :
      locks.size>1 ? '协同约束下已达可调极限。' : '已达关节生理极限（ROM）或锚点几何极限。') :
    '已达肌肉模拟范围边界。'} : null;
  refreshAll();
}
function queueStep(dir) {
  const id=selectedMuscleId;
  const meta=activeRig.muscleMap[id].userData.meta;
  if (!canAdjust(meta) || ui(dir<0?'btnShorten':'btnLengthen').disabled) return;
  const value=pendingEdit?.id===id ? pendingEdit.value : measureSelected(meta);
  pendingEdit={id,value:value+dir};
}
function flushEdit() {
  const op=pendingEdit;
  pendingEdit=null;
  if (!op || appMode!=='static') return;
  if (op.bone) dragTo(op);
  else adjustTarget(op.id,op.value);
}
function resetLocks(clear) {
  if (!edit) return;
  flushEdit();
  record(poseSnapshot());
  if (clear) edit.locks.clear();
  else edit.locks.delete(selectedMuscleId);
  // 删除锁后从基准重建剩余约束，不沿刚被移除的肌肉回调。
  edit.anchor=null;
  edit.q=edit.engine.fit(edit.base,edit.locks,edit.q).q;
  edit.blocked=null;
  refreshAll();
}
function staticProfile() {
  return edit?.engine.profile ?? sourcePose();
}
function poseJSON() {
  return exportPoseJSON(staticProfile(),TWIN_DATA.profile_params.neutral,edit?.name || '自定义体态',currentGender);
}
async function exportPose() {
  if (!edit) return;
  flushEdit();
  const json=poseJSON(), name='custom_pose_'+new Date().toISOString().replace(/[:.]/g,'-')+'.json';
  // 桌面宿主可能拦截 Blob 下载。支持系统保存时直接调用文件选择器。
  if (window.chrome?.webview && window.showSaveFilePicker) {
    try {
      const file=await window.showSaveFilePicker({suggestedName:name,types:[{description:'体态 JSON',accept:{'application/json':['.json']}}]});
      const stream=await file.createWritable();
      await stream.write(json);
      await stream.close();
      return;
    } catch (e) { if (e.name==='AbortError') return; }
  }
  const link=document.createElement('a');
  link.href=URL.createObjectURL(new Blob([json],{type:'application/json;charset=utf-8'}));
  link.download=name;
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  if (window.chrome?.webview) {
    showCopyText('自定义体态 JSON','若桌面窗口未弹出下载，请复制下方内容并另存为 UTF-8 的 .json 文件。档案含体态数据，请妥善保管。',json);
  }
}

// WebView2 可能禁用剪贴板或一直等待权限。超时后让用户手动复制。
async function writeClipboard(value) {
  let timer;
  try {
    return await Promise.race([
      navigator.clipboard.writeText(value).then(()=>true),
      new Promise(resolve=>{timer=setTimeout(()=>resolve(false),1500);})
    ]);
  } catch { return false; }
  finally { clearTimeout(timer); }
}
function showCopyText(title,hint,text) {
  ui('copyTitle').textContent=title;
  ui('copyHint').textContent=hint;
  ui('exportText').value=text;
  ui('exportFallback').showModal();
  ui('exportText').focus();
  ui('exportText').select();
  ui('exportText').scrollTop=0;
}
function closeTemplateOptions() {
  ui('templateOptions').classList.add('hidden');
  ui('btnTemplateOptions').setAttribute('aria-expanded','false');
}
function bindTemplates() {
  let timeout,request=0;
  const toggle=ui('btnTemplateOptions'), options=ui('templateOptions'), status=ui('templateStatus');
  toggle.onclick=()=>{
    const show=options.classList.toggle('hidden')===false;
    toggle.setAttribute('aria-expanded',String(show));
    if (show) ui('btnNeutralTemplate').focus();
  };
  document.addEventListener('pointerdown',e=>{
    if (!options.contains(e.target) && !toggle.contains(e.target)) closeTemplateOptions();
  });
  document.addEventListener('keydown',e=>{
    if (e.key==='Escape' && !options.classList.contains('hidden')) {
      closeTemplateOptions();
      toggle.focus();
    }
  });
  async function copy(current) {
    closeTemplateOptions();
    if (current && appMode!=='static') return;
    flushEdit();
    const id=++request;
    const name=current?'当前体态模板':'中立隐私模板';
    const text=aiTemplate(TWIN_DATA.profile_params.neutral,current?staticProfile():null);
    clearTimeout(timeout);
    status.classList.remove('copied');
    status.textContent='正在复制…';
    const copied=await writeClipboard(text);
    if (id!==request) return;
    status.textContent=copied ? '已复制'+name : '请手动复制';
    status.classList.toggle('copied',copied);
    if (!copied && !document.querySelector('dialog[open]')) {
      showCopyText(name,'无法自动访问剪贴板。已为你全选，请按 Ctrl+C 复制。'+
        (current?'含当前体格与体态，分享前请核对。':''),text);
    }
    timeout=setTimeout(()=>{
      status.textContent='默认中立隐私模板';
      status.classList.remove('copied');
    },4200);
  }
  ui('btnCopyTemplate').onclick=ui('btnNeutralTemplate').onclick=()=>copy(false);
  ui('btnCurrentTemplate').onclick=()=>copy(true);
}
function jsonRow({label,unit,from,to,path}) {
  const precise=from.toFixed(1)===to.toFixed(1);
  const number=v=>{
    if (Math.abs(v)>1e6) return v.toExponential(3);
    const shown=precise ? String(v) : v.toFixed(1);
    return (v>0?'+':'')+shown;
  };
  const row=document.createElement('div'), key=document.createElement('span');
  const val=document.createElement('span'), next=document.createElement('b');
  row.className='json-row';
  row.title=path+' · '+from+' → '+to+unit;
  key.textContent=label;
  val.textContent=number(from)+' → ';
  next.textContent=number(to)+unit;
  val.append(next);
  row.append(key,val);
  return row;
}
function bindJSONWorkbench() {
  bindTemplates();
  const dialog=ui('jsonWorkbench'), input=ui('jsonInput'), file=ui('jsonFile');
  const clamp=ui('jsonClamp'), replace=dialog.querySelector('[value=replace]');
  const apply=ui('btnApplyPose'), save=ui('btnSavePose'), dropHint=ui('jsonDropHint');
  const recent=[];
  let draft=null, readId=0, serial=0;
  function remember(profile,name) {
    const copy=structuredClone(profile);
    copy.meta={display_name:name};
    recent.unshift({profile:copy,name,serial:++serial});
    if (recent.length>5) recent.pop();
    showRecent();
  }
  function showRecent() {
    const box=ui('recentPoses');
    box.replaceChildren();
    if (!recent.length) {
      const hint=document.createElement('span');
      hint.textContent='仅本次会话保留 5 份，关闭或刷新后清除';
      box.append(hint);
    }
    for (const item of recent) {
      const btn=document.createElement('button');
      btn.type='button';
      btn.title='切换到 '+item.name+' · 可撤销';
      btn.textContent=item.serial+' · '+item.name;
      btn.onclick=()=>commit(item,false);
      box.append(btn);
    }
  }
  function previewInput(message='') {
    ++readId;
    draft=null;
    const status=ui('jsonStatus'), summary=ui('jsonSummary');
    const warnings=ui('jsonWarnings'), limits=ui('jsonLimits'), changes=ui('jsonChanges');
    warnings.replaceChildren();
    limits.replaceChildren();
    changes.replaceChildren();
    ui('jsonResults').scrollTop=0;
    const empty=!input.value.trim();
    if (!message && !empty) {
      draft=previewPose(input.value,staticProfile(),TWIN_DATA.profile_params.neutral,
        {replace:replace.checked,clamp:clamp.checked});
    }
    const error=message || draft?.error || '';
    apply.disabled=!draft?.canApply;
    save.disabled=!!error || (!empty && !draft?.canApply);
    save.textContent=empty?'暂存当前体态':'暂存方案';
    status.classList.toggle('invalid',!!error);
    summary.classList.toggle('invalid',!!error);
    status.textContent=error?'待修正':empty?'等待输入':draft.canApply?'已解析 · '+draft.changes.length+' 项变化':'仅供预览';
    summary.textContent=error || (empty ?
      '粘贴后会自动列出数值变化。可拖入 .json 文件，也可先暂存当前体态。' :
      draft.name+' · 识别 '+draft.accepted+' 项数值。'+
      (replace.checked?'缺省字段按中立位补齐。':'未指定的体态数值保持不变。'));
    for (const warning of draft?.warnings || []) {
      const p=document.createElement('p');
      p.textContent=warning;
      warnings.append(p);
    }
    if (!draft || error) return;
    if (draft.clips.length) {
      const title=document.createElement('strong');
      title.textContent=(clamp.checked?'已夹紧 ':'超出范围 ')+draft.clips.length+' 项 · 输入 → 安全值';
      limits.append(title,...draft.clips.map(jsonRow));
    }
    if (!draft.changes.length) changes.textContent='与当前体态数值一致';
    else changes.append(...draft.changes.map(jsonRow));
  }
  function open() {
    if (!activeRig || interactive() || ui('btnOpenJSON').disabled || ui('exportFallback').open) return false;
    flushEdit();
    closeTemplateOptions();
    if (!dialog.open) {
      input.value='';
      dialog.querySelector('[value=overlay]').checked=true;
      clamp.checked=true;
      ui('jsonContext').textContent=(appMode==='exercise'?'以最近的静态体态为准，应用时切回静态。':'')+
        '仅在本机解析。应用后可继续调节肌肉和拖动骨骼。';
      showRecent();
      previewInput();
      dialog.showModal();
      input.focus();
    }
    return true;
  }
  function commit(item,rememberNew) {
    if (!item || !dialog.open || interactive() || (rememberNew && !item.canApply)) return;
    flushEdit();
    const before=poseSnapshot();
    const next=newEditor(item.profile,item.name);
    record(before);
    edit=next;
    lastBone=null;
    if (rememberNew) remember(item.profile,item.name);
    else {
      recent.splice(recent.indexOf(item),1);
      recent.unshift(item);
    }
    dialog.close();
    if (appMode==='exercise') {
      staticColorMode='length';
      switchAppMode('static');
    } else {
      if (colorMode!=='length') setColorMode('length');
      refreshAll();
    }
  }
  async function readFile(f) {
    input.value='';
    if (!f || !/\.json$/i.test(f.name)) return previewInput('请选择单个 .json 文件。');
    if (f.size>MAX_POSE_SIZE) return previewInput('文件过大，请选择 1 MiB 以内的 JSON。');
    previewInput('正在读取文件…');
    ui('jsonStatus').textContent='读取中';
    ui('jsonStatus').classList.remove('invalid');
    ui('jsonSummary').classList.remove('invalid');
    const id=readId;
    try {
      const value=await f.text();
      if (!dialog.open || id!==readId) return;
      input.value=value;
      previewInput(value.trim()?'':'文件为空，请选择包含体态数值的档案。');
    } catch {
      if (dialog.open && id===readId) previewInput('文件读取失败，请检查权限或直接粘贴内容。');
    }
  }
  ui('btnOpenJSON').onclick=ui('btnImportPose').onclick=open;
  ui('btnCloseJSON').onclick=()=>dialog.close();
  dialog.onclose=()=>{
    if (dialog.open) return;
    ++readId;
    file.value=input.value='';
    previewInput();
  };
  input.oninput=()=>previewInput();
  for (const field of dialog.querySelectorAll('input[type=radio], input[type=checkbox]'))
    field.onchange=()=>previewInput();
  ui('btnChooseJSON').onclick=()=>file.click();
  file.onchange=()=>{
    const f=file.files[0];
    file.value='';
    if (f) readFile(f);
  };
  function fill(value) {
    input.value=value;
    input.scrollTop=0;
    previewInput();
    input.focus();
  }
  ui('btnClearJSON').onclick=()=>fill('');
  ui('btnFillJSON').onclick=()=>fill(poseJSON());
  apply.onclick=()=>commit(draft,true);
  save.onclick=()=>{
    if (draft?.canApply) remember(draft.profile,draft.name);
    else if (!input.value.trim()) remember(staticProfile(),edit?.name || '当前体态');
    else return;
    ui('jsonStatus').textContent='已暂存 · '+recent[0].name.slice(0,16);
  };
  // 拦截文件的浏览器导航，动作播放时不接受拖入。文本拖放仍归文本框。
  function canDrop() {
    return appMode==='static' && !interactive() && !ui('btnOpenJSON').disabled &&
      !ui('exportFallback').open;
  }
  for (const type of ['dragenter','dragover']) window.addEventListener(type,e=>{
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect=canDrop()?'copy':'none';
    dropHint.classList.toggle('hidden',dialog.open || !canDrop());
  });
  window.addEventListener('dragleave',e=>{if (!e.relatedTarget) dropHint.classList.add('hidden');});
  window.addEventListener('dragend',()=>dropHint.classList.add('hidden'));
  window.addEventListener('drop',e=>{
    dropHint.classList.add('hidden');
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    if (canDrop() && open()) readFile(e.dataTransfer.files.length===1?e.dataTransfer.files[0]:null);
  });
}

function bindSandbox() {
  bindJSONWorkbench();
  ui('btnUndo').onclick=undoEdit;
  ui('btnRestorePose').onclick=()=>restorePose(false);
  ui('btnNeutral').onclick=()=>restorePose(true);
  ui('btnResetMuscle').onclick=()=>resetLocks(false);
  ui('btnClearLocks').onclick=()=>resetLocks(true);
  ui('btnExportPose').onclick=exportPose;
  ui('btnCopyPose').onclick=async()=>{
    ui('exportText').focus();
    ui('exportText').select();
    const copied=await writeClipboard(ui('exportText').value);
    if (ui('exportFallback').open) ui('btnCopyPose').textContent=copied?'已复制':'请按 Ctrl+C 复制';
  };
  ui('btnCloseExport').onclick=()=>ui('exportFallback').close();
  ui('exportFallback').onclose=()=>{ui('exportText').value='';ui('btnCopyPose').textContent='复制全部';};
  window.addEventListener('keydown',e=>{
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase()==='z' &&
        !document.querySelector('dialog[open]') && !e.target.matches('input[type=text],textarea,[contenteditable]') && appMode==='static') {
      e.preventDefault();
      undoEdit();
    }
  });
  const slider=ui('adjustSlider');
  slider.onpointerdown=e=>{if(e.button===0) sliderGesture={id:e.pointerId};};
  slider.oninput=()=>{pendingEdit={id:selectedMuscleId,value:Math.round(Number(slider.value))};};
  slider.onkeydown=e=>{
    if (['ArrowLeft','ArrowDown','ArrowRight','ArrowUp'].includes(e.key)) {
      e.preventDefault();
      queueStep(['ArrowLeft','ArrowDown'].includes(e.key)?-1:1);
    }
  };
  for(const [key,dir] of [['btnShorten',-1],['btnLengthen',1]]) {
    const button=ui(key);
    button.onpointerdown=e=>{
      if(e.button!==0) return;
      repeated={id:e.pointerId,dir,next:performance.now()+380};
      button.setPointerCapture(e.pointerId);
      queueStep(dir);
    };
    button.onclick=e=>{if(!e.detail) queueStep(dir);};
  }
  function finish(e) {
    const drag=sliderGesture || repeated;
    if (!drag || (e.pointerId!=null && drag.id!==e.pointerId)) return;
    flushEdit();
    sliderGesture=repeated=null;
    refreshAll();
  }
  window.addEventListener('pointerup',finish,true);
  window.addEventListener('pointercancel',finish,true);
  window.addEventListener('blur',finish);
  ui('btnBoneDrag').onclick=()=>setBoneMode(!boneMode);
  bindBoneDrag(renderer.domElement);
}

// 骨骼命中走独立的射线，只在命中可拖骨段时截取 OrbitControls 之前的事件。
const boneLabels={skull:'颅骨',mandible:'下颌骨',pelvis:'骨盆',clavicle:'锁骨',scapula:'肩胛骨',
  humerus:'肱骨',forearm:'前臂',femur:'股骨',tibia:'胫骨'};
const spineLabels={C:'颈椎',T:'胸椎',L:'腰椎'};
const spineSection={C:'cervical',T:'thoracic',L:'lumbar'};
function boneLabel(seg) {
  if (!seg) return '';
  if (/^[CTL]\d+$/.test(seg)) return spineLabels[seg[0]]+' '+seg;
  const [part,side]=seg.split('_');
  return boneLabels[part] ? (side ? (side==='right'?'右侧':'左侧') : '')+boneLabels[part] : '';
}
let pointedBone = '';
function pickBone(e) {
  pointedBone = '';
  if (!activeRig?.bonesGroup.visible) return '';
  const rect=renderer.domElement.getBoundingClientRect();
  mouseNDC.set((e.clientX-rect.left)*2/rect.width-1,1-(e.clientY-rect.top)*2/rect.height);
  raycaster.setFromCamera(mouseNDC,camera);
  const hits=raycaster.intersectObjects(activeRig.bonesList,false);
  const hit = hits.find(h => boneLabel(h.object.userData.seg))?.object.userData;
  pointedBone = hit?.nameZh || '';
  return hit?.seg || '';
}
function lightBone(seg,e) {
  if (seg!==hoveredBone && activeRig) {
    for(const obj of activeRig.bonesList) {
      const u=obj.userData;
      if (u.normalMaterial) obj.material=u.normalMaterial;
      if (seg && u.seg===seg) {
        if (!u.litMaterial) {
          u.normalMaterial=obj.material;
          u.litMaterial=obj.material.clone();
          u.litMaterial.color.setHex(0x64baff);
          u.litMaterial.emissive.setHex(0x007aff);
          u.litMaterial.emissiveIntensity=.46;
        }
        obj.material=u.litMaterial;
      }
    }
    hoveredBone=seg;
    if (boneMode && !draggingBone) renderBoneDetail();
  }
  const tip=ui('hover-tooltip');
  renderer.domElement.style.cursor=draggingBone?'grabbing':seg?'move':'grab';
  tip.classList.toggle('hidden',!seg);
  if (!seg) return;
  tip.innerHTML='<strong>'+(draggingBone ? boneLabel(seg) : pointedBone || boneLabel(seg))+'</strong><br/>'+(draggingBone?'拖动中 · 松开记录体态':'按住鼠标直接拉动');
  tip.style.left=Math.min(window.innerWidth-180,e.clientX+16)+'px';
  tip.style.top=Math.min(window.innerHeight-78,e.clientY+18)+'px';
}
function setBoneMode(enabled) {
  if (enabled===boneMode || (enabled && appMode!=='static')) return;
  if (draggingBone) finishBone();
  flushEdit();
  boneMode=enabled;
  boneFade=null;
  const slider=ui('muscleOpacity'), visible=ui('chkBones');
  if (enabled) {
    originalView={opacity:muscleOpacity,bones:visible.checked};
    if (muscleOpacity>.30) {
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches)
        boneFade={from:muscleOpacity,start:performance.now()};
      muscleOpacity=.26;
    }
    visible.checked=true;
    hoveredMuscleId=null;
    if (colorMode!=='length') document.querySelector('[data-mode=length]').click();
  } else {
    visible.checked=originalView.bones;
    muscleOpacity=originalView.opacity;
    lastBone=null;
  }
  lightBone('');
  slider.value=String(Math.round(muscleOpacity*100));
  ui('muscleOpacityVal').textContent=slider.value+'%';
  visible.disabled=enabled;
  ui('btnBoneDrag').setAttribute('aria-pressed',String(enabled));
  ui('navHintPill').innerHTML=enabled?'按住骨骼拖动　·　空白处旋转　·　侧面视角调节前后':
    '左键旋转　·　滚轮缩放　·　<strong>Ctrl + 左键</strong> 或右键平移';
  refreshAll();
}

// 相机右轴和上轴在解剖坐标系中的投影。旋转镜头后保持屏幕方向，
// 关节值均从 pointerdown 时刻重算，不累加各次 pointermove 的舍入误差。
function dragAxes(seg,x,y,z) {
  const [part,side]=seg.split('_'), sign=side==='left'?1:-1;
  const axis=(field,label,delta)=>({name:side?side+'.'+field:field,label,delta});
  if (/^[CTL]\d+$/.test(seg)) {
    const section=spineSection[seg[0]];
    return [axis(section+'.lateral_bend_deg','侧弯',-x*.105),axis(section+'.flexion_deg','屈伸',z*.125-y*.045)];
  }
  switch(part) {
    case 'skull': return [axis('cranial_roll_deg','侧倾',-x*.09),axis('cranial_yaw_deg','旋转',x*.11),
      axis('cranial_pitch_deg','俯仰',-y*.085),axis('head_forward_shift_mm','前引',z*.25-y*.06)];
    case 'mandible':return [axis('mandible_shift_x_mm','横移',x*.055),axis('jaw_open_deg','张口',-y*.11)];
    case 'pelvis':return [axis('lateral_tilt_deg','侧倾',-x*.09),axis('anterior_tilt_deg','前倾',z*.12-y*.10)];
    case 'clavicle': case 'scapula':
      return [axis('elevation_mm','上提',y*.36),axis('protraction_mm','前伸',z*.32-sign*x*.12),axis('abduction_deg','外展',sign*x*.20)];
    case 'humerus':return [axis('abduction_deg','外展',sign*x*.28+y*.14),
      axis('protraction_mm','前伸 / 屈肩',z*.30+y*.12),axis('internal_rot_deg','内旋',-sign*x*.08)];
    case 'forearm':return [axis('elbow_flex_deg','屈肘',z*.4+y*.42),axis('abduction_deg','外展',sign*x*.24)];
    case 'femur':return [axis('hip_flex_deg','屈髋',z*.25+y*.18),axis('hip_add_deg','内收',-sign*x*.18)];
    case 'tibia':return [axis('knee_flex_deg','屈膝',-z*.34+y*.22),axis('knee_varus_deg','内翻',-sign*x*.11)];
    default:return [];
  }
}
function renderBoneDetail() {
  const seg=draggingBone?.seg || hoveredBone || lastBone?.seg;
  ui('boneName').textContent=boneLabel(seg) || '骨骼拖拽';
  ui('dragStatus').textContent=draggingBone?'拖动中':lastBone && seg===lastBone.seg?'当前体态':'已开启';
  ui('boneHint').textContent=lastBone?.seg===seg && lastBone?.limit ? lastBone.limit :
    '按住骨骼直接拉动，侧面视角可调前后。数值为模拟关节参数。';
  const html=seg===lastBone?.seg && lastBone ? lastBone.axes.map(a=>{
    const value=edit.q[edit.engine.index[a.name]];
    return '<div>'+a.label+'<strong>'+value.toFixed(2)+(a.name.endsWith('_mm')?' mm':'°')+'</strong></div>';
  }).join(''):'';
  ui('boneNumbers').innerHTML=html;
}
function dragTo(op) {
  const d=draggingBone;
  if (!d) return;
  if(d.appliedX===op.x && d.appliedY===op.y) return;
  d.appliedX=op.x; d.appliedY=op.y;
  const dx=op.x-d.x, dy=d.y-op.y;
  if (!d.moved && Math.hypot(dx,dy)<1) return;
  const state=startEdit();
  if (!d.moved) {
    d.start=state.q.slice();
    d.moved=true;
  }
  const v=d.right.clone().multiplyScalar(dx).addScaledVector(d.up,dy);
  const axes=dragAxes(d.seg,v.x,v.y,v.z), goal=d.start.slice(), driven=[];
  let limit='';
  for(const a of axes) {
    const i=state.engine.index[a.name], j=state.engine.joints[i], target=d.start[i]+a.delta;
    goal[i]=THREE.MathUtils.clamp(target,j.lo,j.hi);
    driven.push(i);
    if (target!==goal[i]) limit='已达关节生理极限（ROM）';
  }
  // 直接拖动更改基准，保留其他肌群的目标。约束冲突时优先保证整体几何可行。
  const result=state.engine.solve(goal,state.locks,d.start,driven);
  state.q=result.q;
  // 有锁定时只把手动驱动的增量并入基准，清锁后仍可撤去肌肉自身造成的位移。
  if (!state.locks.size) state.base=result.q.slice();
  else {
    state.base=d.before.edit.base.slice();
    for (const i of driven) {
      const j=state.engine.joints[i];
      state.base[i]=THREE.MathUtils.clamp(state.base[i]+result.q[i]-d.start[i],j.lo,j.hi);
    }
  }
  state.blocked=null;
  state.anchor=null;
  if (result.bound) limit=result.bound.meta.name_zh+'达到模拟限位。';
  lastBone={seg:d.seg,axes,limit};
  refreshAll();
}
function finishBone(e) {
  const d=draggingBone;
  if (!d || (e?.pointerId!==undefined && e.pointerId!==d.id)) return;
  if (e?.type==='pointerup' && (e.clientX!==d.x || e.clientY!==d.y || pendingEdit))
    pendingEdit={bone:true,x:e.clientX,y:e.clientY};
  flushEdit();
  draggingBone=null;
  controls.enabled=true;
  if (renderer.domElement.hasPointerCapture(d.id)) renderer.domElement.releasePointerCapture(d.id);
  if (d.moved) {
    if (e?.type==='pointercancel') setPose(d.before);
    else record(d.before);
  }
  lightBone(e?.type==='pointerup'?pickBone(e):'',e);
  refreshAll();
}
function bindBoneDrag(canvas) {
  canvas.addEventListener('pointerdown',e=>{
    if (!boneMode || e.button!==0 || e.ctrlKey || !e.isPrimary || draggingBone) return;
    const seg=pickBone(e);
    if (!seg) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    camLerpTarget=null;
    controls.enabled=false;
    const right=new THREE.Vector3(1,0,0).applyQuaternion(camera.quaternion);
    const up=new THREE.Vector3(0,1,0).applyQuaternion(camera.quaternion);
    draggingBone={seg,id:e.pointerId,x:e.clientX,y:e.clientY,before:poseSnapshot(),right,up};
    canvas.setPointerCapture(e.pointerId);
    lightBone(seg,e);
    renderBoneDetail();
  },true);
  canvas.addEventListener('pointermove',e=>{
    if (!draggingBone || draggingBone.id!==e.pointerId) return;
    e.stopImmediatePropagation();
    pendingEdit={bone:true,x:e.clientX,y:e.clientY};
    lightBone(draggingBone.seg,e);
  },true);
  for (const type of ['pointerup','pointercancel','lostpointercapture']) canvas.addEventListener(type,e=>{
    if (draggingBone?.id===e.pointerId) {
      e.stopImmediatePropagation();
      finishBone(e);
    }
  },true);
  canvas.addEventListener('pointerleave',()=>{
    if (boneMode && !draggingBone) lightBone('');
    ui('hover-tooltip').classList.add('hidden');
  });
  window.addEventListener('blur',()=>finishBone());
}

function setColorMode(mode) {
  document.querySelectorAll('.seg-btn').forEach(b=>b.classList.toggle('active',b.dataset.mode===mode));
  colorMode = mode;
  const bar = document.getElementById('legendBar');
  const title = document.getElementById('legendTitle');
  const labels = document.getElementById('legendLabels');
  bar.style.background='';
  labels.style.position='';
  labels.style.gap='';
  if (colorMode==='active') {
    bar.classList.remove('tension');
    bar.style.background = `linear-gradient(90deg, ${cssHex(NEUTRAL_MUSCLE)} 0%, ${cssHex(ACTIVE_ORANGE)} ${ORANGE_AT}%, ${cssHex(ACTIVE_RED)} 100%)`;
    title.textContent = 'OpenSim 准静态激活估算（淡灰未估算）';
    labels.style.position = 'relative';
    labels.innerHTML = `<span>浅肉色 0%</span><span style="position:absolute;left:${ORANGE_AT}%;transform:translateX(-50%)">橙 ${ORANGE_AT}%</span><span>红 100%</span>`;
  } else if (colorMode === 'length') {
    bar.classList.remove('tension');
    bar.style.background = `linear-gradient(90deg,var(--red),${cssHex(NEUTRAL_MUSCLE)} 50%,var(--blue))`;
    title.textContent = '肌肉长度变化（相对标准中立位 ΔL%）';
    labels.innerHTML = '<span>-10% 显著缩短（紧）</span><span>0% 中立</span><span>+10% 显著拉长（弱）</span>';
  } else {
    bar.classList.add('tension');
    title.textContent = '静力代偿紧张度（识别“短而紧”与“长而紧”加班肌）';
    labels.innerHTML = '<span>低负荷放松</span><span>50 平衡</span><span>80+ 高紧张警报</span>';
  }
}

function bindUI() {
  bindSandbox();
  document.getElementById('muscleDetailEmpty').textContent =
    '点选模型或从左侧检索 462 件骨骼肌与 207 件附属结构。激活度只对已匹配的肌肉估算，几何长度变化不能直接推断肌力。';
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

  // 一键「脊柱透视」模式：肌肉半透明虚化 + 显示脊柱中轴线 + 飞向脊柱特写
  const btnSpineXray = document.getElementById('btnSpineXrayMode');
  if (btnSpineXray) {
    btnSpineXray.addEventListener('click', () => {
      if (boneMode) setBoneMode(false);
      spineXrayMode = !spineXrayMode;
      if (spineXrayMode) {
        btnSpineXray.classList.add('active');
        btnSpineXray.textContent = '退出透视';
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
        btnSpineXray.textContent = '脊柱透视';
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
      setColorMode(btn.dataset.mode);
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
    .filter((s) => s.id !== 'example')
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
    leaveCustomPose();
    targetStateKey = sel.value;
    document.getElementById('morphToLabel').textContent = states[targetStateKey].name.split('：')[0];
    document.getElementById('poseNoteText').textContent = states[targetStateKey].description;
    refreshAll();
  });

  const morphSlider = document.getElementById('morphSlider');
  morphSlider.addEventListener('input', () => {
    leaveCustomPose();
    morphAlpha = Number(morphSlider.value) / 100;
    document.getElementById('morphPctVal').textContent = `${morphSlider.value}%`;
    refreshAll();
  });


  // 绑定「静态体态 ↔ 健身动作仿真」模式切换与运动播放控制器
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchAppMode(btn.dataset.appmode));
  });
  const btnPlay = document.getElementById('btnExPlayPause');
  if (btnPlay) {
    btnPlay.addEventListener('click', () => {
      exPlaying = !exPlaying;
      setPlaybackLabel(btnPlay, exPlaying ? '暂停动作' : '播放动作');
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
      if (btnPlay) setPlaybackLabel(btnPlay, '播放动作');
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

// Keep directional labels clear of the moving hands, head and feet.
function positionMarkers() {
  const group=window.__lrMarkersGroup;
  if (!group?.visible) return;
  const markers=group.children;
  if (appMode!=='exercise' || !latestBlended?.diag?.equipment) {
    if (group.userData.ex) {
      markers.forEach(m=>{ m.position.copy(m.userData.home); m.visible=true; });
      group.userData.ex=false;
    }
    return;
  }
  if (!group.userData.ex) {
    markers.forEach(m=>{m.userData.home=m.position.clone();});
    group.userData.ex=true;
  }
  const line=camera.position.clone().sub(controls.target).normalize();
  const sideView=Math.abs(line.x)>.84;
  const p=latestBlended.bone_deltas.humerus_left.p1;
  const height=latestBlended.diag.equipment.type==='bench' ? .80:p[1]-.14;
  for (let i=0;i<2;i++) {
    const s=i===0?1:-1;
    markers[i].visible=!sideView;
    markers[i].position.set(.67*s,height,p[2]);
    markers[i+2].visible=false;
    markers[i+4].visible=sideView;
    markers[i+4].position.set(0,Math.max(.18,height-.46),.73*s);
  }
}

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now();
  const dt = Math.min(0.05, (now - lastFrameTimeMs) / 1000);
  lastFrameTimeMs = now;
  if (repeated && now>=repeated.next) {
    queueStep(repeated.dir);
    repeated.next=now+85;
  }
  flushEdit();

  if (appMode === 'exercise' && EX_DATA && exPlaying && activeRig) {
    // 按当前动作文件时长与播放倍速循环。
    exPhaseU = (exPhaseU + (dt * exSpeed) / EX_DATA.exercises[currentExerciseId].duration_s) % 1.0;
    const pct = Math.round(exPhaseU * 100);
    const sl = document.getElementById('exPhaseSlider');
    const lbl = document.getElementById('exPhasePctVal');
    if (sl) sl.value = String(pct);
    if (lbl) lbl.textContent = `${pct}%`;
    refreshAll();
  }

  if (camLerpTarget && controls.enabled) {
    camera.position.lerp(camLerpTarget.pos, 0.10);
    controls.target.lerp(camLerpTarget.target, 0.10);
    if (camera.position.distanceTo(camLerpTarget.pos) < 0.008) camLerpTarget = null;
  }
  if (controls.enabled) controls.update();
  if (!isDraggingScrollbar && !interactive()) syncViewportScrollbars();
  positionMarkers();
  if (equipGroup?.visible) updatePlateOpacity();
  if (boneFade) {
    const t=(draggingBone || muscleOpacity!==.26) ? 1 : Math.min(1,(now-boneFade.start)/180);
    const opacity=lerp(muscleOpacity,boneFade.from,(1-t)**3);
    for (const m of Object.values(activeRig.muscleMap)) {
      if (m.visible) m.material.opacity=m.userData.meta.layer==='fascia'?Math.min(.32,opacity):opacity;
    }
    if (t>=1) boneFade=null;
  }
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
        const shortName = ex.name;
        return `<button class="ex-btn" data-exid="${eid}"><span>${shortName}</span><small>${ex.biomech_desc.split(" · ")[0]}</small></button>`;
      }).join('');
      grid.querySelectorAll('.ex-btn').forEach((b) => b.addEventListener('click', () => selectExercise(b.dataset.exid)));
    }
  }

  document.getElementById('profileMetaText').textContent = '317 骨骼 · 462 骨骼肌 · 207 附属';

  bindUI();
  document.querySelector('.seg-btn[data-mode="length"]').click();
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
    const reqEx = urlParams.get('ex') || EX_DATA.exercise_order[0] || 'fitness_squat';
    const reqU = urlParams.has('u') ? Number(urlParams.get('u')) / 100 : 0.5;
    exPlaying = false;
    exPhaseU = Number.isFinite(reqU) ? Math.max(0, Math.min(1, reqU)) : .5;
    currentExerciseId = Object.hasOwn(EX_DATA.exercises,reqEx) ? reqEx : EX_DATA.exercise_order[0];
    switchAppMode('exercise');
    const sl = document.getElementById('exPhaseSlider');
    const lbl = document.getElementById('exPhasePctVal');
    if (sl) sl.value = String(Math.round(exPhaseU * 100));
    if (lbl) lbl.textContent = `${Math.round(exPhaseU * 100)}%`;
    const btnPlay = document.getElementById('btnExPlayPause');
    if (btnPlay) setPlaybackLabel(btnPlay, '播放动作');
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
    const azimuth=THREE.MathUtils.degToRad(
      ({front:0,side:90,back:180,oblique:45})[urlParams.get('view')]??0);
    const y=Number(urlParams.get('y')||.9), z=Number(urlParams.get('z')||0);
    const dist=Number(urlParams.get('dist')||3.2);
    camLerpTarget=null;
    controls.target.set(0,y,z);
    camera.position.set(dist*Math.sin(azimuth),y+Number(urlParams.get('rise')||0),z+dist*Math.cos(azimuth));
    controls.update();
  }
  const defM = TWIN_DATA.muscle_catalog.find((m) => m.name_en.toLowerCase().includes(
    colorMode==='active' ? 'vastus lateralis' : 'masseter')) || TWIN_DATA.muscle_catalog[0];
  if (defM && appMode!=='exercise') selectMuscle(defM.id, false, false);
  animate();
}

boot().catch((err) => {
  console.error(err);
  document.getElementById('loadingText').textContent = '加载出错：' + err.message;
});

function setPlaybackLabel(button, label) {
  button.textContent = label;
  button.classList.toggle('paused', label === '播放动作');
}
