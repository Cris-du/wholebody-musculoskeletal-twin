// V15 静态沙盒。长度以 m 存储，档案沿用 mm 和 deg。+X 左，+Y 上，+Z 前。
// X · Z · Y，四元数 xyzw。相对变换不做 6 位序列化取整，以免差分求导受量化噪声干扰。
const RAD = Math.PI / 180
const sides = ['left', 'right']
const spine = [['lumbar','L',5], ['thoracic','T',12], ['cervical','C',7]]
const clamp = (x, min, max) => Math.min(max, Math.max(min, x))

function multiply(out, a, b, inv = 1) {
  const [x,y,z,w] = a, u = b[0]*inv, v = b[1]*inv, s = b[2]*inv, t = b[3]
  out[0] = w*u + x*t + y*s - z*v
  out[1] = w*v + y*t + z*u - x*s
  out[2] = w*s + z*t + x*v - y*u
  out[3] = w*t - x*u - y*v - z*s
  return out
}
function rotate(out, parent, flex, lat, ax) {
  const x = flex*RAD/2, z = lat*RAD/2, y = ax*RAD/2
  const cx = Math.cos(x), sx = Math.sin(x), cz = Math.cos(z), sz = Math.sin(z)
  const cy = Math.cos(y), sy = Math.sin(y)
  out[0] = sx*cz*cy - cx*sz*sy
  out[1] = cx*cz*sy - sx*sz*cy
  out[2] = cx*sz*cy + sx*cz*sy
  out[3] = cx*cz*cy + sx*sz*sy
  if (parent) multiply(out, parent, out)
}
function apply(out, q, p, x, y, z) {
  const i=q[0], j=q[1], k=q[2], w=q[3]
  const a=2*(j*z-k*y), b=2*(k*x-i*z), c=2*(i*y-j*x)
  out[0]=p[0]+x+w*a+j*c-k*b
  out[1]=p[1]+y+w*b+k*a-i*c
  out[2]=p[2]+z+w*c+i*b-j*a
  return out
}
const move = (q, p, x,y,z) => apply([],q,p,x,y,z)
const middle = (a,b) => a.map((v,i)=>(v+b[i])/2)

// 相同的角度链同时服务档案空间与 GLB 空间。中立 GLB 的 p0 已包含关节盘中心、
// C1/T5、男女两套四肢关节等 retarget_static 的精确装配点。
export class Skeleton {
  constructor(data, gender) {
    this.female = gender === 'female'
    const rest = data.genders[gender].states.neutral.bone_deltas
    this.d = {}
    this.keys = Object.keys(rest)
    this.levels = []
    for (const [section,prefix,n] of spine) {
      for (let i=n; i>0; --i) this.levels.push({
        section, key:prefix+i, h:prefix==='C' ? .019 : prefix==='L' ?
          [0,.034,.035,.036,.036,.036][i] : (i >= 7 ? .029 : .025)
      })
    }
    for (const key of this.keys) {
      this.d[key] = {p0:rest[key].p0, p1:[0,0,0], dq:[0,0,0,1], q:[0,0,0,1]}
    }
    this.baseRotation = [0,0,0,1]
    this.arms = sides.map(side => Object.fromEntries(
      ['clavicle','scapula','humerus','forearm','ulna','hand','femur','tibia','foot']
        .map(key=>[key,this.d[key+'_'+side]])))
    this.angles(data.profile_params.neutral)
    for (const k of this.keys) this.d[k].neutral = this.d[k].q.slice()
  }

