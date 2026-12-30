// Mobile port of V16 mesh binding, FK interpolation and incremental dual quaternion skinning.
import * as THREE from 'three'
import {smoothNormals} from './normals.js'
import {batchBones,moveBones} from './batch.js'
// The renderer and the read-only staleness probe must resolve the same
// virtual ulna, attachment and fallback segments. Only the renderer commits.
export function skinChanged(u,deltas,mode,commit=false){
  const meta=u.meta
  const dS=deltas[meta.seg_start]||deltas.pelvis
  const ulna=deltas['ulna_'+meta.side]
  const ulnarInsertion=meta.seg_end.startsWith('forearm_')&&
    /triceps brachii|anconeus|brachialis/i.test(meta.name_en)
  const dE=(ulnarInsertion&&ulna)||deltas[meta.seg_end]||deltas.pelvis
  const dM=(meta.seg_mid.startsWith('forearm_')&&ulna)||deltas[meta.seg_mid]||dS
  const changed=u.dS!==dS||u.dM!==dM||u.dE!==dE||u.mode!==mode
  if(commit){u.dS=dS;u.dM=dM;u.dE=dE;u.mode=mode}
  return changed
}

// Short geometric samples and extended OpenSim samples share only the first three values.
export function isMuscleSample(v){
  if(!Array.isArray(v))return false
  if(v[3]===0){
    if(v.length!==4)return false
  }else if(v[3]!==1||v.length!==11||typeof v[8]!=='string'||!v[8])return false
  for(let i=0;i<v.length;i++)if(i!==8&&!Number.isFinite(v[i]))return false
  return true
}

const neutralSample=[0,50,0,0]
function sampleLerp(a,b,t){
  const n=a+(b-a)*t
  return Number.isFinite(n)?n:a*(1-t)+b*t
}

export function createRigTools(TWIN_DATA,camera){
const _v0=new THREE.Vector3(), _qA=new THREE.Quaternion(), _qB=_qA.clone(), _qOut=_qA.clone()
function lerp(a, b, t) { return a + (b - a) * t; }

const NEUTRAL_MUSCLE = 0xd89380;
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

function getMuscleColorHex(deltaPct, tensionIdx,colorMode) {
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
  smoothNormals(geo);
};

function bindBones(gender,bonesGltf){
  const root = new THREE.Group();
  root.name = `Rig_${gender}`;

  const bonesGroup = new THREE.Group();
  const musclesGroup = new THREE.Group();
  root.add(bonesGroup, musclesGroup);

  // 1. 解析全部真实骨骼网格，修复镜像法线并记录初始质心与归属节段
  const bonesList = [];
  bonesGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    fixInvertedMeshWinding(obj.geometry);
    const bid = obj.name.split('.')[0]; // 兼容 Blender/glTF 导出命名
    const meta = TWIN_DATA.bones_catalog[bid] || TWIN_DATA.bones_catalog[obj.name];
    obj.userData.cart=!!meta.cart
    obj.userData.boneId = bid;
    obj.userData.ulna = /^Ulna[.]/i.test(meta?.raw || '');
    obj.userData.seg = meta ? meta.seg : 'pelvis';
    obj.userData.restPos = obj.position.clone();
    obj.userData.restQuat = obj.quaternion.clone();
    obj.userData.curled=curledFinger(meta?.raw || "",gender,obj.position,obj.quaternion);
    bonesList.push(obj);
  });
  const stats=batchBones(bonesList,bonesGroup)
  const spineNames = [
    ...Array.from({ length: 5 }, (_, i) => `L${5 - i}`),
    ...Array.from({ length: 12 }, (_, i) => `T${12 - i}`),
    ...Array.from({ length: 7 }, (_, i) => `C${7 - i}`),
  ];
  const axGeo = new THREE.BufferGeometry().setFromPoints(spineNames.map(() => new THREE.Vector3()));
  const spineLine = new THREE.Line(axGeo, new THREE.LineBasicMaterial({ color: 0x22d3ee }));
  spineLine.visible = false;
  root.add(spineLine);

  const muscleMap={}
  stats.muscles=stats.muscleVertices=stats.muscleTriangles=0
  stats.batches=bonesGroup.children.length
  spineLine.frustumCulled=false
  return {gender,root,bonesGroup,musclesGroup,muscleMap,spineLine,spineNames,stats}
}

