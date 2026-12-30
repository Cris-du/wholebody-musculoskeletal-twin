import {BufferAttribute} from 'three'

// Same area weighting, winding and float accumulation order as Three's
// computeVertexNormals, specialized for this build's indexed float triples.
export function smoothNormals(geo){
  const p=geo.attributes.position.array,t=geo.index.array
  let normal=geo.attributes.normal
  if(!normal){
    normal=new BufferAttribute(new Float32Array(p.length),3)
    geo.setAttribute('normal',normal)
  }else normal.array.fill(0)
  const n=normal.array
  for(let i=0;i<t.length;i+=3){
    const a=t[i]*3,b=t[i+1]*3,c=t[i+2]*3
    const x=p[c]-p[b],y=p[c+1]-p[b+1],z=p[c+2]-p[b+2]
    const u=p[a]-p[b],v=p[a+1]-p[b+1],w=p[a+2]-p[b+2]
    const nx=y*w-z*v,ny=z*u-x*w,nz=x*v-y*u
    n[a]+=nx;n[a+1]+=ny;n[a+2]+=nz
    n[b]+=nx;n[b+1]+=ny;n[b+2]+=nz
    n[c]+=nx;n[c+1]+=ny;n[c+2]+=nz
  }
  for(let i=0;i<n.length;i+=3){
    const x=n[i],y=n[i+1],z=n[i+2]
    const s=1/(Math.sqrt(x*x+y*y+z*z)||1)
    n[i]=x*s;n[i+1]=y*s;n[i+2]=z*s
  }
  normal.needsUpdate=true
}