  angles(p) {
    const d=this.d, f=this.female, pelvis=p.pelvis, fj=p.face_and_jaw
    this.scale = (p.anthropometry.height_cm ?? 175)/175 * (f ? 1.64/1.75 : 1)
    this.half = (p.anthropometry.shoulder_width_cm ?? 43)/200 * (f ? .88 : 1)
    const width = this.half*.85
    rotate(d.pelvis.q,null,pelvis.anterior_tilt_deg,pelvis.lateral_tilt_deg,pelvis.axial_rot_deg)
    d.sacrum.q = d.pelvis.q
    rotate(this.baseRotation,null,(f ? 16.5 : 15)+.55*pelvis.anterior_tilt_deg,
      .35*pelvis.lateral_tilt_deg,.4*pelvis.axial_rot_deg)
    let parent = this.baseRotation
    for (const {key,section} of this.levels) {
      const v=p[section][key]
      rotate(d[key].q,parent,v.flexion_deg-(f && section==='lumbar' ? .4 : 0),v.lateral_bend_deg,v.axial_rot_deg)
      parent = d[key].q
    }
    d.sternum.q = d.T5.q
    rotate(d.skull.q,d.C1.q,fj.cranial_pitch_deg,fj.cranial_roll_deg,fj.cranial_yaw_deg)
    rotate(d.mandible.q,d.skull.q,fj.jaw_open_deg,fj.mandible_roll_deg,fj.mandible_yaw_deg)
    for (let i=0;i<2;i++) {
      const sign=i ? -1 : 1, a=this.arms[i], side=sides[i], sh=p.shoulders[side], ll=p.lower_limbs[side]
      const prot=sh.protraction_mm*.001, wing=sh.winging_deg
      const tilt=sign*Math.atan2(sh.elevation_mm*.001,width)/RAD
      rotate(a.clavicle.q,d.T1.q,0,tilt,-sign*Math.atan2(prot,width)/RAD)
      rotate(a.scapula.q,d.T4.q,wing*.6,tilt*.6,-sign*(wing+prot*120))
      rotate(a.humerus.q,d.T1.q,-prot*180,sign*(sh.abduction_deg ?? 4),-sign*sh.internal_rot_deg)
      rotate(a.forearm.q,a.humerus.q,-(sh.elbow_flex_deg ?? 8),0,0)
      a.ulna.q = a.hand.q = a.forearm.q
      const extra=f ? 2.2 : 0, varus=ll.knee_varus_deg
      rotate(a.femur.q,d.pelvis.q,-ll.hip_flex_deg,sign*(-ll.hip_add_deg+.45*varus-extra),-sign*ll.hip_rot_deg)
      // 先抵消股骨继承的 -Q，胫骨净倾角再加 0.8 Q。
      rotate(a.tibia.q,a.femur.q,ll.knee_flex_deg,sign*(-.9*varus+1.8*extra),0)
      rotate(a.foot.q,a.tibia.q,0,sign*ll.ankle_eversion_deg,0)
    }
  }

  // 原始身高比例下的解剖关节和骨段中点。求导时可跳过这些会被 GLB 枢轴替换的平移。
  anatomical(p) {
    this.angles(p)
    const d=this.d, s=this.scale, out={}, fj=p.face_and_jaw
    const put=(k,pos,extra)=>{out[k]={pos,q:d[k].q.slice(),...extra};return pos}
    const origin=put('pelvis',[p.pelvis.lateral_shift_mm*.001,.94*s,0])
    const pelvis=(x,y,z)=>move(d.pelvis.q,origin,x,y,z)
    put('sacrum',pelvis(0,.042*s,-.048*s))
    let pos=pelvis(0,.064*s,-.036*s)
    for (const {key,h,section} of this.levels)
      pos=put(key,move(d[key].q,pos,0,h*s,section==='cervical' ? fj.head_forward_shift_mm/7000 : 0))
    put('sternum',move(d.T5.q,middle(out.T3.pos,out.T8.pos),0,.01*s,.140*s))
    const skull=put('skull',move(d.skull.q,pos,0,.088*s,.015*s))
    const tmj=move(d.skull.q,skull,fj.mandible_shift_x_mm*.001,-.028*s,.018*s+fj.mandible_shift_z_mm*.001)
    put('mandible',move(d.mandible.q,tmj,0,-.048*s,.042*s))
    const hips=(p.anthropometry.pelvis_width_cm ?? 30)/100*(this.female ? 1.06*.39 : .375)
    for(let i=0;i<2;i++) {
      const sign=i ? -1 : 1, side=sides[i], a=this.arms[i], sh=p.shoulders[side]
      const h=sh.elevation_mm*.001, f=sh.protraction_mm*.001
      const diff=p.lower_limbs[side].leg_length_diff_mm*.001
      const limb=(k,start,end,extra)=>put(k+'_'+side,middle(start,end),{start,end,...extra})
      const t1=(x,y,z)=>move(d.T1.q,out.T1.pos,x,y,z)
      const ac=t1(sign*this.half*.92,.015*s+h,.012*s+f)
      limb('clavicle',t1(sign*.018*s,.006*s,.105*s),ac)
      put('scapula_'+side,move(d.T4.q,out.T4.pos,sign*this.half*.62,.032*s+h,-.058*s+f*.5))
      const shoulder=move(d.T1.q,ac,sign*.016*s,-.032*s,0)
      const elbow=move(a.humerus.q,shoulder,0,-.305*s,0), wrist=move(a.forearm.q,elbow,0,-.255*s,0)
      limb('humerus',shoulder,elbow)
      limb('forearm',elbow,wrist)
      limb('ulna',elbow,wrist)
      limb('hand',wrist,move(a.hand.q,wrist,0,-.155*s,0))
      const hip=pelvis(sign*hips,-.052*s,.008*s)
      const knee=move(a.femur.q,hip,0,-.435*s-diff*.55,0)
      const ankle=move(a.tibia.q,knee,0,-.405*s-diff*.45,0)
      limb('femur',hip,knee)
      limb('tibia',knee,ankle)
      limb('foot',move(a.foot.q,ankle,0,-.055*s,-.045*s),move(a.foot.q,ankle,0,-.058*s,.165*s),{ankle})
    }
    return out
  }