function attachMuscles({gender,musclesGroup,muscleMap,stats},musclesGltf){
  // 2. 解析 100% 全部 669 块独立肌肉网格，修复全部左侧 331 块镜像翻转法线，确保左右 100% 实体对称且可被鼠标点中！
  const catalogById = {};
  for (const m of TWIN_DATA.muscle_catalog) catalogById[m.id] = m;

  musclesGltf.scene.traverse((obj) => {
    if (!obj.isMesh) return;
    fixInvertedMeshWinding(obj.geometry);
    const mid = obj.name.split('.')[0];
    const meta = catalogById[mid] || catalogById[obj.name];
    if (!meta || muscleMap[mid]) throw new Error('肌肉映射异常');
    obj.material.dispose()
    obj.material = new THREE.MeshPhongMaterial({
      color: 0xc24c48,
      shininess: 17,
      specular: 0x171412,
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
      // All glTF scales are baked into local float triples by decodeModel.
      const positions=posAttr.array,weight=sectionWeight(meta,gender==='female')
      for (let i = 0; i < cnt; i++) {
        tmpV.fromArray(positions,3*i).add(rp);
        restW[i * 3] = tmpV.x;
        restW[i * 3 + 1] = tmpV.y;
        restW[i * 3 + 2] = tmpV.z;
        const proj = ((tmpV.x - sx) * dx + (tmpV.y - sy) * dy + (tmpV.z - sz) * dz) / lenSq;
        const tc = Math.max(0.0, Math.min(1.0, proj));
        sectionWeights[i] = weight(tmpV,tc);
      }
      obj.userData.useDqs = true;
      obj.userData.restWorldArr = restW;
      obj.updateMatrix();
      const normalTransform=new THREE.Matrix3().getNormalMatrix(obj.matrix);
      obj.userData.restNormals=obj.geometry.attributes.normal.clone().applyNormalMatrix(normalTransform).array;
      if (meta.seg_end.startsWith('hand_')) obj.userData.gripWorldArr=curlHandTissue(restW,gender);
      obj.userData.sectionWeights = sectionWeights;
      // The shoulder constraints are only consumed during exercise playback.
      obj.userData.surface=undefined;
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

  stats.muscles=Object.keys(muscleMap).length
  stats.muscleVertices=stats.muscleTriangles=0
  for(const o of Object.values(muscleMap)){
    stats.muscleVertices+=o.geometry.attributes.position.count
    stats.muscleTriangles+=o.geometry.index.count/3
  }
}
const equipGroup=createExerciseEquipmentGroup()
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

function updateExerciseEquipment(latestBlended,appMode) {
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
function updateAnchorLengths(deltas,muscles,currentGender) {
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

function interpolate(ex,currentGender,exPhaseU){
  const modeObj=ex.modes.ideal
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
    const left = f0.muscles?.[meta.id], right = f1.muscles?.[meta.id];
    const a = isMuscleSample(left) ? left : neutralSample;
    const b = isMuscleSample(right) ? right : neutralSample;
    // If either endpoint lost its extended fields, use geometric anchors below.
    const openSim = a[3] === 1 && b[3] === 1 && a[8] === b[8];
    const dl = sampleLerp(a[0], b[0], frac);
    const tens = sampleLerp(a[1], b[1], frac);
    const lt = sampleLerp(a[2], b[2], frac);
    muscles[meta.id] = {
      delta_pct: dl,
      tension_index: tens,
      length_mm: openSim ? sampleLerp(a[9],b[9],frac) : 0,
      neutral_mm: openSim ? a[10] : 0,
      l_tilde: lt,
      is_opensim: openSim,
      ...(openSim ? {
        activation: sampleLerp(a[4],b[4],frac), force: sampleLerp(a[5],b[5],frac),
        passive: sampleLerp(a[6],b[6],frac), residual: sampleLerp(a[7],b[7],frac), key:a[8],
      } : {}),
      status_code: dl <= -2.5 ? 'short_tight' : (dl >= 2.5 ? 'long_weak' : 'balanced'),
      status_zh: openSim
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
  updateAnchorLengths(bone_deltas,muscles,currentGender)
  return {bone_deltas,muscles,diag}
}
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
// Rigid transform q + ε (translation * q)/2. The parallel component
// of the dual part cancels in the vector part of dual * conjugate(q).
function dualPart(d) {
  const t = new THREE.Vector3().fromArray(d.p0).applyQuaternion(d.dq).negate()
    .add(new THREE.Vector3().fromArray(d.p1)).multiplyScalar(.5);
  return new THREE.Quaternion(t.x,t.y,t.z,0).multiply(d.dq);
}

function sectionWeight(meta,female) {
  const S=meta.seg_start, M=meta.seg_mid, E=meta.seg_end;
  const smooth=THREE.MathUtils.smoothstep;
  const name=meta.name_en;
  const rest=TWIN_DATA.rest_joints[female?'female':'male'];
  const side=meta.side==='left'?1:-1;
  const [sx,sy,sz]=rest.shoulder;
  const level=female ? .936 : 1;
  const toTibia=E.startsWith('tibia_')
  const toFemur=E.startsWith('femur_')
  const adductor=/adductor|pectineus/i.test(meta.name_en)
  const viaForearm=M.startsWith('forearm_')
  const toHand=E.startsWith('hand_')
  const fromArm=S.startsWith('humerus_')
  const sheet=/latissimus dorsi|pectoralis major/i.test(name)
  const clavicular=/clavicular/i.test(name)
  const toArm=E.startsWith('humerus_')
  const deltoid=/deltoid/i.test(name)
  const rotator=/teres major|teres minor|spinatus|subscapularis/i.test(name)
  const coracobrachialis=/coracobrachialis/i.test(name)
  const fromFemur=S.startsWith('femur_')
  const toFoot=E.startsWith('foot_')
  const fromTibia=S.startsWith('tibia_')
  const toForearm=E.startsWith('forearm_')
  const viaArm=M.startsWith('humerus_')
  return (p,t)=>{
    const joint=(y,r)=>1-smooth(p.y,y-r,y+r);
    const knee=joint(female ? 0.416:.445,.078);
    const ankle=joint(female ? 0.064:.068,.065);
    const elbow=joint(female ? 1.055 : 1.128,.066);
    // [0,1] blends origin to belly, [1,2] belly to insertion.
    if (toTibia && S==='pelvis') return smooth(t,0,.18)+knee;
    if (S==='pelvis' && toFemur && adductor)
      return 1+smooth(t,0,.24);
    // Proximal fibers follow elbow flexion. Rotation accumulates down
    // the forearm, reaching the hand before the wrist.
    if (viaForearm && toHand) {
      const twist=1-smooth(p.y,female ? .845 : .9,female ? 1.01 : 1.08);
      return (fromArm ? elbow : 1)+twist;
    }
    // The attachment is just inferior and anterior to the glenohumeral centre.
    // At 110 mm and beyond, humeral influence is identically zero.
    if (sheet) {
      const dHum=Math.hypot(p.x-side*(sx+.005*level),p.y-(sy-.03*level),p.z-(sz+.018*level));
      const tendon=1-smooth(dHum,.018,.110);
      if (fromArm) {
        return tendon>0 ? 1-tendon : 2-smooth(p.y,1.005*level,1.236*level);
      }
      // Both the sternal and clavicular origins stay on the thorax.
      const chest=clavicular?1-smooth(p.y,sy-.078,sy+.012):
        smooth(p.y,sy-.215,sy-.085);
      return chest+(1-chest)*smooth(.149-dHum,0,.039)+tendon;
    }
    if (toArm && deltoid) {
      const toArm=1-smooth(p.y,sy-.115*level,sy+.02*level);
      return S===M?1+toArm:smooth(t,0,.28)+smooth(t,.28,.90);
    }
    if (toArm && rotator)
      return 2-smooth(Math.hypot(p.x-side*sx,p.y-sy,p.z-sz),.024,.100);
    if (coracobrachialis && toArm)
      return 1+smooth(t,.025,.52);
    if (fromFemur && toFoot) return knee+ankle;
    if (fromFemur && toTibia) return M===S?1+knee:knee;
    if (fromTibia && toFoot) return 1+ankle;
    if (toForearm && viaArm)
      return (S===M?1:smooth(t,0,.30))+elbow;
    if (fromArm && toForearm) return 1+elbow;
    if (M===S) return 1+smooth(t,0,1);
    if (M===E) return smooth(t,0,1);
    return smooth(t,0,.5)+smooth(t,.5,1);
  }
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

function keepUnchangedSegments(deltas,activeRig) {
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

function apply(activeRig,latestBlended,settings,moving){
  const {layerVisibility,activeRegion,hiddenMuscles,isolatedMuscleId,muscleOpacity,colorMode,boneMode,selectedMuscleId,appMode}=settings
  const {bone_deltas,muscles}=latestBlended
  keepUnchangedSegments(bone_deltas,activeRig)
  moveBones(activeRig.bonesGroup,bone_deltas,appMode==='exercise')
  activeRig.bonesGroup.visible=settings.bones
  activeRig.spineLine.visible=settings.spine
  let skinned=0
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
    vis = vis && muscleOpacity>0.01;
    mesh.visible = vis;
    if (!vis) continue;
    visibleCount++;

    // 分段双四元数蒙皮
    const u=mesh.userData;
    const changed=skinChanged(u,bone_deltas,appMode,true);
    const {dS,dM,dE}=u;
    if (u.useDqs && changed) {
      skinned++;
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
      if(appMode==='exercise'&&u.surface===undefined){
        u.surface=shoulderSurface(mesh.geometry,meta,u.restWorldArr,sectionWeights)
      }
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
      else smoothNormals(mesh.geometry);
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
      smoothNormals(mesh.geometry);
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
      : getMuscleColorHex(mt.delta_pct, mt.tension_index,colorMode);
    mesh.material.color.setHex(hex);
    const isSel = !boneMode && selectedMuscleId === meta.id;
    const isHov = false;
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
    mesh.material.emissiveIntensity = isSel ? (appMode==='static' ? .17 : .48) : (isHov ? 0.35 : 0.0);
  }

  updateExerciseEquipment(latestBlended,appMode)
  return {visibleCount,skinned}
}
function getCamPreset(camKey,currentGender,appMode,latestBlended) {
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

return {bindBones,attachMuscles,apply,interpolate,equipGroup,getCamPreset,updatePlateOpacity}
}
