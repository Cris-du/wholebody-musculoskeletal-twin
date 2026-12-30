import * as THREE from 'three'

// Preserve the rigid transforms and per-bone hit ranges. One index buffer per segment,
// two small alternate hand poses so switching modes never retains a second skeleton.
export function batchBones(list,group) {
  const buckets=new Map()
  const material=new THREE.MeshLambertMaterial({vertexColors:true,side:THREE.DoubleSide})
  for (const obj of list) {
    const {seg,ulna}=obj.userData
    const key=ulna?seg.replace('forearm_','ulna_'):seg
    if(!buckets.has(key))buckets.set(key,[])
    buckets.get(key).push(obj)
  }
  const stats={bones:list.length,vertices:0,triangles:0}
  for(const [seg,items] of buckets) {
    const vertices=items.reduce((n,m)=>n+m.geometry.attributes.position.count,0)
    const indices=items.reduce((n,m)=>n+m.geometry.index.count,0)
    stats.vertices+=vertices
    stats.triangles+=indices/3
    const geo=new THREE.BufferGeometry()
    const colors=new Float32Array(vertices*3)
    const idx=new (vertices>65535?Uint32Array:Uint16Array)(indices)
    const ids=[]
    function bake(grip) {
      const positions=new Float32Array(vertices*3), normals=new Float32Array(vertices*3)
      const v=new THREE.Vector3(), matrix=new THREE.Matrix4(), normal=new THREE.Matrix3()
      let total=0,start=0
      for(const obj of items) {
        const {position,quaternion,scale,geometry,userData:u}=obj
        const flex=grip&&u.curled
        matrix.compose(flex?flex.p:position,flex?flex.q:quaternion,scale)
        normal.getNormalMatrix(matrix)
        const invert=matrix.determinant()<0
        const color=new THREE.Color(u.cart?0x73c9dd:0xe5dbca)
        const attr=geometry.attributes
        // The mobile decoder has already restored local positions and unit
        // scale. Most bones only need translation. Keep the grip matrix path.
        if(!flex&&quaternion.w===1&&quaternion.x===0&&quaternion.y===0&&quaternion.z===0&&
           scale.x===1&&scale.y===1&&scale.z===1){
          const p=attr.position.array
          normals.set(attr.normal.array,total*3)
          for(let j=0,k=total*3;j<p.length;j+=3,k+=3){
            positions[k]=p[j]+position.x
            positions[k+1]=p[j+1]+position.y
            positions[k+2]=p[j+2]+position.z
            colors[k]=color.r
            colors[k+1]=color.g
            colors[k+2]=color.b
          }
        }else for(let j=0;j<attr.position.count;j++) {
          const offset=(total+j)*3
          v.fromBufferAttribute(attr.position,j).applyMatrix4(matrix).toArray(positions,offset)
          v.fromBufferAttribute(attr.normal,j).applyNormalMatrix(normal).toArray(normals,offset)
          color.toArray(colors,offset)
        }
        if(!grip) {
          const src=geometry.index.array
          ids.push(u.boneId)
          geo.addGroup(start,src.length,ids.length-1)
          for(let j=0;j<src.length;j+=3) {
            idx[start++]=total+src[j]
            idx[start++]=total+src[j+(invert?2:1)]
            idx[start++]=total+src[j+(invert?1:2)]
          }
        }
        total+=attr.position.count
      }
      return {positions,normals}
    }
    const rest=bake(false)
    const hand=items.some(o=>o.userData.curled)
    geo.setAttribute('position',new THREE.BufferAttribute(rest.positions,3))
    geo.setAttribute('normal',new THREE.BufferAttribute(rest.normals,3))
    geo.setAttribute('color',new THREE.BufferAttribute(colors,3))
    geo.setIndex(new THREE.BufferAttribute(idx,1))
    const mesh=new THREE.Mesh(geo,material)
    mesh.userData={seg,ids,grip:false,poses:hand?[{positions:rest.positions.slice(),normals:rest.normals.slice()},bake(true)]:null}
    group.add(mesh)
  }
  for(const mesh of list){mesh.geometry.dispose();mesh.material.dispose()}
  return stats
}
export function moveBones(group,deltas,grip){
  for(const mesh of group.children){
    const u=mesh.userData
    const d=deltas[u.seg]||deltas.pelvis
    mesh.quaternion.copy(d.dq)
    mesh.position.fromArray(d.p0).applyQuaternion(d.dq).negate()
    mesh.position.x+=d.p1[0]
    mesh.position.y+=d.p1[1]
    mesh.position.z+=d.p1[2]
    if(u.poses&&u.grip!==grip){
      u.grip=grip
      const {positions,normals}=u.poses[Number(grip)]
      const a=mesh.geometry.attributes
      a.position.array.set(positions)
      a.normal.array.set(normals)
      a.position.needsUpdate=a.normal.needsUpdate=true
      mesh.geometry.computeBoundingSphere()
    }
  }
}

export function release(group){
  if(!group)return
  group.removeFromParent()
  const mats=new Set(),geos=new Set()
  group.traverse(o=>{
    if(o.geometry)geos.add(o.geometry)
    if(o.material)for(const m of [o.material].flat())mats.add(m)
    o.userData={}
  })
  // Isolate disposal listeners so one damaged resource cannot strand its siblings.
  let failed=0
  function dispose(resource){
    try{resource?.dispose()}catch{failed++}
  }
  try{
    for(const g of geos)dispose(g)
    for(const m of mats){dispose(m.map);dispose(m)}
  }finally{group.clear()}
  return {geometries:geos.size,materials:mats.size,failed}
}