  // 返回工作缓冲区。调用方若需跨帧保留，应复制 p1 和 dq。
  solve(p) {
    this.angles(p)
    const d=this.d, fj=p.face_and_jaw
    for (const k of this.keys) {
      const b=d[k]
      multiply(b.dq,b.q,b.neutral,-1)
    }
    // 颌骨在重定向后的头颅局部轴上绕双侧颞下颌关节盘中点旋转。
    rotate(d.mandible.dq,d.skull.dq,fj.jaw_open_deg,fj.mandible_roll_deg,fj.mandible_yaw_deg)
    const pel=d.pelvis
    pel.p1[0]=p.pelvis.lateral_shift_mm*.001
    pel.p1[1]=pel.p0[1]
    pel.p1[2]=pel.p0[2]
    child(d.sacrum,pel)
    let parent=d.sacrum
    for (const {section,key} of this.levels) {
      const b=d[key]
      child(b,parent)
      if (section==='cervical') apply(b.p1,b.dq,b.p1,0,0,fj.head_forward_shift_mm/7000)
      parent=b
    }
    child(d.sternum,d.T5)
    child(d.skull,d.C1)
    child(d.mandible,d.skull,fj.mandible_shift_x_mm*.001,0,fj.mandible_shift_z_mm*.001)
    for (let i=0;i<2;i++) {
      const a=this.arms[i], side=sides[i], sh=p.shoulders[side]
      child(a.humerus,d.T1,0,sh.elevation_mm*.001,sh.protraction_mm*.001)
      a.clavicle.p1=a.scapula.p1=a.humerus.p1
      child(a.forearm,a.humerus)
      a.ulna.p1=a.forearm.p1
      child(a.hand,a.forearm)
      child(a.femur,pel)
      const diff=p.lower_limbs[side].leg_length_diff_mm*.001
      child(a.tibia,a.femur,0,0,0,diff*.55)
      child(a.foot,a.tibia,0,0,0,diff*.45)
    }
    return d
  }
}
function child(b,parent,dx=0,dy=0,dz=0,diff=0) {
  const x=b.p0[0]-parent.p0[0]+dx, y=b.p0[1]-parent.p0[1]+dy, z=b.p0[2]-parent.p0[2]+dz
  const factor=diff ? 1+diff/Math.sqrt(x*x+y*y+z*z) : 1
  apply(b.p1,parent.dq,parent.p1,x*factor,y*factor,z*factor)
}
export function solve_skeleton(profile, data, gender='male') {
  return new Skeleton(data,gender).solve(profile)
}

export const canAdjust = m => m.layer!=='fascia' && m.seg_start!==m.seg_end
export function limits(m) {
  const large = /trapezius|pectoralis major|latissimus|psoas major|iliacus|gluteus|rectus abdominis|abdominal oblique|oblique muscle of abdomen|adductor magnus/i.test(m.name_en)
  const small = ['neck','face_jaw','spine_core'].includes(m.region) || m.layer==='deep'
  return small && !large ? [-10,12] : [-15,18]
}

