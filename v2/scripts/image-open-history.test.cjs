const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const Module=require('node:module')
const {EventEmitter}=require('node:events')
const ts=require('typescript')
const React=require('react')
const {renderToStaticMarkup}=require('react-dom/server')
const {buildSync}=require('esbuild')
const {makeMemoryJsonFs}=require('./memory-json-fs.cjs')
const root=path.resolve(__dirname,'..')
const read=file=>fs.readFileSync(path.join(root,file),'utf8')
function fromProject(file,mocked={},bundle=false) {
  const target=path.join(root,file)
  const code=bundle?buildSync({
    entryPoints:[target],bundle:true,write:false,platform:'node',format:'cjs',jsx:'automatic',logLevel:'silent',
    alias:{'@':path.join(root,'src'),'@shared':path.join(root,'shared')},
    external:['electron','react','react-dom','framer-motion']
  }).outputFiles[0].text:ts.transpileModule(read(file),{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText
  const m=new Module(target,module);m.filename=target;m.paths=module.paths
  m.require=name=>Object.hasOwn(mocked,name)?mocked[name]:module.require(name)
  m._compile(code,target);return m.exports
}
const d='D:\\Comic\\Library',zip=d+'\\Latest.zip',child=d+'\\Ch07',older=d+'\\Ch08'
const {indexDetailReading,latestDetailReadingMarker}=fromProject('src/utils/folderReadingHistory.ts')
test('direct ZIP and child navigation alternate one marker while older descendant history remains for sorting',()=>{
  const histories={'d:/comic/library/ch07/01.jpg':100,[older+'\\02.jpg']:110,[zip]:120,
    'D:\\Comic\\Library extra\\Ch07\\01.jpg':9000}
  const index=()=>indexDetailReading(d,['Ch07','Ch08'],['Latest.zip','Older.zip'],histories)
  assert.deepEqual(latestDetailReadingMarker(index()),{kind:'file',name:'Latest.zip',entry:{relativePath:'Latest.zip',openedAt:120}})
  assert.equal(index().folders.get('Ch08').openedAt,110)
  histories[child]=130
  assert.deepEqual(latestDetailReadingMarker(index()),{kind:'folder',name:'Ch07',entry:{relativePath:'Ch07',openedAt:130}})
  histories[child+'\\03.jpg']=140
  assert.equal(latestDetailReadingMarker(index()).entry.relativePath,'03.jpg')
  histories[zip]=150
  assert.equal(latestDetailReadingMarker(index()).kind,'file')
  assert.equal(latestDetailReadingMarker(indexDetailReading(d,['Ch07'],['Later.zip'],{})),undefined)
})
test('direct archive card and list render only the supplied marker, and the homepage does not opt in',()=>{
  const props={filePath:zip,fileName:'Latest.zip',kind:'archive',isWatched:false,tagIds:[],tagDefs:[],onOpen(){},onContextMenu(){}}
  for(const [file,component] of [['ImageFileCard.tsx','ImageFileCard'],['ImageFileRow.tsx','ImageFileRow']]){
    const C=fromProject('src/components/grid/'+file,{},true)[component]
    assert.doesNotMatch(renderToStaticMarkup(React.createElement(C,props)),/上次打开/)
    assert.match(renderToStaticMarkup(React.createElement(C,{...props,lastOpenedEntry:{relativePath:'Latest.zip',openedAt:1700000000000}})),/title="上次打开：Latest\.zip · /)
  }
  const page=read('src/pages/ImageDetailPage.tsx')
  assert.equal([...page.matchAll(/lastOpenedEntry=\{lastOpenedMarker/g)].length,4)
  assert.equal([...page.matchAll(/onEnter=\{\(\) => enterSubfolder/g)].length,2)
  assert.doesNotMatch(read('src/pages/ImageLibraryPage.tsx'),/lastOpenedEntry=/)
  const originalImage = read('src/components/grid/OriginalImage.tsx')
  assert.match(originalImage, /kiroq:\/\/cover\/.*encodeURIComponent\(filePath\)/)
  assert.doesNotMatch(originalImage, /kiroq:\/\/thumbnail\//)
  assert.match(originalImage, /latest\.isIntersecting && latest\.intersectionRatio > 0/)
  for(const [file,component] of [['ImageFileCard.tsx','ImageFileCard'],['ImageFileRow.tsx','ImageFileRow']]){
    const C=fromProject('src/components/grid/'+file,{},true)[component]
    const html=renderToStaticMarkup(React.createElement(C,{...props,kind:'image',fileName:'Cover.png',filePath:'C:\\Fixture\\Cover.png'}))
    assert.match(html,/<img\b/)
    assert.doesNotMatch(html,/<img[^>]*\ssrc=/)
    assert.match(read('src/components/grid/'+file), /if \(kind === 'image'\) return/)
  }
})
function opener(options={}) {
  const log={spawn:[],shell:[],opened:[],closed:0}
  const service=fromProject('electron/services/imageOpener.ts',{
    'fs/promises':{stat:async()=>({isFile:()=>!options.notFile})},
    electron:{shell:{openPath:async f=>{log.shell.push(f);return options.systemFailure?'no app':''}}},
    child_process:{spawn:(viewer,files,flags)=>{
      const p=new EventEmitter();p.unref=()=>{log.unref=true};log.proc=p;log.spawn.push({viewer,files,flags})
      queueMicrotask(()=>options.spawnFails?p.emit('error',new Error('not found')):p.emit('spawn'))
      return p
    }},
    './imageStore':{recordOpened:f=>{log.opened.push(f);return 12345}}
  })
  return {service,log}
}
test('configured viewer marks on process spawn without waiting for exit; later exit/error never opens the system viewer',async()=>{
  const {service,log}=opener()
  assert.equal(await Promise.race([service.openImageResourceWithTime(zip,'C:\\Apps\\Viewer.exe'),new Promise(resolve=>setTimeout(()=>resolve('blocked'),50))]),12345)
  assert.equal(log.unref,true)
  assert.deepEqual(log.opened,[zip]);assert.deepEqual(log.shell,[])
  log.proc.emit('error',new Error('after launch'));log.proc.emit('exit',1)
  assert.deepEqual(log.shell,[]);assert.deepEqual(log.opened,[zip])
})
test('spawn failure falls back safely and only a successful dispatch is saved; legacy boolean result remains',async()=>{
  let a=opener({spawnFails:true})
  assert.equal(await a.service.openImageResource(zip,'C:\\missing.exe'),true)
  assert.deepEqual(a.log.shell,[zip]);assert.deepEqual(a.log.opened,[zip])
  a=opener({spawnFails:true,systemFailure:true})
  assert.equal(await a.service.openImageResource(zip,'C:\\missing.exe'),false)
  assert.deepEqual(a.log.opened,[])
  a=opener({notFile:true})
  assert.equal(await a.service.openImageResourceWithTime(zip,null),null)
  assert.deepEqual(a.log.opened,[]);assert.deepEqual(a.log.shell,[])
})
test('direct folder visit IPC persists only an actual direct child and never invokes a shell',async()=>{
  const f='electron/ipc/imageLibrary.ts', ast=ts.createSourceFile(f,read(f),ts.ScriptTarget.Latest,true)
  let visit
  function find(n){
    if(ts.isCallExpression(n)&&n.expression.getText(ast)==='ipcMain.handle'&&n.arguments[0].getText(ast)==='IPC.IMAGE_LIBRARY_RECORD_FOLDER_VISIT')visit=n.arguments[1].getText(ast)
    ts.forEachChild(n,find)
  }
  find(ast);assert.ok(visit)
  const writes=[]
  const go=Function('path','fs','getImageData','recordOpened',ts.transpileModule('return '+visit,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText)(
    path.win32,{promises:{lstat:async p=>({isDirectory:()=>p===child})}},()=>({root:d}),p=>{writes.push(p);return 50})
  assert.equal(await go(null,d,child),50)
  assert.equal(await go(null,d,zip),null)
  assert.equal(await go(null,d,child+'\\nested'),null)
  assert.equal(await go(null,d,d+' extra\\A'),null)
  assert.equal(await go(null,d,d),null)
  assert.deepEqual(writes,[child])
})
test('accepted file and directory times use the same persisted index and survive a protected store reopen',()=>{
  const profile=path.resolve('mock-image-open-profile')
  const mem=makeMemoryJsonFs()
  const make=()=>fromProject('electron/services/imageStore.ts',{electron:{app:{getPath:()=>profile}},fs:mem.fs},true)
  const service=make()
  const fileTime=service.recordOpened(zip), dirTime=service.recordOpened(child)
  assert.ok(dirTime>fileTime)
  service.flushImageStore()
  const opened=make().getImageData().lastOpened
  assert.equal(opened[zip],fileTime);assert.equal(opened[child],dirTime)
})
