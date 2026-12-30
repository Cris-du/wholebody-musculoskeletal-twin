// 本模块不访问 DOM、存储或网络。传入的档案只读，输出只沿已知路径生成。
import { jointROM, spineROM, spineWeights, spineEpsilon } from './kinematics_sandbox.js'

export const MAX_POSE_SIZE = 1024 * 1024
const sides = {left:'左', right:'右'}
const spine = {cervical:['C',7,'颈椎'], thoracic:['T',12,'胸椎'], lumbar:['L',5,'腰椎']}
const axes = ['flexion_deg','lateral_bend_deg','axial_rot_deg']
const axisNames = ['屈曲','侧弯','轴旋']
const demoBody = {height_cm:170, weight_kg:65, shoulder_width_cm:40, pelvis_width_cm:32}

// jointROM 优先。其余取 body_profile.schema.json；翼状角、腿长差仅设几何输入保护。
const bounds = {
  anthropometry:{height_cm:[130,220],weight_kg:[35,160],shoulder_width_cm:[30,60],pelvis_width_cm:[20,45]},
  face_and_jaw:{...jointROM.face_and_jaw,mandible_shift_z_mm:[-15,15],
    masseter_volume_left:[.6,1.6],masseter_volume_right:[.6,1.6],
    cheek_asymmetry_mm:[-10,10],eye_roll_deg:[-10,10],mouth_roll_deg:[-12,12],nose_deviation_deg:[-12,12]},
  shoulders:{...jointROM.shoulders,winging_deg:[-90,90]},
  pelvis:jointROM.pelvis,
  lower_limbs:{...jointROM.lower_limbs,leg_length_diff_mm:[-100,100]}
}
const names = {
  height_cm:'身高',weight_kg:'体重',shoulder_width_cm:'肩宽',pelvis_width_cm:'骨盆宽',
  cranial_pitch_deg:'头部俯仰',cranial_roll_deg:'头部侧倾',cranial_yaw_deg:'头部转向',
  head_forward_shift_mm:'头前引',mandible_shift_x_mm:'下颌横移',mandible_shift_z_mm:'下颌前移',
  mandible_roll_deg:'下颌侧倾',mandible_yaw_deg:'下颌旋转',jaw_open_deg:'张口',
  masseter_volume_left:'左咬肌体积',masseter_volume_right:'右咬肌体积',cheek_asymmetry_mm:'面颊不对称',
  eye_roll_deg:'眼线倾角',mouth_roll_deg:'口线倾角',nose_deviation_deg:'鼻偏角',
  elevation_mm:'肩上提',protraction_mm:'肩前伸',abduction_deg:'肩外展',internal_rot_deg:'肩内旋',
  winging_deg:'肩胛翼状角',elbow_flex_deg:'肘屈曲',anterior_tilt_deg:'骨盆前倾',
  lateral_tilt_deg:'骨盆侧倾',axial_rot_deg:'骨盆轴旋',lateral_shift_mm:'骨盆横移',
  leg_length_diff_mm:'腿长差',hip_flex_deg:'髋屈曲',hip_add_deg:'髋内收',hip_rot_deg:'髋旋转',
  knee_flex_deg:'膝屈曲',knee_varus_deg:'膝内翻',ankle_eversion_deg:'踝外翻'
}
function unit(key) {
  return ({deg:'°',mm:' mm',cm:' cm',kg:' kg'})[key.split('_').at(-1)] || ' 倍'
}
const fields = []
const sections = new Map()
function register(group,part,key,label,range,weight) {
  const path = [group,part,key].filter(Boolean).join('.')
  const field = {group,part,key,label,path,range,unit:unit(key),weight}
  fields.push(field)
  if (!sections.has(group)) sections.set(group,new Map())
  const parts = sections.get(group)
  if (!parts.has(part)) parts.set(part,new Map())
  parts.get(part).set(key,field)
}
for (const [group,defs] of Object.entries(bounds)) {
  const parts = group==='shoulders' || group==='lower_limbs' ? Object.keys(sides) : ['']
  for (const side of parts) for (const [key,range] of Object.entries(defs))
    register(group,side,key,(sides[side] || '')+names[key],range)
}
for (const [group,[prefix,n,label]] of Object.entries(spine)) {
  const weights=spineWeights(n)
  for (let i=1;i<=n;i++) axes.forEach((key,j)=>{
    register(group,prefix+i,key,label+' '+prefix+i+' '+axisNames[j],null,weights[i-1])
  })
}
const isRecord = x => x!==null && typeof x==='object' && !Array.isArray(x)
const read = (p,{group,part,key}) => (part ? p[group]?.[part] : p[group])?.[key]
function put(p,{group,part,key},v) {
  const root = p[group] ??= {}
  const obj = part ? root[part] ??= {} : root
  obj[key]=v
}