const start=[0,0,0], end=[0,0,0]
function lengthOf(r) {
  const {a,b,u,v}=r
  apply(start,a.dq,a.p1,u[0],u[1],u[2])
  apply(end,b.dq,b.p1,v[0],v[1],v[2])
  const x=end[0]-start[0], y=end[1]-start[1], z=end[2]-start[2]
  return Math.sqrt(x*x+y*y+z*z)
}
function pct(r) { return r.active ? (lengthOf(r)/r.rest-1)*100 : 0 }
export function attachments(data, gender, d) {
  return data.muscle_catalog.map(meta=>{
    const a=d[meta.seg_start], b=d[meta.seg_end], pts=gender==='female'?meta.anc_f:meta.anc_m
    const rest=Math.hypot(pts[3]-pts[0],pts[4]-pts[1],pts[5]-pts[2])
    const u=a.p0.map((x,i)=>pts[i]-x), v=b.p0.map((x,i)=>pts[i+3]-x)
    const [min,max]=limits(meta)
    return {id:meta.id,meta,a,b,rest,u,v,active:canAdjust(meta),min,max}
  })
}

// 广义脊柱角 = 各节角相对中立曲度的总和。变化量平滑分配，不抹掉基线逐椎差异。
// ROM 是本地模型的编辑约束。第四列为最小能量正则化使用的关节尺度。
const axes=['flexion_deg','lateral_bend_deg','axial_rot_deg']
export const spineROM = {
  cervical:[[-28,34,8],[-24,24,8],[-40,40,9]],
  thoracic:[[-20,32,7],[-20,20,6],[-28,28,7]],
  lumbar:[[-20,36,7],[-18,18,6],[-12,12,4]]
}
export const jointROM = {
  face_and_jaw: {
    cranial_pitch_deg:[-22,22,4],cranial_roll_deg:[-18,18,7],cranial_yaw_deg:[-35,35,5],
    head_forward_shift_mm:[-15,35,6],mandible_shift_x_mm:[-6,6,4],mandible_roll_deg:[-5,5,2],
    mandible_yaw_deg:[-6,6,2],jaw_open_deg:[0,24,5]
  },
  pelvis: {anterior_tilt_deg:[-10,22,9],lateral_tilt_deg:[-10,10,3],axial_rot_deg:[-15,15,4],lateral_shift_mm:[-25,25,8]},
  shoulders: {elevation_mm:[-20,35,20],protraction_mm:[-18,32,16],abduction_deg:[-5,85,13],
    internal_rot_deg:[-40,45,20],elbow_flex_deg:[0,125,24]},
  lower_limbs:{hip_flex_deg:[-15,75,18],hip_add_deg:[-25,20,9],hip_rot_deg:[-25,25,10],
    knee_flex_deg:[-5,110,20],knee_varus_deg:[-8,12,4],ankle_eversion_deg:[-12,15,6]}
}

// 导入与编辑共用分配权重和数值容差，单位为度。
export const spineEpsilon=1e-10
export function spineWeights(n) {
  const weights=Array.from({length:n},(_,i)=>.6+.4*Math.sin(Math.PI*(i+.5)/n))
  const sum=weights.reduce((a,b)=>a+b)
  return weights.map(w=>w/sum)
}

// 仅在残差落入限值外的舍入容差带时启用。把残差整体缩回精确边界，
// 避免下次加权分配多出一个浮点单位。初始读入及恢复原角度始终保留原值。
function movingSpineBase(items,value,span) {
  const peak=items.reduce((m,v)=>Math.max(m,Math.abs(v.offset-v.w*value)),0)
  if (peak<=span || peak>span+spineEpsilon) return items
  const fraction=(peak-span)/peak
  return items.map(v=>({...v,base:v.base-(v.offset-v.w*value)*fraction}))
}

