import {BufferGeometry,BufferAttribute,Mesh,Group,MeshBasicMaterial} from 'three'

// The mobile build contains exactly three Meshopt views (quantized positions, lossless exceptions
// and indexed triangles). Reject other layouts instead of fetching glTF URIs.
export function decodeModel(buffer,decoder,count){
  const fail=()=>{throw new Error('模型格式异常')}
  const view=new DataView(buffer)
  const size=view.getUint32(12,true),base=28+size
  if(view.getUint32(0,true)!==0x46546c67||view.getUint32(4,true)!==2||
    view.getUint32(8,true)!==buffer.byteLength||view.getUint32(16,true)!==0x4e4f534a||
    view.getUint32(base-4,true)!==0x004e4942)fail()
  const doc=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,20,size)))
  const order=doc.scenes[doc.scene].nodes
  if(doc.nodes.length!==count||order.length!==count||doc.meshes.length!==count||
    new Set(order).size!==count||doc.bufferViews.length!==3)fail()
  function unpack(i,mode,stride){
    const v=doc.bufferViews[i],x=v.extensions.EXT_meshopt_compression
    if(x.mode!==mode||x.byteStride!==stride||x.count*stride!==v.byteLength||
      v.byteLength>8*1024*1024||x.buffer!==0)fail()
    const raw=new Uint8Array(v.byteLength)
    decoder.decodeGltfBuffer(raw,x.count,stride,new Uint8Array(buffer,base+x.byteOffset,x.byteLength),mode)
    return raw.buffer
  }
  const xyz=unpack(0,'ATTRIBUTES',8),exact=unpack(1,'ATTRIBUTES',12),index=unpack(2,'TRIANGLES',2)
  const scene=new Group(),temporary=new MeshBasicMaterial()
  for(const i of order){
    const node=doc.nodes[i],mesh=doc.meshes[node.mesh],p=mesh.primitives[0]
    const a=doc.accessors[p.attributes.POSITION],b=doc.accessors[p.indices]
    const floats=a.componentType===5126&&a.bufferView===1
    if((!floats&&(a.componentType!==5122||a.bufferView!==0))||b.componentType!==5123||b.bufferView!==2||
       a.count<=0||b.count<=0||b.count%3||!node.scale.every(Number.isFinite)||
       !node.translation.every(Number.isFinite))fail()
    // Undo the quantization scale (including the mirror sign) exactly once.
    // Never share mutable position, normal or index arrays between paired parts.
    const dst=floats?new Float32Array(exact,a.byteOffset,a.count*3).slice():new Float32Array(a.count*3)
    if(!floats){
      const src=new Int16Array(xyz,a.byteOffset,a.count*4)
      const [x,y,z]=node.scale
      for(let j=0,k=0;j<src.length;j+=4){
        dst[k++]=src[j]*x
        dst[k++]=src[j+1]*y
        dst[k++]=src[j+2]*z
      }
    }
    const geometry=new BufferGeometry()
    geometry.name=mesh.name
    geometry.setAttribute('position',new BufferAttribute(dst,3))
    geometry.setIndex(new BufferAttribute(new Uint16Array(index,b.byteOffset,b.count).slice(),1))
    const obj=new Mesh(geometry,temporary)
    obj.name=node.name
    obj.position.fromArray(node.translation)
    scene.add(obj)
  }
  return {scene}
}

export async function loadDecoder(){
  const url=new URL('./decoders/meshopt_decoder.module.js',document.baseURI)
  const {MeshoptDecoder}=await import(/* @vite-ignore */ url.href)
  await MeshoptDecoder.ready
  return MeshoptDecoder
}
