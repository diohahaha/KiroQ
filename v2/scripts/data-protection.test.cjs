const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const Module=require('node:module')
const ts=require('typescript')
const {buildSync}=require('esbuild')
const {makeMemoryJsonFs}=require('./memory-json-fs.cjs')

function fromProject(file,mocked={}) {
  const target=path.resolve(__dirname,'..',file)
  const {outputFiles}=buildSync({entryPoints:[target],bundle:true,write:false,platform:'node',format:'cjs',external:['electron'],logLevel:'silent'})
  const mod=new Module(target,module);mod.filename=target;mod.paths=module.paths
  mod.require=name=>Object.hasOwn(mocked,name)?mocked[name]:module.require(name)
  mod._compile(outputFiles[0].text,target);return mod.exports
}
const profile=path.resolve('mock-data-protection-user')
const videoFile=path.join(profile,'kiroq-data.json'),imageFile=path.join(profile,'kiroq-image-data.json')
const parent='D:\\Fixture\\Part',video=parent+'\\01.mkv',image=parent+'\\01.jpg'
const v=(amount)=>({version:1,root:'D:\\Fixture',watched:{[parent]:[video]},lastWatchedTime:{[parent]:1},folderMeta:{[parent]:{name:'a',manualWatched:true,tags:['preserve unknown field']}},actualPlaybackMs:amount})
const pic=(amount)=>({version:1,root:'D:\\Fixture',folderMeta:{[parent]:{name:'a',tags:['t']}},fileTags:{[image]:['t']},fileWatched:{[parent]:[image]},lastOpened:{[image]:amount},tagDefs:[{id:'t',type:'color',color:'#ae33dd',label:'紫'}]})
const shapes=fromProject('electron/services/dataValidation.ts')
const snapshots=(files,f)=>[...files.keys()].filter(x=>path.dirname(x)===f+'.backups'&&/^v1-/.test(path.basename(x))).sort()
function engine(file,fileType,initial=new Map()){
  const mem=makeMemoryJsonFs(initial)
  const {ProtectedJsonStore}=fromProject('electron/services/protectedJson.ts',{fs:mem.fs})
  return {...mem,instance:()=>new ProtectedJsonStore(file,shapes[fileType])}
}

