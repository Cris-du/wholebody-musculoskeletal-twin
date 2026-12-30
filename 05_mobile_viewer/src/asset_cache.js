const VERSION='twin-touch-v18:' + new URL('.', document.baseURI).pathname
const expected=__TWIN_FILES__

export function assetReader(signal){
  let opening
  function current(token){
    if(signal.aborted||token.aborted)throw new DOMException('会话已结束','AbortError')
  }
  async function store(){
    try{
      current(signal)
      const storage=globalThis.caches
      if(!storage)return null
      return await storage.open(VERSION)
    }catch{return null} // unavailable, disabled or storage permission denied
  }
  return async function get(path,op,progress,cacheOnly=false){
    const token=op?.signal||signal
    const info=expected[path]
    if(!Object.hasOwn(expected,path))throw new Error('未知资源')
    current(token)
    const url=new URL('./'+path,document.baseURI).href
    const cache=await (opening??=store())
    current(token)
    async function verify(bytes){
      if(bytes.byteLength!==info.bytes)throw new Error('资源长度异常')
      if(globalThis.crypto?.subtle){
        const digest=new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))
        if(btoa(String.fromCharCode(...digest))!==info.digest)throw new Error('资源版本异常')
      }
      current(token)
      return path.endsWith('.glb')?bytes:JSON.parse(new TextDecoder().decode(bytes))
    }
    if(cache){
      try{
        const hit=await cache.match(url)
        current(token)
        if(hit){
          const result=await verify(await hit.arrayBuffer())
          current(token)
          progress?.(info.bytes,info.bytes,true)
          return result
        }
      }catch{
        current(token)
        // A damaged entry or unreadable cache is a miss. Refresh it below.
      }
    }
    if(cacheOnly)return null
    const response=await fetch(url,{signal:token,credentials:'omit',cache:'no-store',redirect:'error'})
    if(!response.ok)throw new Error('资源加载失败')
    let copy
    try{if(cache)copy=response.clone()}catch{}
    let buffer
    if(response.body?.getReader){
      const reader=response.body.getReader(),bytes=new Uint8Array(info.bytes)
      let used=0
      // A gzip Content-Length counts encoded bytes. Fetch streams decoded bytes.
      const size=Number(response.headers.get('content-length'))||0
      const total=response.headers.has('content-encoding')&&size?info.bytes:size
      try{
        for(;;){
          const {value,done}=await reader.read()
          current(token)
          if(done)break
          if(used+value.byteLength>bytes.length)throw new Error('资源过长')
          bytes.set(value,used)
          used+=value.byteLength
          progress?.(used,total,false)
        }
      }finally{reader.releaseLock()}
      if(used!==bytes.length)throw new Error('资源不完整')
      buffer=bytes.buffer
    }else buffer=await response.arrayBuffer()
    const result=await verify(buffer)
    current(token)
    if(copy){
      // A rapid switch aborts the old fetch controller, including unread
      // branches of clone(). Finish the write before committing this layer.
      try{await cache.put(url,copy)}catch{} // quota errors must not block rendering
      current(token)
    }
    progress?.(buffer.byteLength,buffer.byteLength,false)
    return result
  }
}
