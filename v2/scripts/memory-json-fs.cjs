const path=require('node:path')
module.exports.makeMemoryJsonFs=function makeMemoryJsonFs(files=new Map()) {
  const folders=new Set(), descriptors=new Map(), hooks={}
  let nextFd=1
  const error=code=>Object.assign(new Error(code),{code})
  function mkdir(raw) {
    let p=path.resolve(raw)
    while(!folders.has(p)) {
      folders.add(p)
      const parent=path.dirname(p);if (parent===p) break;p=parent
    }
  }
  for(const f of files.keys())mkdir(path.dirname(f))
  const fs={
    existsSync:p=>files.has(p)||folders.has(p),
    mkdirSync:p=>mkdir(p),
    readdirSync:p=>{
      if(!folders.has(p))throw error('ENOENT')
      return Array.from(new Set([...folders,...files.keys()].filter(x=>x!==p&&path.dirname(x)===p).map(x=>path.basename(x))))
    },
    openSync:(p,flag)=>{
      if(!folders.has(path.dirname(p)))throw error('ENOENT')
      if(flag==='wx'&&files.has(p))throw error('EEXIST')
      files.set(p,Buffer.alloc(0))
      const fd=nextFd++;descriptors.set(fd,p);return fd
    },
    readFileSync:(p,encoding)=>{
      if(!files.has(p))throw error('ENOENT')
      const bytes=Buffer.from(files.get(p))
      return encoding?bytes.toString(encoding):bytes
    },
    writeFileSync:(p,bytes)=>files.set(typeof p==='number'?descriptors.get(p):p,Buffer.from(bytes)),
    fsyncSync:fd=>{if(!descriptors.has(fd))throw error('EBADF');hooks.fsync?.(descriptors.get(fd))},
    closeSync:fd=>{if(!descriptors.delete(fd))throw error('EBADF')},
    renameSync:(src,dest)=>{
      hooks.rename?.(src,dest)
      if(!files.has(src))throw error('ENOENT')
      files.set(dest,files.get(src));files.delete(src)
    },
    unlinkSync:p=>{if(!files.delete(p))throw error('ENOENT')},
  }
  return {fs,hooks,files}
}