// 逐叶投影代替递归复制或按键名删除。任意层的陌生键、说明、同名字符串均不会流向模板。
export function numericPose(source,neutral) {
  const result = {}
  for (const field of fields) {
    const v=read(source,field), fallback=read(neutral,field)
    const value=Number.isFinite(v) ? v : Number.isFinite(fallback) ? fallback :
      field.key==='elbow_flex_deg' ? 8 : undefined
    if (!Number.isFinite(value)) throw new Error('缺少基线数值 '+field.path)
    put(result,field,value)
  }
  return result
}

function position(text,index) {
  const prefix=text.slice(0,index)
  return '第 '+prefix.split('\n').length+' 行，第 '+(index-prefix.lastIndexOf('\n'))+' 列'
}
function syntaxIssue(text,index,detail='请检查双引号、逗号和括号') {
  return {error:'JSON 语法错误（'+position(text,index)+'）。'+detail+'。'}
}
function parseObject(text,start,end) {
  const code=text.slice(start,end)
  try {
    const value=JSON.parse(code)
    if (!isRecord(value)) return {error:position(text,start)+' 需要一个 JSON 对象，不能使用数组、字符串或单个数值。'}
    return {value}
  } catch (e) {
    const m=e.message.match(/position\s+(\d+)/i)
    const bad=code.search(/(?:^|[\s:,\[])(?:NaN|-?Infinity|undefined)\b/)
    const offset=m ? Number(m[1]) : bad>=0 ? bad+1 : code.length
    return syntaxIssue(text,start+offset,bad>=0?'请用有限数字，JSON 不支持 NaN、Infinity 或 undefined':undefined)
  }
}

// 围栏和说明文字都按原文顺序扫描。只在栈清空时解析，绝不把数组、字符串
// 或损坏外层里的对象拆成补丁。第二个合法对象只用于提示，不参与合并。
export function extractPoseJSON(text) {
  if (typeof text!=='string' || !text.trim()) return {error:'请粘贴 JSON 或选择一个 .json 文件。'}
  if (text.length>MAX_POSE_SIZE) return {error:'输入过长，请将档案缩减至 1 MiB 以内。'}
  let start=-1, quoted=false, escaped=false, first, invalid, array
  const stack=[]
  for (let i=0;i<text.length;i++) {
    const ch=text[i]
    if (quoted) {
      if (escaped) escaped=false
      else if (ch==='\\') escaped=true
      else if (ch==='"') quoted=false
    } else if (ch==='"') quoted=true
    else if (ch==='{' || ch==='[') {
      if (!stack.length) start=i
      stack.push(ch)
      if (stack.length>64) return first || syntaxIssue(text,i,'嵌套超过 64 层')
    } else if (stack.length && (ch==='}' || ch===']')) {
      if ((ch==='}'?'{':'[')!==stack.pop()) return first || syntaxIssue(text,i,'括号不匹配')
      if (stack.length) continue
      const begin=start
      start=-1
      if (ch===']') {array??=[begin,i+1];continue}
      let value
      try { value=JSON.parse(text.slice(begin,i+1)) }
      catch { invalid??=[begin,i+1];continue }
      if (first) return {...first,multiple:true}
      if (/^\s*[}\]]/.test(text.slice(i+1))) return syntaxIssue(text,i+1,'末尾有多余的括号')
      first={value}
    }
  }
  if (first) return first
  if (invalid) return parseObject(text,...invalid)
  if (start>=0) return parseObject(text,start,text.length)
  if (array) return parseObject(text,...array)
  if (/^\s*(?:["\d-]|true\b|false\b|null\b)/.test(text)) return parseObject(text,text.search(/\S/),text.length)
  return {error:'未找到 JSON 对象。请用 { } 包住体态字段。'}
}

function displayName(meta) {
  const name=meta?.display_name
  if (typeof name!=='string' || /[<>\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name)) return ''
  return Array.from(name.trim()).slice(0,96).join('')
}

function collect(patch,warn) {
  const values=new Map()
  const unknown=(group,key)=>{
    const label=/^[a-z0-9_]{1,32}$/i.test(key) ? ' '+key : ''
    warn(group+' 含未知字段'+label+'，已跳过')
  }
  const readPart=(group,part,obj,arrayEntry=false)=>{
    const defs=sections.get(group).get(part)
    if (!defs) return unknown(group,part)
    if (!isRecord(obj)) {
      warn(group+' 含无效分区或节段，已跳过')
      return
    }
    for (const [key,value] of Object.entries(obj)) {
      if (arrayEntry && ids.includes(key)) continue
      const field=defs.get(key)
      if (!field) unknown(group,key)
      else if (!Number.isFinite(value)) warn(field.label+' 需要有限数字，已跳过')
      else {
        if (values.has(field)) warn(field.label+' 重复，取最后一个有效值')
        values.set(field,value)
      }
    }
  }
  const ids=['level','segment','id','key','name','vertebra']
  for (const [group,obj] of Object.entries(patch)) {
    if (group==='meta') {
      if (!isRecord(obj)) warn('元数据格式无效，已跳过')
      else {
        if ('display_name' in obj && !displayName(obj)) warn('已忽略不安全或空白的方案名')
        if (Object.keys(obj).some(k=>!['display_name','version','updated_at','profile_id','model_gender'].includes(k)))
          warn('仅使用方案名，已略去其他元数据')
      }
      continue
    }
    const parts=sections.get(group)
    if (!parts) {
      const label=/^[a-z0-9_]{1,32}$/i.test(group) ? ' '+group : ''
      warn('未知顶层字段'+label+'，已跳过')
    } else if (Object.hasOwn(spine,group) && Array.isArray(obj)) {
      for (const entry of obj) {
        if (!isRecord(entry)) {warn(group+' 包含非对象节段，已跳过');continue}
        const keys=ids.filter(k=>Object.hasOwn(entry,k))
        if (keys.length) {
          const part=entry[keys[0]]
          if (!parts.has(part) || keys.some(k=>entry[k]!==part)) warn(group+' 节段标识无效或冲突，已跳过')
          else readPart(group,part,entry,true)
        } else {
          if (!Object.keys(entry).some(k=>parts.has(k))) warn(group+' 数组需要明确的 level 节段名，已跳过')
          for (const [part,value] of Object.entries(entry)) readPart(group,part,value)
        }
      }
    } else if (!isRecord(obj)) warn(group+' 需要对象，已跳过')
    else if (parts.has('')) readPart(group,'',obj)
    else for (const [part,entry] of Object.entries(obj)) readPart(group,part,entry)
  }
  return values
}

const limit=(v,lo,hi)=>Math.min(hi,Math.max(lo,v))
// 各节相对中立的偏移 d_i = r_i + w_i S，S = Σd_i。编辑只改变 S，
// 保护固定残差 |r_i| 而非随拖动变化的 |d_i|，整段 ROM 内均可原样重导。
function clipSpine(profile,base,neutral,values) {
  for (const [group,defs] of Object.entries(spineROM)) {
    for (const [j,[lo,hi]] of defs.entries()) {
      const axis=[...sections.get(group).values()].map(parts=>parts.get(axes[j]))
      const delta=f=>read(profile,f)-read(base,f)
      const requested=axis.filter(f=>values.has(f) && delta(f)!==0)
      if (!requested.length) continue
      const span=hi-lo
      const total=p=>axis.reduce((s,f)=>s+(read(p,f)-read(neutral,f)),0)
      // 由残差及整段端点推得必需的包络。求和前拦截巨大输入，避免溢出和相消。
      for (const f of requested) {
        const n=read(neutral,f), w=f.weight, v=read(profile,f)
        const safe=limit(v,n-span+w*lo,n+span+w*hi)
        if (Math.abs(v-safe)>2*spineEpsilon) put(profile,f,safe)
      }
      // 整段越界先按 V16 原规则只回缩同向改动。
      const sum=total(profile), excess=sum-limit(sum,lo,hi)
      if (Math.abs(excess)>spineEpsilon) {
        const drivers=requested.filter(f=>Math.sign(delta(f))===Math.sign(excess))
        const movement=drivers.reduce((s,f)=>s+delta(f),0)
        for (const f of drivers) put(profile,f,read(profile,f)-excess*delta(f)/movement)
      }
      // 残差约束也是线性的。只沿本次补丁方向走到首个边界；未提交椎体的
      // 残差也随 S 变化，需参与检查，但其原始角度绝不改写。
      const from=total(base), to=total(profile)
      let step=1
      for (const f of axis) {
        const w=f.weight, n=read(neutral,f)
        const r=read(profile,f)-n-w*to
        if (Math.abs(r)<=span+spineEpsilon) continue
        const prior=read(base,f)-n-w*from
        const boundary=Math.sign(r)*span
        step=Math.min(step,Math.sign(r)*(boundary-prior)<=0 ? 0 : (boundary-prior)/(r-prior))
      }
      if (step<1) for (const f of requested) put(profile,f,read(base,f)+step*delta(f))
    }
  }
}

export function previewPose(text,current,neutral,{replace=false,clamp=true}={}) {
  const warnings=new Set()
  const warn=message=>{if (warnings.size<20) warnings.add(message)}
  const parsed=extractPoseJSON(text)
  if (parsed.error) return {canApply:false,error:parsed.error,warnings:[]}
  if (parsed.multiple) warn('检测到多个外层 JSON 对象，已采用第 1 个，后续对象未合并。')
  const values=collect(parsed.value,warn)
  if (!values.size) return {canApply:false,error:'没有可用的体态数值。请检查字段名与单位。',warnings:[...warnings]}
  const before=numericPose(current,neutral)
  const base=replace ? numericPose(neutral,neutral) : before
  const profile=structuredClone(base)
  const name=displayName(parsed.value.meta) || '已导入 JSON'
  profile.meta={display_name:name}
  for (const [f,v] of values) put(profile,f,f.range ? limit(v,...f.range) : v)
  clipSpine(profile,base,neutral,values)
  const changes=[],clips=[]
  for (const f of fields) {
    const old=read(before,f),safe=read(profile,f),raw=values.get(f)
    if (values.has(f) && raw!==safe) {
      clips.push({...f,from:raw,to:safe})
      if (!clamp) put(profile,f,raw)
    }
    const next=read(profile,f)
    if (next!==old) changes.push({...f,from:old,to:next})
  }
  if (Math.abs(profile.face_and_jaw.cranial_yaw_deg)>25)
    warn('头部转向超出档案建议的 ±25°，交互模型按自身 ROM 检查')
  const canApply=clamp || !clips.length
  if (!canApply) warn('存在越界值，仅可预览。请开启安全夹紧或修改输入')
  return {canApply,profile,name,changes,clips,warnings:[...warnings],accepted:values.size}
}

export function exportPoseJSON(source,neutral,name,gender) {
  const profile=numericPose(source,neutral)
  const meta={profile_id:'custom_'+Date.now(),display_name:displayName({display_name:name}) || '自定义体态',
    version:'16',updated_at:new Date().toISOString(),model_gender:gender}
  return JSON.stringify({meta,...profile},null,2)
}

export function aiTemplate(neutral,current=null) {
  const reference=numericPose({...neutral,anthropometry:demoBody},neutral)
  const pose=current ? numericPose(current,neutral) : reference
  const ranges=Object.entries(bounds).map(([group,defs])=>
    group+'  '+Object.entries(defs).map(([k,[lo,hi]])=>k+' ['+lo+', '+hi+']').join('，'))
  const curves=Object.entries(spineROM).map(([group,defs])=>
    group+'  '+defs.map(([lo,hi],j)=>axes[j]+' ['+lo+', '+hi+']').join('，'))
  return [
    current ? '当前体态微调模板（含当前体格和体态数值）' : '中立隐私模板（通用示例体格，中立曲度）',
    '请按我的描述调整静态模型。只输出一个合法 JSON 对象，可给完整档案，也可只给需要变动的局部补丁。数值为调整后的绝对值，不能写单位、注释或增量。不要加入身份、影像或诊断信息。',
    '左右均以本人为准，+X 身体左侧，+Y 向上，+Z 向前。局部旋转四元数按 X · Z · Y 相乘，父段在左。deg 为度，mm 为毫米，cm 为厘米，kg 为千克。',
    '脊柱使用 cervical.C1–C7、thoracic.T1–T12、lumbar.L1–L5 的节段对象。flexion_deg 正值前屈，lateral_bend_deg 正值向本人右侧弯、负值向左，axial_rot_deg 正值向左转。',
    'face_and_jaw 中 cranial_pitch_deg 正值低头，cranial_roll_deg 与 mandible_roll_deg 正值右倾，cranial_yaw_deg 与 mandible_yaw_deg 正值左转。head_forward_shift_mm 正值头前引。mandible_shift_x_mm 负值偏右、正值偏左，mandible_shift_z_mm 正值前移，jaw_open_deg 正值张口。',
    'pelvis 中 anterior_tilt_deg 正值前倾，lateral_tilt_deg 正值左高右低，axial_rot_deg 正值左转，lateral_shift_mm 正值向左。',
    'shoulders 和 lower_limbs 用 left 或 right。elevation_mm 正值耸肩上提、负值溜肩下沉。protraction_mm 正值前伸，abduction_deg 正值外展，internal_rot_deg 正值内旋，elbow_flex_deg 正值屈肘。winging_deg 正值增加模型翼状角。',
    'hip_flex_deg 正值屈髋，hip_add_deg 正值内收，hip_rot_deg 正值内旋，knee_varus_deg 正值内翻（O 型腿）、负值外翻，knee_flex_deg 正值屈膝，ankle_eversion_deg 正值外翻，leg_length_diff_mm 正值加长该侧。',
    '关节 ROM 与档案范围如下。头部转向建议在 ±25° 内。翼状角与腿长差为输入保护值。面部外观量仅记录，体格参数不会按比例重塑整个网格。',
    ...ranges,
    '以下 ROM 约束各段相对中立曲度的偏移总和，不能逐椎叠加上限。单节偏移扣除按权重分配的整段活动量后，残差绝对值不得超过整段上下限差。屈曲中立值按节号递增排列，侧弯与轴旋中立值均为零。',
    ...curves,
    ...Object.keys(spine).map(group=>group+' 中立屈曲 '+[...sections.get(group).keys()].map(k=>reference[group][k].flexion_deg).join('，')),
    '以下是参考档案。请沿用相同的键和层级。',
    '\x60\x60\x60json',JSON.stringify({meta:{display_name:'体态方案'},...pose},null,2),'\x60\x60\x60'
  ].join('\n')
}
