import './mobile.css'
import {assetReader} from './asset_cache.js'
import {loadDecoder} from './model.js'
import {layout,icon,layers} from './layout.js'
import {stage} from './stage.js'
import {isMuscleSample} from './rig.js'
import {boneLabel} from './edit.js'
import {previewPose,aiTemplate,exportPoseJSON,MAX_POSE_SIZE} from './pose_json_io.js'

const fmt=n=>(Math.abs(n)<.0001?'0':+n.toFixed(2)).toString()
const pct=n=>(n>.005?'+':'')+fmt(n)+'%'
const titles={layers:'解剖分层',muscles:'肌群检索',exercise:'标准动作',json:'JSON 工作台',settings:'设置',monitor:'性能采样',manual:'手动复制'}
const presets={all:[true,true,true],peel:[false,true,true],inner:[false,false,true],bones:[false,false,false]}

export function mount({root,signal,copyText}){
  root.innerHTML=layout
  const $=id=>root.querySelector('#'+id)
  const all=q=>[...root.querySelectorAll(q)]
  const on=(id,fn)=>$(id).onclick=fn
  const many=(attr,fn)=>all('[data-'+attr+']').forEach(b=>b.onclick=()=>fn(b.dataset[attr]))
  function toggle(el,value){
    el.classList.toggle('on',!!value)
    el.setAttribute('aria-pressed',String(!!value))
  }
  const mark=(attr,key)=>all('[data-'+attr+']').forEach(b=>toggle(b,b.dataset[attr]===String(key)))
  const state={gender:'male',appMode:'static',colorMode:'length',activeRegion:'all',selectedMuscleId:null,
    isolatedMuscleId:null,hiddenMuscles:new Set(),layerVisibility:{superficial:true,mid:true,deep:true,fascia:false},
    muscleOpacity:1,boneMode:false,bones:true,spine:false,lr:false,phase:0,playing:false,speed:.5,exercise:null,
    brightness:1.12,ratio:1.75}
  const cache=new Map()
  let data,engine,panel=null,index=null,rank='short',maxRows=25,preview=null,replace=false,clamp=true
  let timer,genderOp,exerciseOp,wanted='',loadingId='',savedColor='length',fileVersion=0
  let lastStats=0,view='full',previousUi=''
  const tray=new ResizeObserver(resize)
  tray.observe($('tray'))
  window.addEventListener('resize',resize,{signal})
  function resize(){
    if(signal.aborted)return
    const el=$('tray')
    const wide=matchMedia('(orientation:landscape) and (max-height:600px)').matches
    root.classList.toggle('hasTray',!!el.clientHeight)
    root.style.setProperty('--raised',(wide||!el.clientHeight?0:el.clientHeight+5)+'px')
    root.style.setProperty('--offset',(wide&&el.clientHeight?el.clientWidth+5:0)+'px')
    engine?.resize()
  }
  function flash(text){
    if(signal.aborted)return
    $('message').textContent=text
    $('message').hidden=false
    clearTimeout(timer)
    timer=setTimeout(()=>{if(!signal.aborted)$('message').hidden=true},2000)
  }
  function error(message){
    if(signal.aborted)return
    $('loading').hidden=true
    $('failure').hidden=false
    $('failure').querySelector('p').textContent=message
  }
  function operation(old){
    old?.abort()
    const controller=new AbortController()
    const cancel=()=>controller.abort()
    signal.addEventListener('abort',cancel,{once:true})
    controller.signal.addEventListener('abort',()=>signal.removeEventListener('abort',cancel),{once:true})
    return controller
  }
  const get=assetReader(signal)
  let catalogue,decoder,fade,showing
  function progress(op,label){
    clearTimeout(fade)
    const pill=$('loading')
    showing=op
    pill.hidden=false
    pill.classList.remove('done')
    pill.classList.add('pending')
    $('loadLabel').textContent=label
    $('loadValue').textContent=''
    pill.setAttribute('aria-label',label)
    pill.removeAttribute('aria-valuenow')
    pill.style.setProperty('--fill',0)
    op.signal.addEventListener('abort',()=>{
      if(!signal.aborted&&showing===op)pill.hidden=true
    },{once:true})
    return (loaded,total,hit)=>{
      if(op.signal.aborted||signal.aborted||op!==showing)return
      const fraction=total?Math.min(1,loaded/total):0
      const percent=Math.floor(100*fraction)
      pill.classList.toggle('pending',!total)
      pill.style.setProperty('--fill',fraction)
      if(total)pill.setAttribute('aria-valuenow',percent)
      $('loadValue').textContent=hit?'已缓存':total?percent+'%':Math.ceil(loaded/1024)+' KB'
    }
  }
  function complete(op){
    if(op!==showing||signal.aborted)return
    const pill=$('loading')
    pill.classList.add('done')
    fade=setTimeout(()=>{if(!signal.aborted&&showing===op)pill.hidden=true},260)
  }
  async function switchGender(gender){
    if(signal.aborted||(wanted===gender&&$('failure').hidden))return
    wanted=gender
    for(const g of ['male','female'])toggle($(g),g===gender)
    const op=genderOp=operation(genderOp)
    const valid=()=>!signal.aborted&&!op.signal.aborted&&op===genderOp
    try{
      if(engine){staticMode();engine.drop()}
      root.dataset.phase='loading'
      state.boneMode=false
      toggle($('bone'),false)
      $('editor').hidden=true
      $('bone').disabled=true
      $('failure').hidden=true
      const label=gender==='male'?'男模':'女模'
      const bones=progress(op,label+'骨骼')
      // One neutral catalogue per page, shared across quick switches.
      catalogue??=get('data/twin_mobile.json')
      decoder??=loadDecoder()
      const musclePath='models/'+gender+'_muscles.glb'
      // On switches overlap the cache read with bone decoding. Never prefetch
      // the muscle layer over the network before a skeleton has been submitted.
      const warm=engine?get(musclePath,op,null,true).catch(()=>null):null
      const [db,codec,buffer]=await Promise.all([catalogue,decoder,get('models/'+gender+'_bones.glb',op,bones)])
      if(!valid())return
      data=db
      engine??=stage($('canvas'),data,state,signal,{changed,drawn,select,loss,free:()=>{view='';mark('view',view)}})
      view='full'
      mark('view',view)
      $('modeLabel').textContent='骨架预览'
      $('caption').textContent='317 块骨骼 · 可旋转缩放'
      engine.installBones(gender,buffer,codec)
      const muscles=progress(op,label+'肌肉')
      let bytes=await warm
      if(!valid())return
      if(bytes)muscles(bytes.byteLength,bytes.byteLength,true)
      else bytes=await get(musclePath,op,muscles)
      if(!valid())return
      engine.installMuscles(bytes,codec)
      complete(op)
    }catch{
      if(!valid())return
      op.abort()
      try{engine?.drop()}finally{error('无法载入模型，请检查网络和 WebGL2 后重试。')}
    }
  }
  function loss(lost){
    if(signal.aborted)return
    if(lost)error('图形上下文已暂停。正在等待系统恢复，也可轻点重载。')
    else{$('failure').hidden=true;flash('图形已恢复')}
  }
  on('retry',()=>location.reload())
  for(const gender of ['male','female'])on(gender,()=>switchGender(gender))
  function show(next){
    if(signal.aborted)return
    panel=next
    for(const id of Object.keys(titles))$(id).hidden=id!==panel
    $('drawer').hidden=!next
    $('title').textContent=titles[panel]||''
    $('scroll').scrollTop=0
    mark('tab',panel)
    toggle($('more'),['settings','monitor'].includes(next))
    $('adjust').hidden=!!panel||!state.selectedMuscleId
    $('player').hidden=!!panel||!!state.selectedMuscleId||!state.exercise
    $('editor').hidden=!!panel||!engine?.ready||state.appMode!=='static'
    if(next==='layers')layerUI()
    if(next==='muscles')list()
    if(next==='exercise')manifest()
    if(next==='json')previewText()
    if(next==='monitor')report()
    resize()
  }
  many('tab',next=>{
    if(!engine?.ready)return
    if(next==='exercise'&&state.appMode==='static')motion()
    else show(panel===next?null:next)
  })
  on('more',()=>show(panel==='settings'?null:'settings'))
  on('fold',()=>show(null))
  on('theme',()=>{
    const html=document.documentElement
    const dark=html.dataset.theme!=='dark'
    html.dataset.theme=dark?'dark':'light'
    $('theme').textContent=dark?'切换亮色':'切换深色'
    document.querySelector('meta[name="theme-color"]').content=dark?'#111821':'#f4f7fa'
    engine?.request(true)
  })
  $('brightness').oninput=e=>{state.brightness=+e.target.value/100;engine?.request()}
  many('ratio',value=>{state.ratio=+value;mark('ratio',value);engine?.resize()})
  on('stats',()=>show('monitor'))
  on('restart',()=>{engine?.resetStats();report();flash('已重置帧率和堆采样')})
  on('compare',()=>{lastStats=-Infinity;engine?.compare()})
  const snapshot=deep=>({...engine?.metrics(deep),lru:[...cache.keys()]})
  function report(){
    if(!engine)return
    const m=snapshot(false)
    const mb=n=>(n/1e6).toFixed(2)+' MB'
    $('readings').textContent=[
      `已提交 ${m.submitted} 帧　·　DPR ${m.ratio}　·　绘制 ${m.calls} 次`,
      `几何 ${m.memory.geometries}　材质 ${m.materials}　纹理 ${m.memory.textures}`,
      `几何数组 ${mb(m.arrayBytes)}　帧缓冲基数 ${mb(m.framebufferBaseBytes)}`,
      'JS 堆峰值 '+(m.heapPeak?mb(m.heapPeak):'浏览器未提供'),
      ...Object.entries(m.fps).map(([k,v])=>({rotate:'旋转',muscle:'调肌',bone:'拖骨',exercise:'动作'}[k]||k)+'　'+v.fps+' FPS · '+v.frames+' 个间隔'),
      m.comparison?'同视角合批 '+m.comparison.before+' → '+m.comparison.after+' 次':''
    ].join('\n')
  }
  on('copyStats',()=>copy(JSON.stringify(snapshot(true),null,2)))
  function changed(){
    if(!engine?.ready)return
    const staticView=state.appMode==='static'
    const edit=engine.edit
    const id=state.selectedMuscleId
    const key=[state.appMode,state.exercise?.id,state.speed,state.colorMode,state.playing,panel].join('/')
    if(state.playing&&!id&&previousUi===key)return
    previousUi=key
    $('undo').disabled=!edit.canUndo
    $('editor').hidden=!staticView||!!panel
    $('bone').disabled=!staticView
    toggle($('bone'),state.boneMode)
    toggle($('static'),staticView)
    toggle($('motion'),!staticView)
    $('modeLabel').textContent=state.boneMode?boneLabel(edit.bone?.seg)||'拖动骨骼':
      staticView?(edit.canUndo?'自定义体态':'标准中立位'):state.exercise?.name||'选择动作'
    $('caption').textContent=state.boneMode?(edit.bone?.limit||'拖空白旋转视角'):
      staticView?'317 骨骼 · 669 肌肉及附属':'标准动作 · '+state.speed+'×'
    $('legend').dataset.color=state.colorMode
    ;[$('low').textContent,$('high').textContent]=state.colorMode==='length'?['缩短','拉长']:state.colorMode==='active'?['激活','静息']:['高张','低张']
    if(id){
      const ref=edit.current.engine.byId.get(id)
      const n=engine.pose.muscles[id].delta_pct
      $('muscleName').textContent=ref.meta.name_zh
      $('reading').textContent='ΔL '+pct(n)
      const adjustable=staticView&&ref.active&&ref.axes.length>0
      $('lengthControls').hidden=!adjustable
      $('clearMuscle').disabled=!adjustable
      $('solo').textContent=state.isolatedMuscleId?'退出单显':'单独显示'
      $('length').min=Math.min(n,ref.min)
      $('length').max=Math.max(n,ref.max)
      if(!$('length').matches(':active'))$('length').value=n
      $('limit').textContent=!staticView?'动作观察中，回静态可编辑':!adjustable?'本结构无可独立调节的跨骨段锚点':
        edit.current.blocked?.id===id?edit.current.blocked.text:''
    }
    if(panel==='muscles'&&!state.playing)list()
    if(panel==='json'&&!state.playing)previewText()
  }
  function drawn(){
    const phase=engine.ready?'full':'skeleton'
    if(root.dataset.phase!==phase)root.dataset.phase=phase
    if(state.exercise){
      $('phase').value=state.phase*1000
      $('percent').textContent=Math.round(state.phase*100)+'%'
    }
    if(panel==='monitor'&&performance.now()-lastStats>400){report();lastStats=performance.now()}
    if(state.lr){
      const side=engine.side()
      $('lr').style.flexDirection=side>=0?'row':'row-reverse'
      $('lr').style.opacity=Math.abs(side)
    }
  }
  many('view',key=>{
    if(!engine?.ready)return
    engine.aim(key)
    view=key
    mark('view',view)
  })
  function select(id){
    if(!engine?.ready)return
    state.selectedMuscleId=id
    if(id)state.boneMode=false
    show(null)
    engine.request(true)
  }
  on('close',()=>select(null))
  on('bone',()=>{
    if(!engine?.ready)return
    state.boneMode=!state.boneMode
    if(state.boneMode)state.bones=true
    select(null)
  })
  function adjust(goal){
    const id=state.selectedMuscleId
    if(!id||state.appMode!=='static')return
    state.colorMode='length'
    engine.adjustment(()=>engine.edit.adjustTarget(id,goal))
  }
  on('minus',()=>adjust(engine.edit.current.engine.at(state.selectedMuscleId)-1))
  on('plus',()=>adjust(engine.edit.current.engine.at(state.selectedMuscleId)+1))
  $('length').onpointerdown=e=>{e.target.setPointerCapture(e.pointerId);engine.beginSlider()}
  $('length').oninput=e=>adjust(+e.target.value)
  $('length').onlostpointercapture=()=>engine?.finishSlider()
  $('length').onchange=()=>engine.finishSlider()
  on('clearMuscle',()=>{engine.edit.reset(state.selectedMuscleId);engine.request(true)})
  on('hide',()=>{
    state.hiddenMuscles.add(state.selectedMuscleId)
    state.isolatedMuscleId=null
    select(null)
    flash('已隐藏，可在分层面板恢复')
  })
  on('solo',()=>{
    state.isolatedMuscleId=state.isolatedMuscleId?null:state.selectedMuscleId
    engine.request(true)
  })
  function undo(){
    if(engine?.ready&&state.appMode==='static'&&engine.edit.canUndo){
      engine.edit.undo()
      engine.request(true)
      flash('已撤销')
    }
  }
  on('undo',undo)
  window.addEventListener('keydown',e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'&&!e.target.matches('textarea,input')){
      e.preventDefault()
      undo()
    }
  },{signal})
  on('reset',()=>{if(!engine?.ready)return;engine.edit.apply();state.colorMode='length';engine.request(true)})
  function layerUI(){
    const v=state.layerVisibility
    for(const b of all('[data-layer]')){
      const key=b.dataset.layer
      toggle(b,v[key]??state[key])
    }
    mark('preset',Object.keys(presets).find(k=>presets[k].every((x,i)=>x===v[Object.keys(v)[i]])&&!v.fascia))
    $('opacity').value=Math.round(100*state.muscleOpacity)
    $('opacityText').textContent=$('opacity').value+'%'
    $('lr').hidden=!state.lr
    mark('color',state.colorMode)
    root.querySelector('[data-color=active]').disabled=state.appMode!=='exercise'||!state.exercise
    engine.request(true)
  }
  many('preset',key=>{
    const [superficial,mid,deep]=presets[key]
    state.layerVisibility={superficial,mid,deep,fascia:false}
    state.bones=true
    state.muscleOpacity=1
    state.hiddenMuscles.clear()
    state.isolatedMuscleId=state.selectedMuscleId=null
    state.activeRegion=$('region').value='all'
    layerUI()
  })
  many('layer',key=>{
    const bag=key in state.layerVisibility?state.layerVisibility:state
    bag[key]=!bag[key]
    if(!state.bones)state.boneMode=false
    state.isolatedMuscleId=state.selectedMuscleId=null
    layerUI()
  })
  many('color',key=>{state.colorMode=key;layerUI()})
  $('opacity').oninput=e=>{
    state.muscleOpacity=+e.target.value/100
    if(!state.muscleOpacity)state.selectedMuscleId=null
    layerUI()
  }
  on('reveal',()=>{state.hiddenMuscles.clear();state.isolatedMuscleId=null;layerUI();flash('已恢复本层显示')})
  function list(){
    const values=engine.pose.muscles
    const query=$('search').value.trim().toLowerCase()
    const diff=m=>values[m.id].delta_pct
    const pairs=new Map()
    for(const m of data.muscle_catalog)pairs.set(m.group_key+':'+m.side,diff(m))
    const gap=m=>Math.abs(diff(m)-(pairs.get(m.group_key+':'+(m.side==='left'?'right':'left'))??diff(m)))
    const score=m=>rank==='pair'?gap(m):rank==='short'?-diff(m):diff(m)
    const rows=data.muscle_catalog.filter(m=>(state.activeRegion==='all'||m.region===state.activeRegion)&&
      (m.name_zh+' '+m.name_en+' '+m.id).toLowerCase().includes(query))
      .sort((a,b)=>score(b)-score(a))
    const results=$('results')
    results.replaceChildren()
    for(const m of rows.slice(0,maxRows)){
      const b=document.createElement('button'),name=document.createElement('span'),en=document.createElement('small'),v=document.createElement('b')
      name.textContent=m.name_zh+' · '+layers[m.layer]
      en.textContent=m.name_en
      name.append(en)
      v.textContent=pct(rank==='pair'?gap(m):diff(m))
      b.append(name,v)
      b.dataset.muscle=m.id
      b.onclick=()=>{
        state.hiddenMuscles.delete(m.id)
        state.isolatedMuscleId=null
        state.layerVisibility[m.layer]=true
        if(!state.muscleOpacity)state.muscleOpacity=1
        select(m.id)
      }
      results.append(b)
    }
    if(!rows.length)results.textContent='没有匹配的结构'
    $('next').hidden=maxRows>=rows.length
  }
  many('rank',k=>{rank=k;maxRows=25;mark('rank',k);list()})
  mark('rank',rank)
  $('search').oninput=()=>{maxRows=25;list()}
  $('region').onchange=e=>{
    state.activeRegion=e.target.value
    state.selectedMuscleId=state.isolatedMuscleId=null
    maxRows=25
    list()
    engine.request(true)
  }
  on('next',()=>{maxRows+=25;list()})
  function cards(){
    if(!index)return
    $('cards').replaceChildren()
    for(const row of index.exercises){
      const button=document.createElement('button'),label=document.createElement('small')
      button.dataset.ex=row.id
      button.textContent=row.name
      toggle(button,state.exercise?.id===row.id)
      label.textContent=loadingId===row.id?'下载中…':cache.has(row.id)?'已缓存':'按需加载 · '+(row.bytes/1e6).toFixed(2)+' MB'
      button.append(label)
      button.onclick=()=>loadExercise(row)
      $('cards').append(button)
    }
  }
  async function manifest(){
    if(index!==null){cards();return}
    $('cards').textContent='正在读取动作目录…'
    const op=exerciseOp=operation(exerciseOp)
    try{
      const doc=await get('data/exercises_manifest.json',op,progress(op,'动作目录'))
      complete(op)
      if(op.signal.aborted)return
      index=doc
      cards()
    }catch{complete(op);if(!op.signal.aborted)$('cards').textContent='目录读取失败，请重新打开'}
  }
  function playback(playing){
    state.playing=!!playing
    $('play').innerHTML=icon(playing?'pause':'play')
    $('play').setAttribute('aria-label',playing?'暂停':'播放')
    engine?.request(true)
  }
  function staticMode(){
    exerciseOp?.abort()
    loadingId=''
    if(state.appMode!=='static')state.colorMode=savedColor
    state.appMode='static'
    state.exercise=null
    state.selectedMuscleId=null
    playback(false)
    show(null)
    if(engine?.ready)engine.aim(view||'full')
  }
  function motion(){
    if(!engine?.ready)return
    if(state.appMode==='static')savedColor=state.colorMode
    state.appMode='exercise'
    state.selectedMuscleId=null
    state.boneMode=false
    engine.request(true)
    show('exercise')
  }
  const corruptClip='动作分片数据异常'
  function readExercise(row,doc){
    const ideal=doc?.modes?.ideal
    const invalid=()=>{throw new Error(corruptClip)}
    if(!ideal||Object.keys(doc.modes).length!==1||doc.id!==row.id||doc.name!==row.name||
       !Number.isFinite(doc.duration_s)||doc.duration_s<=0||doc.duration_s!==row.duration_s)invalid()
    const vector=(v,n)=>Array.isArray(v)&&v.length===n&&v.every(Number.isFinite)
    function slim(gender){
      const frames=ideal[gender+'_frames']
      const keys=Object.keys(data.genders[gender].states.neutral.bone_deltas)
      if(!Array.isArray(frames)||frames.length<2)invalid()
      // Each gender has its own frame-zero schema, indexed by muscle ID.
      const first=frames[0]?.muscles
      return frames.map(frame=>{
        const {diag,bone_deltas,muscles}=frame||{}
        const gear=diag?.equipment
        if(!gear||'fitness_'+gear.type!==row.id||!vector(gear.center,3)||
           !Number.isFinite(gear.half_grip)||!Number.isFinite(gear.bench_y)||
           !bone_deltas||Object.keys(bone_deltas).length!==keys.length||
           !muscles||Object.keys(muscles).length!==data.muscle_catalog.length)invalid()
        for(const k of keys){
          const d=bone_deltas[k]
          if(!d||!vector(d.p0,3)||!vector(d.p1,3)||!vector(d.dq,4))invalid()
        }
        for(const {id} of data.muscle_catalog){
          const v=muscles[id],base=first[id]
          if(!isMuscleSample(v)||v.length!==base.length||v[3]!==base[3]||v[8]!==base[8])invalid()
        }
        return {diag,bone_deltas,muscles}
      })
    }
    return {id:row.id,name:doc.name,duration_s:doc.duration_s,
      modes:{ideal:{male_frames:slim('male'),female_frames:slim('female')}}}
  }
  async function loadExercise(row){
    const op=exerciseOp=operation(exerciseOp)
    // Keep the current clip and its play/pause state until its replacement commits.
    loadingId=row.id
    cards()
    try{
      if(op.signal.aborted)return
      const id=row.id
      let ex=cache.get(id)
      if(!ex){
        ex=readExercise(row,await get('data/'+row.file,op,progress(op,row.name)))
        complete(op)
      }
      if(signal.aborted||op.signal.aborted||exerciseOp!==op||state.appMode!=='exercise')return
      // No await or mutation of the existing LRU until this successful commit.
      if(cache.has(id))cache.delete(id)
      else if(cache.size>=2)cache.delete(cache.keys().next().value)
      cache.set(id,ex)
      state.exercise=ex
      state.phase=0
      state.colorMode='active'
      state.selectedMuscleId=state.isolatedMuscleId=null
      state.activeRegion=$('region').value='all'
      if(!state.muscleOpacity)state.muscleOpacity=1
      $('exerciseName').textContent=row.name
      loadingId=''
      cards()
      show(null)
      playback(true)
      requestAnimationFrame(()=>{if(!op.signal.aborted&&state.exercise===ex){
        engine.aim('full')
        view='full'
        mark('view',view)
      }})
    }catch(e){
      if(op.signal.aborted)return
      loadingId=''
      cards()
      complete(op)
      const failed='动作下载失败，请重试'
      flash(e?.message===corruptClip?[corruptClip,failed].join(' · '):failed)
    }
  }
  on('motion',motion)
  on('static',staticMode)
  on('play',()=>playback(!state.playing))
  mark('speed',state.speed)
  many('speed',speed=>{state.speed=+speed;mark('speed',speed);engine.request(true)})
  $('phase').oninput=e=>{state.phase=+e.target.value/1000;playback(false)}
  const neutral=()=>data.profile_params.neutral
  function previewText(){
    const text=$('input').value
    const el=$('preview')
    el.replaceChildren()
    preview=text?previewPose(text,engine.edit.current.engine.profile,neutral(),{replace,clamp}):null
    $('apply').disabled=!preview?.canApply
    if(!text){el.textContent='粘贴后预览中文变更。替换时缺省字段回到标准中立位。';return}
    if(preview.error){el.textContent=preview.error;return}
    const b=document.createElement('b')
    b.textContent=`变更 ${preview.changes.length} 项　·　夹紧 ${preview.clips.length} 项`
    const line=r=>r.label+'　'+fmt(r.from)+' → '+fmt(r.to)+r.unit
    el.append(b,[...preview.changes.map(line),...preview.clips.map(r=>'限位 · '+line(r)),...preview.warnings].join('\n'))
  }
  $('input').oninput=()=>{fileVersion++;previewText()}
  for(const id of ['overlay','replace'])on(id,()=>{
    replace=id==='replace'
    toggle($('overlay'),!replace)
    toggle($('replace'),replace)
    previewText()
  })
  on('clamp',()=>{clamp=!clamp;toggle($('clamp'),clamp);previewText()})
  on('clearText',()=>{fileVersion++;$('input').value='';previewText()})
  on('fileButton',()=>$('file').click())
  $('file').onchange=async e=>{
    const file=e.target.files[0]
    e.target.value=''
    if(!file)return
    const seq=++fileVersion
    if(file.size>MAX_POSE_SIZE){flash('文件超过 1 MiB');return}
    try{
      const text=await file.text()
      if(seq!==fileVersion||signal.aborted)return
      $('input').value=text
      previewText()
    }catch{flash('无法读取文件')}
  }
  on('apply',()=>{
    previewText()
    if(!preview?.canApply)return
    const profile=preview.profile
    staticMode()
    engine.edit.apply(profile)
    state.colorMode='length'
    engine.request(true)
    flash('已应用，可撤销')
  })
  async function copy(text){
    const ok=await copyText(text)
    if(signal.aborted)return
    if(ok)flash('已复制')
    else{show('manual');$('copyArea').value=text;$('copyArea').select()}
  }
  on('template',()=>copy(aiTemplate(neutral())))
  const copyPose=()=>{if(engine?.ready)copy(exportPoseJSON(engine.edit.current.engine.profile,neutral(),'手机体态方案',state.gender))}
  on('export',copyPose)
  on('jsonOut',copyPose)
  switchGender('male')
  return {
    pause(){engine?.pause()},
    resume(){engine?.resume()},
    dispose(){
      try{
        clearTimeout(timer)
        clearTimeout(fade)
        try{tray.disconnect()}finally{engine?.dispose()}
      }finally{
        cache.clear()
        data=index=state.exercise=preview=catalogue=decoder=null
        engine=null
      }
    }
  }
}