test('validated complete commits retain exactly the latest three versioned snapshots; unchanged saves do not rotate',()=>{
  const subject=engine(videoFile,'validateVideoData')
  const store=subject.instance()
  assert.equal(store.load(),undefined);assert.equal(store.status,'fresh')
  for(let ms=1;ms<=6;ms++)assert.ok(store.save(v(ms)))
  assert.ok(store.save(v(6)))
  const saved=snapshots(subject.files,videoFile)
  assert.equal(saved.length,3)
  assert.deepEqual(saved.map(f=>JSON.parse(subject.files.get(f)).actualPlaybackMs),[4,5,6])
  assert.deepEqual(JSON.parse(subject.files.get(videoFile)),v(6))
  assert.equal(subject.instance().load().actualPlaybackMs,6)
})
test('broken image primary uses newest valid snapshot, skips corrupt snapshot, and keeps damaged original bytes',()=>{
  const env=engine(imageFile,'validateImageData')
  const store=env.instance();store.load()
  for(const n of [11,22,33])assert.ok(store.save(pic(n)))
  const backups=snapshots(env.files,imageFile)
  const damaged=Buffer.from([0xff,0x00,0x29])
  env.files.set(backups.at(-1),Buffer.from('{"version":1}'))
  env.files.set(imageFile,damaged)
  const restore=env.instance()
  assert.deepEqual(restore.load(),pic(22));assert.equal(restore.status,'recovered')
  assert.deepEqual(JSON.parse(env.files.get(imageFile)),pic(22))
  const kept=[...env.files.entries()].filter(([f])=>path.basename(f).startsWith('damaged-'))
  assert.equal(kept.length,1);assert.deepEqual(kept[0][1],damaged)
  assert.ok(env.files.has(backups.at(-1)),'corrupt snapshot should remain available for manual recovery')
})
test('missing primary with good backup restores, while the case of only invalid backups blocks writing defaults',()=>{
  const env=engine(videoFile,'validateVideoData')
  const store=env.instance();store.load();assert.ok(store.save(v(81)))
  env.files.delete(videoFile)
  const recovered=env.instance();assert.deepEqual(recovered.load(),v(81));assert.equal(recovered.status,'recovered')
  env.files.delete(videoFile)
  for(const f of snapshots(env.files,videoFile))env.files.set(f,Buffer.from('oops'))
  const blocked=env.instance()
  assert.equal(blocked.load(),undefined);assert.equal(blocked.status,'blocked')
  assert.equal(blocked.save(v(0)),false);assert.equal(env.files.has(videoFile),false)
})
test('invalid or unknown live JSON with no valid backup stays byte-for-byte untouched; future version stays untouched even with an old backup',()=>{
  for(const content of ['{','{}','{"version":"alien","root":"D:\\\\Fixture","watched":{}}']){
    const env=engine(videoFile,'validateVideoData',new Map([[videoFile,Buffer.from(content)]]))
    const store=env.instance();assert.equal(store.load(),undefined);assert.equal(store.status,'blocked')
    assert.equal(store.save(v(0)),false);assert.equal(env.files.get(videoFile).toString(),content)
  }
  const env=engine(videoFile,'validateVideoData')
  let store=env.instance();store.load();assert.ok(store.save(v(42)))
  const unknown={...v(99),version:42};env.files.set(videoFile,Buffer.from(JSON.stringify(unknown)))
  store=env.instance();assert.deepEqual(store.load(),v(42));assert.equal(store.status,'blocked')
  assert.equal(store.save(v(0)),false);assert.deepEqual(JSON.parse(env.files.get(videoFile)),unknown)
})
test('failed primary rename, and an external change just before commit, do not overwrite good or future files',()=>{
  const env=engine(videoFile,'validateVideoData')
  const t=env.instance();t.load();assert.ok(t.save(v(50)))
  env.hooks.rename=(_src,target)=>{if(target===videoFile)throw new Error('disk locked fixture')}
  assert.equal(t.save(v(99)),false);assert.deepEqual(JSON.parse(env.files.get(videoFile)),v(50))
  assert.equal([...env.files.keys()].filter(f=>f.endsWith('.tmp')).length,0)
  env.hooks.rename=undefined
  const future={...v(999),version:99}
  env.hooks.fsync=f=>{if(path.dirname(f)===profile&&f.startsWith(videoFile+'.')) env.files.set(videoFile,Buffer.from(JSON.stringify(future)))}
  assert.equal(t.save(v(77)),false);assert.equal(t.status,'blocked')
  assert.deepEqual(JSON.parse(env.files.get(videoFile)),future)
})
test('schemas reject swapped, incomplete, or malformed data, but keep migrated fields and sparse legacy defaults',()=>{
  assert.equal(shapes.validateVideoData(pic(1)),'invalid')
  assert.equal(shapes.validateImageData(v(1)),'invalid')
  assert.equal(shapes.validateImageData({root:'D:\\Fixture',fileTags:{[image]:'wrong'}}),'invalid')
  assert.equal(shapes.validateVideoData({...v(13),lastWatchedTime:{[parent]:null}}),'invalid')
  assert.equal(shapes.validateVideoData({root:'',watched:{}}),'valid')
  assert.equal(shapes.validateImageData({root:'',typeFilter:{image:true}}),'valid')
})

function loadTrashHandler(deps) {
  const filename=path.resolve(__dirname,'..','electron/ipc/imageLibrary.ts')
  const ast=ts.createSourceFile(filename,fs.readFileSync(filename,'utf8'),ts.ScriptTarget.Latest,true)
  let handler
  function visit(node){
    if(ts.isCallExpression(node)&&node.expression.getText(ast)==='ipcMain.handle'&&node.arguments[0].getText(ast)==='IPC.IMAGE_DATA_BATCH_DELETE')handler=node.arguments[1].getText(ast)
    ts.forEachChild(node,visit)
  }
  visit(ast);assert.ok(handler)
  return Function(...Object.keys(deps),ts.transpileModule('return '+handler,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText)(...Object.values(deps))
}
test('image IPC trash moves only scoped items and purges references only after success; no permanent fallback', async()=>{
  const root='D:\\Fixture', dir=root+'\\Volume 1', failed=root+'\\blocked.jpg', alias=root+'\\junction\\moved.jpg'
  const moved=[], purged=[], windows=[]
  let response=1, state='ready'
  const handler=loadTrashHandler({
    path:path.win32,fs:{promises:{realpath:async p=>p.endsWith('junction')?'D:\\Other':p}},
    mainWindow:{}, getImageData:()=>({root}),imageStorageStatus:()=>state,
    dialog:{showMessageBox:async (_w,o)=>{windows.push(o);return {response}}},
    shell:{trashItem:async p=>{moved.push(p);if(p===failed)throw new Error('no recycle bin')}},
    purgeImageReferences:paths=>purged.push([...paths]),console:{warn(){}}
  })
  assert.deepEqual(await handler(null,[root,root+'-sibling\\other.jpg',dir,failed,alias,dir]),[dir])
  assert.deepEqual(moved,[dir,failed]);assert.deepEqual(purged,[[dir]])
  assert.match(windows[0].detail,/不能移入的项目会保留原处/)
  response=0;assert.deepEqual(await handler(null,[dir]),[])
  state='blocked';response=1;assert.deepEqual(await handler(null,[dir]),[])
  assert.deepEqual(moved,[dir,failed])
})