export function coordinates(profile,neutral) {
  const list=[]
  for (const [group,defs] of Object.entries(jointROM)) {
    for (const side of (group==='shoulders' || group==='lower_limbs' ? sides : [''])) {
      const obj=side?profile[group][side]:profile[group]
      for (const [field,[lo,hi,scale]] of Object.entries(defs)) {
        const value=obj[field] ?? (field==='elbow_flex_deg' ? 8 : 4)
        list.push({name:side?side+'.'+field:field,lo,hi,scale,value,put:x=>{obj[field]=x}})
      }
    }
  }
  for (const [section,prefix,n] of spine) {
    const weights=spineWeights(n)
    for (const [j,field] of axes.entries()) {
      const [lo,hi,scale]=spineROM[section][j]
      const items=weights.map((w,i)=>{
        const k=prefix+(i+1), obj=profile[section][k], base=obj[field]
        return {obj,base,w,offset:base-neutral[section][k][field]}
      })
      const value=items.reduce((a,x)=>a+x.offset,0)
      const moving=movingSpineBase(items,value,hi-lo)
      list.push({name:section+'.'+field,lo,hi,scale,value,put:x=>{
        for (const v of x===value ? items : moving) v.obj[field]=v.base+v.w*(x-value)
      }})
    }
  }
  return list
}

// 对几何有近零力臂或直线代理的肌群，使用成对的协同方向作为关节正则化的基。
// 系数定义相对活动尺度，左右镜像；位移量完全由当前锚点差分和目标残差决定。
// 保留独立的小幅自由度，能响应多目标及部分关节先到限位的情形。
function mobility(r) {
  const {side,name_en}=r.meta, sign=side==='right'?1:-1
  const at=k=>side+'.'+k
  if (/descending part of trapezius/i.test(name_en))
    return [{[at('elevation_mm')]:17},{cranial_roll_deg:4.7},{[at('protraction_mm')]:2}]
  if (/pectoralis major/i.test(name_en))
    return [{[at('protraction_mm')]:10,[at('internal_rot_deg')]:14,[at('elevation_mm')]:-5,[at('abduction_deg')]:-3},
      {[at('internal_rot_deg')]:6},{[at('abduction_deg')]:3},{[at('elevation_mm')]:2}]
  if (/masseter/i.test(name_en))
    return [{mandible_shift_x_mm:.7,mandible_roll_deg:2,mandible_yaw_deg:-2.4},
      {jaw_open_deg:3}]
  if (/psoas major|iliacus/i.test(name_en))
    return [{[at('hip_flex_deg')]:10,[at('hip_add_deg')]:-2.5,anterior_tilt_deg:3.5,
        lateral_tilt_deg:-sign,'lumbar.lateral_bend_deg':3*sign},
      {[at('hip_add_deg')]:1.25},{[at('hip_flex_deg')]:2},{'lumbar.lateral_bend_deg':.45}]
  return null
}

function dot(a,b) {
  let x=0
  for(let i=0;i<a.length;i++) x+=a[i]*b[i]
  return x
}

// 在目标空间解小型阻尼正规方程 (J Jᵀ + λI)y = 残差。共轭梯度
// 避免锁定很多肌肉时构造稠密大矩阵，更新量始终是 Jᵀy。
function project(J,rhs,out) {
  const n=rhs.length, y=new Float64Array(n), grad=rhs.slice(), p=rhs.slice()
  const prod=new Float64Array(n), trans=new Float64Array(out.length)
  let norm=dot(grad,grad)
  function transpose(x,v) {
    v.fill(0)
    for (let i=0;i<n;i++) for(let j=0;j<v.length;j++) v[j]+=J[i][j]*x[i]
  }
  for(let k=0;k<Math.min(n+1,30) && norm>1e-13;k++) {
    transpose(p,trans)
    for(let i=0;i<n;i++) prod[i]=dot(J[i],trans)+.0001*p[i]
    const step=norm/dot(p,prod)
    for(let i=0;i<n;i++) {
      y[i]+=step*p[i]
      grad[i]-=step*prod[i]
    }
    const next=dot(grad,grad)
    for(let i=0;i<n;i++) p[i]=grad[i]+next/norm*p[i]
    norm=next
  }
  transpose(y,out)
}

