import * as THREE from 'three'
import {decodeModel} from './model.js'
import {createRigTools,skinChanged} from './rig.js'
import {release} from './batch.js'
import {editor,boneLabel} from './edit.js'

export function stage(canvas,data,state,signal,hooks){
  const renderer=new THREE.WebGLRenderer({canvas,alpha:true,antialias:true,powerPreference:'default'})
  renderer.shadowMap.enabled=false
  renderer.toneMapping=THREE.ACESFilmicToneMapping
  renderer.setClearColor(0,0)
  const scene=new THREE.Scene(),camera=new THREE.PerspectiveCamera(35,1,.018,20)
  const target=new THREE.Vector3(),ray=new THREE.Raycaster()
  const tools=createRigTools(data,camera)
  scene.add(tools.equipGroup,new THREE.HemisphereLight(0xf1f5ff,0x625e5b,1.19))
  for(const [x,y,z,power] of [[0,2,3,1.25],[-2,1.6,2,.75],[2,1.6,2,.75],[0,1.6,-3,1.4]]){
    const lamp=new THREE.DirectionalLight(0xfffaf5,power)
    lamp.position.set(x,y,z)
    scene.add(lamp)
  }
  const poses={},pointers=new Map(),times={}
  let rig=null,edit=null,pose=null,background=document.hidden,lost=false,disposed=false
  let frame=0,dirty=false,move='',pending=null,press=null,started=0,submitted=0
  let lastRelease=null,updates={},comparison=null,comparisonDue=false,heapPeak=0
  const stopped=()=>background||lost||disposed||signal.aborted||!rig
  function resize(){
    if(disposed)return
    const w=canvas.clientWidth,h=canvas.clientHeight
    if(!w||!h)return
    renderer.setPixelRatio(Math.min(devicePixelRatio,state.ratio))
    renderer.setSize(w,h,false)
    camera.aspect=w/h
    // Leave air above the scalp when a portrait sheet reduces the stage.
    camera.zoom=matchMedia("(orientation:landscape)").matches?1:Math.max(.57,Math.min(1,(h-122)/h*1.21))
    camera.updateProjectionMatrix()
    request()
  }
  const observer=new ResizeObserver(resize)
  observer.observe(canvas)
  resize()
  function aim(key='full'){
    if(!rig)return
    const {pos,target:point}=tools.getCamPreset(key,rig.gender,state.appMode,pose)
    target.fromArray(point)
    camera.position.fromArray(pos)
    if(['full','back'].includes(key)&&state.appMode==='static'){
      const s=rig.gender==='female'?.936:1
      camera.position.set(0,.95*s,(key==='full'?1:-1)*3.4*s)
      target.set(0,.86*s,0)
    }
    if(state.appMode==='exercise'&&key==='full'){
      camera.position.sub(target).applyAxisAngle(new THREE.Vector3(0,1,0),.65).multiplyScalar(1.03).add(target)
    }
    camera.lookAt(target)
    request()
  }
  function cancel(){
    cancelAnimationFrame(frame)
    frame=0
    started=0
    for(const slot of Object.values(times))slot.last=0
    pending=press=null
    pointers.clear()
    move=''
    edit?.finish()
  }
  function releaseRig(item){
    if(!item)return
    const before={...renderer.info.memory}
    try{
      const freed=release(item.root)
      lastRelease={old:item.gender,before,freed,after:{...renderer.info.memory}}
    }finally{
      item.muscleMap=item.lastDeltas=null
      renderer.renderLists.dispose()
    }
  }
  function drop(){
    const previous=rig
    try{
      cancel()
      const profile=edit?.current?.engine?.profile
      if(!disposed&&previous&&profile)poses[previous.gender]=structuredClone(profile)
    }catch{
      // A failed edit snapshot must never prevent resource teardown.
    }finally{
      rig=edit=pose=null
      updates={}
      dirty=comparisonDue=false
      tools.equipGroup.visible=false
      releaseRig(previous)
    }
  }
  function installBones(gender,buffer,decoder){
    const bones=decodeModel(buffer,decoder,317)
    let candidate
    try{
      candidate=tools.bindBones(gender,bones)
      if(candidate.stats.bones!==317)throw new Error('骨骼件数异常')
      edit=editor(data,gender,poses[gender])
      scene.add(candidate.root)
      rig=candidate
      Object.assign(canvas.dataset, {gender, bones: rig.stats.bones, muscles: 0})
      candidate=null
      state.gender=gender
      update()
      aim()
      // Submit once now, including on hot-cache switches. The incoming muscle
      // layer must not replace the camera or reset an active gesture.
      drawNow()
    }finally{
      releaseRig(candidate)
      bones.scene.clear() // batchBones has disposed the source primitives
    }
  }
  function drawNow(){
    if(!stopped()){
      cancelAnimationFrame(frame)
      tick(performance.now())
    }
  }
  function installMuscles(buffer,decoder){
    const muscles=decodeModel(buffer,decoder,669)
    try{
      tools.attachMuscles(rig,muscles)
      if(rig.stats.muscles!==669)throw new Error('肌肉件数异常')
      canvas.dataset.muscles=rig.stats.muscles
      update()
      drawNow()
    }catch(e){
      if(!muscles.scene.parent)release(muscles.scene)
      throw e
    }
  }
  function update(){
    if(!rig)return
    pose=state.appMode==='exercise'&&state.exercise
      ?tools.interpolate(state.exercise,rig.gender,state.phase)
      :edit.customState()
    const settings=state.exercise?state:{...state,appMode:'static',bones:!rig.stats.muscles||state.bones}
    updates=tools.apply(rig,pose,settings,!!move||state.playing)
    dirty=false
    hooks.changed()
  }
  function request(change=false){
    dirty=dirty||change
    if(!stopped()&&!frame)frame=requestAnimationFrame(tick)
  }
  function submit(){
    renderer.render(scene,camera)
    submitted++
  }
  function tick(t){
    frame=0
    if(stopped())return
    const op=pending
    pending=null
    op?.()
    if(state.playing&&state.exercise){
      if(started) state.phase=(state.phase+(t-started)*state.speed/(state.exercise.duration_s*1000))%1
      started=t
      dirty=true
    }else started=0
    if(dirty)update()
    renderer.toneMappingExposure=state.brightness
    if(tools.equipGroup.visible)tools.updatePlateOpacity()
    if(comparisonDue){
      // Identical poses/geometry. Turn the 317 original index ranges into 317 real draw calls once.
      comparisonDue=false
      const bones=rig.bonesGroup.children
      for(const b of bones)b.material=b.geometry.groups.map(()=>b.material)
      submit()
      comparison={before:renderer.info.render.calls}
      for(const b of bones)b.material=b.material[0]
    }
    submit()
    if(comparison&&!comparison.after)comparison.after=renderer.info.render.calls
    const kind=state.playing?'exercise':move
    if(kind){
      const slot=times[kind] ||= {frames:0,elapsed:0,last:0}
      if(slot.last){slot.frames++;slot.elapsed+=t-slot.last}
      slot.last=t
    }
    for(const [name,s] of Object.entries(times))if(name!==kind)s.last=0
    heapPeak=Math.max(heapPeak,performance.memory?.usedJSHeapSize||0)
    hooks.drawn()
    if(state.playing)request()
  }
  function raycast(x,y,bone){
    if(!rig)return
    const rect=canvas.getBoundingClientRect()
    camera.updateMatrixWorld()
    rig.root.updateMatrixWorld()
    ray.setFromCamera({x:(x-rect.left)*2/rect.width-1,y:1-(y-rect.top)*2/rect.height},camera)
    if(bone){
      const hits=ray.intersectObjects(rig.bonesGroup.children,false)
      for(const hit of hits){
        const seg=hit.object.userData.seg.replace(/^(hand|ulna)_/,'forearm_').replace('sacrum','pelvis')
        if(boneLabel(seg))return seg
      }
    }else{
      const meshes=Object.values(rig.muscleMap).filter(m=>m.visible)
      return ray.intersectObjects(meshes,false)[0]?.object.userData.muscleId
    }
  }
  const on=(name,fn)=>canvas.addEventListener(name,fn,{signal})
  const point=e=>new THREE.Vector2(e.clientX,e.clientY)
  const axis=(x,y)=>new THREE.Vector3(x,y,0).applyQuaternion(camera.quaternion)
  function zoom(factor){
    const delta=camera.position.clone().sub(target)
    delta.setLength(THREE.MathUtils.clamp(delta.length()*factor,.19,6))
    camera.position.copy(target).add(delta)
  }
  function rotate(dx,dy){
    const spherical=new THREE.Spherical().setFromVector3(camera.position.clone().sub(target))
    spherical.theta-=dx*.012
    spherical.phi=THREE.MathUtils.clamp(spherical.phi-dy*.012,.055,Math.PI-.055)
    camera.position.setFromSpherical(spherical).add(target)
    camera.lookAt(target)
    hooks.free()
  }
  function flush(){
    const op=pending
    pending=null
    op?.()
    move=''
    edit?.finish()
    request(true)
  }
  on('pointerdown',e=>{
    if(stopped()||e.button!==0||pointers.size>=2)return
    canvas.setPointerCapture(e.pointerId)
    const p=point(e)
    pointers.set(e.pointerId,p)
    if(pointers.size===2){
      flush()
      press=null
      return
    }
    press={p,t:performance.now(),moved:false}
    if(state.boneMode&&rig.stats.muscles){
      const seg=raycast(p.x,p.y,true)||raycast(p.x-4,p.y,true)||raycast(p.x+4,p.y,true)
      if(seg)edit.begin(seg,p.x,p.y,camera.quaternion)
    }
  })
  on('pointermove',e=>{
    const old=pointers.get(e.pointerId)
    if(!old||stopped())return
    const p=point(e),first=!move
    pointers.set(e.pointerId,p)
    if(pointers.size===2){
      const pair=[...pointers.values()].find(pt=>pt!==p)
      const scale=2*camera.position.distanceTo(target)*Math.tan(camera.fov*Math.PI/360)/canvas.clientHeight
      const delta=axis(old.x-p.x,p.y-old.y).multiplyScalar(.5*scale)
      camera.position.add(delta)
      target.add(delta)
      zoom(Math.max(1,pair.distanceTo(old))/Math.max(1,pair.distanceTo(p)))
      move='rotate'
      hooks.free()
    }else if(press){
      if(!press.moved&&p.distanceTo(press.p)<4)return
      press.moved=true
      if(edit.dragging){
        move='bone'
        pending=()=>edit.dragTo(p)
      }else{
        rotate(p.x-old.x,p.y-old.y)
        move='rotate'
      }
    }else return
    request(move==='bone'||first)
  })
  function end(e){
    if(!pointers.delete(e.pointerId))return
    const tap=press&&!press.moved&&performance.now()-press.t<500&&e.type==='pointerup'
    const bone=edit?.dragging
    press=null
    if(move)flush()
    else edit?.finish()
    // A pinch is never a tap or a new bone hit. Continue from the surviving
    // pointer's most recent position, even if the very next move is only 1 px.
    if(pointers.size===1&&!stopped()){
      press={p:pointers.values().next().value,t:performance.now(),moved:true}
      return
    }
    if(tap&&!stopped()&&rig.stats.muscles){
      if(!state.boneMode)hooks.select(raycast(e.clientX,e.clientY,false)||null)
      else if(bone)hooks.changed()
    }
  }
  for(const name of ['pointerup','pointercancel','lostpointercapture'])on(name,end)
  on('wheel',e=>{e.preventDefault();zoom(Math.exp(e.deltaY*.001));request()})
  on('webglcontextlost',e=>{
    e.preventDefault()
    lost=true
    cancel()
    hooks.loss(true)
  })
  on('webglcontextrestored',()=>{
    if(signal.aborted)return
    if(disposed)return
    lost=false
    hooks.loss(false)
    resize()
    request(true)
  })
  function metrics(deep=false){
    const mats=new Set(),buffers=new Set()
    let bytes=0,invalid=0,restBytes=0,singlePass=0,stale=0,warm=0,cool=0
    const stats={...rig?.stats}
    let geometryCheck=2166136261
    function sample(attr){
      const bits=new Uint32Array(attr.array.buffer,attr.array.byteOffset,attr.array.length)
      for(const n of bits)geometryCheck=Math.imul(geometryCheck^n,16777619)
    }
    const seen=new Set()
    function inspectCache(v){
      if(ArrayBuffer.isView(v)&&!seen.has(v.buffer)){restBytes+=v.byteLength;seen.add(v.buffer)}
    }
    const check=array=>{if(deep)for(const v of array)if(!Number.isFinite(v))invalid++}
    scene.traverse(o=>{
      if(!o.geometry)return
      mats.add(o.material)
      const g=o.geometry,u=o.userData
      check(o.matrixWorld.elements)
      for(const attr of [g.index,...Object.values(g.attributes)]){
        if(!attr)continue
        if(!buffers.has(attr.array.buffer)){buffers.add(attr.array.buffer);bytes+=attr.array.byteLength}
        check(attr.array)
      }
      for(const v of Object.values(u))inspectCache(v)
      for(const p of u.poses||[])for(const v of Object.values(p))inspectCache(v)
      for(const v of Object.values(u.surface||{}))inspectCache(v)
      if(o.visible&&u.muscleId){
        if(deep)sample(g.attributes.position)
        if(o.material.forceSinglePass)singlePass++
        if(u.useDqs&&skinChanged(u,pose.bone_deltas,state.exercise?'exercise':'static'))stale++
        const diff=pose.muscles[u.muscleId].delta_pct
        if(!Number.isFinite(diff))invalid++
        if(diff>.5)cool++
        if(diff<-.5)warm++
      }
    })
    const fps={}
    for(const [k,v] of Object.entries(times))fps[k]={frames:v.frames,elapsed:Math.round(v.elapsed),fps:v.elapsed?+(1000*v.frames/v.elapsed).toFixed(2):0}
    const gl=renderer.getContext()
    return {gender:rig?.gender,...stats,...updates,invalid,stale,singlePass,warm,cool,
      submitted,memory:{...renderer.info.memory},materials:mats.size,calls:renderer.info.render.calls,
      drawnTriangles:renderer.info.render.triangles,geometryCheck:deep?geometryCheck>>>0:null,ratio:renderer.getPixelRatio(),brightness:renderer.toneMappingExposure,
      arrayBytes:bytes,skinAndPoseBytes:restBytes,framebufferBaseBytes:gl.drawingBufferWidth*gl.drawingBufferHeight*8,
      lastRelease,comparison,heapPeak:heapPeak||null,fps,lost,view:camera.position.toArray(),target:target.toArray()}
  }
  return {side:()=>axis(1,0).x,installBones,installMuscles,drop,request,aim,resize,metrics,
    get edit(){return edit},get pose(){return pose},get ready(){return rig?.stats.muscles===669},
    beginSlider(){if(edit){move='muscle';edit.startSlider()}},
    adjustment(fn){if(move==='muscle')pending=fn;else fn();request(true)},
    finishSlider(){if(move==='muscle')flush()},
    compare(){comparisonDue=true;request()},
    resetStats(){for(const k in times)delete times[k];heapPeak=0},
    pause(){background=true;cancel()},
    resume(){if(background){background=false;request(true)}},
    dispose(){
      if(disposed)return
      disposed=true
      try{
        try{observer.disconnect()}finally{drop()}
      }finally{
        try{release(scene)}finally{
          try{renderer.dispose()}finally{renderer.forceContextLoss()}
        }
      }
    }}
}
