// V16 constrained solver and input axes, with strictly neutral mobile sessions.
import {KinematicSandbox} from './kinematics_sandbox.js'
import * as THREE from 'three'
const boneLabels={skull:'颅骨',mandible:'下颌骨',pelvis:'骨盆',clavicle:'锁骨',scapula:'肩胛骨',
  humerus:'肱骨',forearm:'前臂',femur:'股骨',tibia:'胫骨'};
const spineLabels={C:'颈椎',T:'胸椎',L:'腰椎'};
const spineSection={C:'cervical',T:'thoracic',L:'lumbar'};
export function boneLabel(seg) {
  if (!seg) return '';
  if (/^[CTL]\d+$/.test(seg)) return spineLabels[seg[0]]+' '+seg;
  const [part,side]=seg.split('_');
  return boneLabels[part] ? (side ? (side==='right'?'右侧':'左侧') : '')+boneLabels[part] : '';
}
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

export function editor(TWIN_DATA,currentGender,initial){
  const neutral=TWIN_DATA.profile_params.neutral
  let edit=newEditor(initial||neutral),draggingBone=null,sliderGesture=null,lastBone=null
  const undoStack=[]
function newEditor(profile=neutral,name='') {
  const engine = new KinematicSandbox(TWIN_DATA,currentGender,profile);
  return {engine,name,imported:!!name,q:engine.base.slice(),base:engine.base.slice(),locks:new Map(),blocked:null,anchor:null};
}

  function poseSnapshot(){return {edit:{...edit,locks:new Map(edit.locks)}}}
  function undo(){
    if(!undoStack.length)return
    edit=undoStack.pop().edit
    edit.engine.set(edit.q)
    lastBone=null
  }
function record(snapshot) {
  undoStack.push(snapshot);
  if (undoStack.length>100) undoStack.shift();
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
function adjustTarget(id,goal) {
  const before=poseSnapshot(), state=edit;
  const {engine,q,base,locks}=state, ref=engine.byId.get(id);
  if (!ref?.active) return;
  const old=engine.at(id), target=THREE.MathUtils.clamp(goal,Math.min(old,ref.min),Math.max(old,ref.max));
  const dir=Math.sign(target-old);
  if (!dir || (state.blocked?.id===id && state.blocked.dir===dir)) {


    return;
  }
  const gesture=sliderGesture;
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

}
function dragTo(op) {
  const d=draggingBone;
  if (!d) return;
  if(d.appliedX===op.x && d.appliedY===op.y) return;
  d.appliedX=op.x; d.appliedY=op.y;
  const dx=op.x-d.x, dy=d.y-op.y;
  if (!d.moved && Math.hypot(dx,dy)<1) return;
  const state=edit;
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

}

  function finish(){
    if(draggingBone?.moved)record(draggingBone.before)
    draggingBone=null
    sliderGesture=null
  }
  function reset(id){
    if(!edit.locks.has(id))return
    record(poseSnapshot())
    edit.locks.delete(id)
    edit.anchor=edit.blocked=null
    edit.q=edit.locks.size?edit.engine.solve(edit.base,edit.locks,edit.q).q:edit.base.slice()
    edit.engine.set(edit.q)
  }
  function begin(seg,x,y,rotation){
    const right=new THREE.Vector3(1,0,0).applyQuaternion(rotation)
    const up=new THREE.Vector3(0,1,0).applyQuaternion(rotation)
    draggingBone={seg,x,y,before:poseSnapshot(),right,up}
    lastBone={seg}
  }
  return {begin,finish,dragTo,adjustTarget,reset,undo,customState,
    startSlider(){sliderGesture={}},
    apply(p=neutral){record(poseSnapshot());edit=newEditor(p);lastBone=null},
    get current(){return edit},get canUndo(){return undoStack.length>0},
    get bone(){return lastBone},get dragging(){return !!draggingBone}
  }
}