export class KinematicSandbox {
  constructor(data,gender,source) {
    this.fk=new Skeleton(data,gender)
    this.profile=structuredClone(source)
    this.joints=coordinates(this.profile,data.profile_params.neutral)
    this.index=Object.fromEntries(this.joints.map((j,i)=>[j.name,i]))
    this.base=Float64Array.from(this.joints,j=>j.value)
    this.refs=attachments(data,gender,this.fk.d)
    this.byId=new Map(this.refs.map(r=>[r.id,r]))
    this.active=this.refs.filter(r=>r.active)
    this.set(this.base)
    this.excess=[]
    for(const r of this.active) {
      r.origin=pct(r)
      r.floor=Math.min(r.min,r.origin)
      r.ceiling=Math.max(r.max,r.origin)
      r.axes=[]
      if(r.floor<r.min || r.ceiling>r.max) this.excess.push(r)
    }
    // 每个模型 / 起始姿态仅做一次全列探测，保留近直线处的二阶作用。
    for(const [i,j] of this.joints.entries()) {
      const h=j.value+.25<=j.hi ? .25 : -.25
      j.put(j.value+h)
      this.fk.solve(this.profile)
      for(const r of this.active) {
        const slope=(pct(r)-r.origin)/h
        if(Math.abs(slope)>1e-8) r.axes.push({i,slope})
      }
      j.put(j.value)
    }
    for(const r of this.excess) r.axes.sort((a,b)=>Math.abs(b.slope)-Math.abs(a.slope))
    this.set(this.base)
  }
  set(q) {
    for(let i=0;i<q.length;i++) this.joints[i].put(q[i])
    return this.fk.solve(this.profile)
  }
  at(id) {return pct(this.byId.get(id))}
  metrics() {
    const muscles={}, fj=this.profile.face_and_jaw, tilt=this.profile.pelvis.anterior_tilt_deg
    for (const r of this.refs) {
      const accessory=r.meta.layer==='fascia', n=r.meta.name_en
      const length=r.a===r.b ? r.rest : lengthOf(r)
      const v=r.active ? (length/r.rest-1)*100 : 0
      let bonus=0
      if(v>1.2 && /trapezius|rhomboid/i.test(n)) bonus+=18+2.4*v
      if(v>.6 && tilt>4 && /biceps femoris|semitendinosus|semimembranosus/i.test(n)) bonus+=22+1.3*tilt
      if(v>1 && /iliocostalis|longissimus|spinalis|erector|multifidus/i.test(n)) bonus+=16+2.8*v
      if(fj.head_forward_shift_mm>8 && /splenius|semispinalis|rectus capitis posterior|obliquus capitis/i.test(n))
        bonus+=.75*fj.head_forward_shift_mm
      muscles[r.id]={delta_pct:Math.abs(v)<1e-10 ? 0 : v,length_mm:length*1000,neutral_mm:r.rest*1000,
        tension_index:accessory ? 0 : clamp(50-4.2*v+bonus,5,98),is_opensim:false,
        status_code:accessory?'accessory':v>=2.2 && bonus>=15?'long_tight':'anchor'}
    }
    return muscles
  }
  columns(rows) {
    const out=[], seen=new Set()
    for(const r of rows) {
      const modes=mobility(r) || r.axes.map(({i})=>({[this.joints[i].name]:this.joints[i].scale}))
      for (const mode of modes) {
        const id=JSON.stringify(mode)
        if (!seen.has(id)) {
          seen.add(id)
          out.push(Object.entries(mode).map(([key,scale])=>[this.index[key],scale]))
        }
      }
    }
    return out
  }
  // 基线越界时额外尝试用未主动操控的相关自由度消除恶化；最终仍以精确前向复算为准。
  compensate(q,driven) {
    if(!this.excess.length) return
    for(let k=0;k<3;k++) {
      let changed=false
      for(const r of this.excess) {
        const v=pct(r), err=clamp(v,r.floor,r.ceiling)-v
        if(Math.abs(err)<1e-9) continue
        const axis=r.axes.find(a=>!driven.has(a.i) && Math.abs(a.slope)>.1)
        if(!axis) continue
        const {i,slope}=axis, j=this.joints[i]
        q[i]=clamp(q[i]+clamp(1.015*err/slope,-1,1),j.lo,j.hi)
        this.set(q)
        changed=true
      }
      if (!changed) break
    }
  }
  violation() {
    for(const r of this.active) {
      const v=pct(r)
      if (!(v>=r.floor-1e-8 && v<=r.ceiling+1e-8)) return r
    }
    return null
  }
  // 全体跨骨肌均用未裁剪的实算值检查。沿动作回退至可行边界，不截断颜色或长度读数。
  limit(candidate,from,driven) {
    const q=candidate.slice()
    const attempt=t=>{
      for(let i=0;i<q.length;i++) {
        const j=this.joints[i]
        q[i]=clamp(from[i]+t*(candidate[i]-from[i]),j.lo,j.hi)
      }
      this.set(q)
      this.compensate(q,driven)
      return this.violation()
    }
    let bound=attempt(1)
    if(!bound) return {q,bound}
    let lo=0,hi=1
    for (let k=0;k<16;k++) {
      const t=(lo+hi)/2, hit=attempt(t)
      if(hit) {hi=t; bound=hit}
      else lo=t
    }
    if (lo===0 || attempt(lo)) {q.set(from);this.set(q)}
    return {q,bound}
  }
  // 在返回区间按真实锚点长度找根。补偿基线越界的肌肉时允许各轴参与，
  // 每次试探后复算长度，只有全部关节、肌肉都可行时才提交。
  retreat(from,to,r,goal,a,b) {
    const q=from.slice(), free=new Set()
    let lo=0,hi=1
    for(let k=0;k<24;k++) {
      // 割线接近端点而未收敛时穿插二分，避免在平坦区间反复取同一点。
      const t=k%3===2 ? (lo+hi)/2 : lo+(hi-lo)*(goal-a)/(b-a)
      for(let i=0;i<q.length;i++) {
        const j=this.joints[i]
        q[i]=clamp(t===1 ? to[i] : from[i]+t*(to[i]-from[i]),j.lo,j.hi)
      }
      this.set(q)
      this.compensate(q,free)
      const v=pct(r)
      if(Math.abs(v-goal)<1e-7) {
        if(this.violation()) return null
        return {q,bound:null,iterations:k+1}
      }
      if ((v-goal)*(a-goal)>0) {lo=t;a=v}
      else {hi=t;b=v}
    }
    return null
  }
  // 多锁切换编辑对象时，上一个返回点已经失效。全局解未同时达标时，
  // 再以当前可行姿态做局部重解，避免沿相同的受阻方向反复投影。
  fitLocks(base,locks,from) {
    const result=this.fit(base,locks,from)
    if(locks.size<2 || base.every((x,i)=>x===from[i])) return result
    const satisfied=()=>[...locks].every(([key,v])=>this.byId.get(key)?.active && Math.abs(this.at(key)-v)<.001)
    if(satisfied()) return result
    const local=this.fit(from,locks,from)
    if(satisfied()) return local
    this.set(result.q)
    return result
  }
  // 单肌以基准为返回点。多锁以调节本肌前的可行姿态为返回点，保留其他目标。
  solve(base,locks,from=this.base,dragged=[],anchor=null) {
    const single=locks.size===1
    const id=single ? locks.keys().next().value : anchor?.id
    const to=single ? base : anchor?.q
    const r=this.byId.get(id), request=locks.get(id)
    if(dragged.length) return this.fit(base,locks,from,dragged)
    if(!r?.active || !Number.isFinite(request) || !to || to.every((x,i)=>x===from[i]))
      return this.fitLocks(base,locks,from)

    const goal=clamp(request,r.floor,r.ceiling)
    this.set(from)
    const start=pct(r)
    this.set(to)
    const end=pct(r)
    if((goal-start)*(end-start)<=0 || this.violation() ||
        !to.every((v,i)=>v>=this.joints[i].lo && v<=this.joints[i].hi)) return this.fitLocks(base,locks,from)

    // 跨过起点时，从可行起点进入另一侧，避免在旧限位上再投影。
    if((end-goal)*(end-start)<0) {
      const result=this.fitLocks(base,locks,to)
      if(Math.abs(pct(r)-goal)<=Math.abs(end-goal)) return result
      this.set(to)
      return {q:to.slice(),bound:result.bound,iterations:result.iterations}
    }
    if(goal===end) return {q:to.slice(),bound:null,iterations:0}

    const back=this.retreat(from,to,r,goal,start,end)
    if(back && (single || this.holds(locks,id,from,back.q))) return back
    return this.fitLocks(base,locks,from)
  }
  holds(locks,id,from,q) {
    this.set(from)
    const allowed=new Map()
    for(const [key,v] of locks) {
      if(key!==id && this.byId.get(key)?.active) allowed.set(key,Math.max(.001,Math.abs(this.at(key)-v)))
    }
    this.set(q)
    for(const [key,e] of allowed) if(Math.abs(this.at(key)-locks.get(key))>e) return false
    return true
  }
  // 关节尺度归一化的投影 Gauss–Newton，最多 16 次，残差达到 0.001 个百分点即停止。
  fit(base,locks,from,dragged=[]) {
    const rows=[],target=[]
    for(const [id,goal] of locks) {
      const r=this.byId.get(id)
      if(!r?.active || !Number.isFinite(goal)) continue
      rows.push(r)
      target.push(clamp(goal,r.floor,r.ceiling))
    }
    const modes=this.columns(rows), driven=new Set(dragged)
    for(const mode of modes) for(const [i] of mode) driven.add(i)
    const spans=modes.map(mode=>{
      let lo=-Infinity, hi=Infinity
      for(const [i,w] of mode) {
        const a=(this.joints[i].lo-base[i])/w, b=(this.joints[i].hi-base[i])/w
        lo=Math.max(lo,Math.min(a,b))
        hi=Math.min(hi,Math.max(a,b))
      }
      return [lo,hi]
    })
    const q=base.slice(), x=new Float64Array(modes.length), next=x.slice()
    const rhs=new Float64Array(rows.length), J=rows.map(()=>x.slice())
    const evaluate=()=>{
      q.set(base)
      for(let k=0;k<x.length;k++) for(const [i,w] of modes[k]) q[i]+=w*x[k]
      for(const i of driven) q[i]=clamp(q[i],this.joints[i].lo,this.joints[i].hi)
      this.set(q)
    }
    const values=rhs.slice()
    let best=Infinity, solution=base.slice(), iterations=0
    // 活跃列较多时限制差分次数，保留迭代中能量最低的可行解。
    const maxIterations=modes.length>=5 ? 12 : 16
    for(;iterations<maxIterations && rows.length && x.length;iterations++) {
      evaluate()
      let maxErr=0
      for(let i=0;i<rows.length;i++) {
        values[i]=pct(rows[i])
        rhs[i]=target[i]-values[i]
        maxErr=Math.max(maxErr,Math.abs(rhs[i]))
      }
      const energy=dot(rhs,rhs)+.0001*dot(x,x)
      if(energy<best) {best=energy;solution.set(q)}
      if(maxErr<.001) break
      const h=.0002
      for(let k=0;k<x.length;k++) {
        const saved=x[k]
        const [axis,w]=modes[k][0], j=this.joints[axis]
        // 在几何开闭端点，朝外导数为 0。单轴模式只保留可行的梯度方向。
        if (modes[k].length===1 && (base[axis]+w*saved<=j.lo || base[axis]+w*saved>=j.hi)) {
          const dir=base[axis]+w*saved<=j.lo ? 1 : -1
          x[k]=(clamp(base[axis]+w*saved,j.lo,j.hi)-base[axis])/w+dir*h
          evaluate()
          let descent=0
          for(let i=0;i<rows.length;i++) {
            J[i][k]=(pct(rows[i])-values[i])/(dir*h)
            descent+=rhs[i]*J[i][k]
          }
          if(dir*descent<=0) for(const row of J) row[k]=0
          x[k]=saved
          continue
        }
        x[k]=saved+h
        evaluate()
        for(let i=0;i<rows.length;i++) J[i][k]=(pct(rows[i])-values[i])/h
        x[k]=saved
      }
      for(let i=0;i<rows.length;i++) rhs[i]+=dot(J[i],x)
      project(J,rhs,next)
      let step=0
      for(let k=0;k<x.length;k++) {
        const dx=clamp(clamp(next[k],...spans[k])-x[k],-1,1)
        x[k]+=dx
        step=Math.max(step,Math.abs(dx))
      }
      if(step<1e-6) break
    }
    const result=this.limit(solution,from,driven)
    result.iterations=iterations
    return result
  }
}
