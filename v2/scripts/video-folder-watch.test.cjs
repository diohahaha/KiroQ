// Run with: node --test scripts/video-folder-watch.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const ts = require('typescript')
const { buildSync } = require('esbuild')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const root = path.resolve(__dirname, '..')
function fromProject(file, mocked={}) {
  const target = path.join(root, file)
  const { outputFiles } = buildSync({
    entryPoints:[target], bundle:true, write:false, platform:'node', format:'cjs', jsx:'automatic',
    alias:{'@':path.join(root,'src'),'@shared':path.join(root,'shared')},
    external:['electron','react','react-dom','framer-motion'], logLevel:'silent'
  })
  const m = new Module(target,module)
  m.filename=target; m.paths=module.paths
  m.require=(name)=>Object.hasOwn(mocked,name)?mocked[name]:module.require(name)
  m._compile(outputFiles[0].text,target)
  return m.exports
}
const { np }=fromProject('src/utils/path.ts')
const base='D:\\Videos', show=base+'\\Show', neighbor=base+'\\Show Extra', child=show+'\\Season 1'
const watched={ [base]:[base+'\\loose.mkv'], [show]:[show+'\\pilot.mkv'], [child]:[child+'\\01.mkv'], [neighbor]:[neighbor+'\\other.mkv'] }
const timestamps={ [show]:12345,[child]:12346,[neighbor]:12350 }
const page=fs.readFileSync(path.join(root,'src/pages/LibraryPage.tsx'),'utf8')
const ast=ts.createSourceFile('LibraryPage.tsx',page,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
const gridText=fs.readFileSync(path.join(root,'src/components/grid/AnimeGrid.tsx'),'utf8')
const grid=ts.createSourceFile('AnimeGrid.tsx',gridText,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
function visit(node,predicate,out=[]){
  if(predicate(node))out.push(node)
  ts.forEachChild(node,child=>{visit(child,predicate,out)})
  return out
}
function hoist(name,environment) {
  const [node]=visit(ast,n=>ts.isVariableDeclaration(n)&&n.name.getText(ast)===name)
  assert.ok(node)
  const js=ts.transpileModule('const '+node.getText(ast)+';return '+name,{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText
  return Function(...Object.keys(environment),js)(...Object.values(environment))
}
test('mark / cancel use the same homepage folder menu and ONLY change the manual metadata flag',async()=>{
  const actions=[], menuLabels=[]
  const data={pinned:[],hidden:[],watched,lastWatchedTime:timestamps,
    folderMeta:{[show]:{name:'Selected show',status:'watching'},[neighbor]:{name:'Another show',manualWatched:true,status:'done'}}}
  const handler=hoist('handleContextMenu',{
    data,root:base,np,useCallback:f=>f,selectMode:false,togglePin(){},toggleHide(){},clearWatched(){},refresh(){},showConfirm(){},doScan(){},
    setFolderBadgeError:msg=>assert.equal(msg,''),
    updateMeta:async(fp,patch)=>{actions.push([fp,patch]);Object.assign(data.folderMeta[fp],patch)},
    show:async items=>{
      menuLabels.push(items.find(i=>i.id==='mark-folder-watched').label)
      assert.ok(items.some(i=>i.id==='clear'))
      return 'mark-folder-watched'
    }
  })
  const bindings=visit(grid,n=>ts.isJsxAttribute(n)&&n.name.getText(grid)==='onContextMenu'&&n.initializer?.getText(grid).includes('p.onContextMenu'))
  assert.equal(bindings.length,2)
  for(const binding of bindings){
    const code=ts.transpileModule('return '+binding.initializer.expression.getText(grid),{compilerOptions:{target:ts.ScriptTarget.ES2020}}).outputText
    await Function('p','fp','meta','d',code)({onContextMenu:handler},show,null,'Selected show')({preventDefault(){}})
  }
  assert.deepEqual(menuLabels,['✓ 标记已看','取消已看'])
  assert.deepEqual(actions,[[show,{manualWatched:true}],[show,{manualWatched:false}]])
  assert.equal(data.folderMeta[show].status,'watching')
  assert.deepEqual(data.folderMeta[neighbor],{name:'Another show',manualWatched:true,status:'done'})
  assert.strictEqual(data.watched,watched)
  assert.strictEqual(data.lastWatchedTime,timestamps)
})
test('manual metadata survives the existing save and restart pipeline without changing watched arrays or timestamps',()=>{
  const inMemory = new Map()
  const dataPath=path.join('C:\\fake-profile','kiroq-data.json')
  inMemory.set(dataPath,JSON.stringify({root:base,watched,lastWatchedTime:timestamps,folderMeta:{
    [show]:{name:'Selected show',status:'watching'},[neighbor]:{name:'Neighbor',status:'done'}
  }}))
  const {fs:fakeFs}=require('./memory-json-fs.cjs').makeMemoryJsonFs(inMemory)
  const make=()=>fromProject('electron/services/store.ts',{electron:{app:{getPath:()=>path.dirname(dataPath)}},fs:fakeFs})
  let store=make()
  store.initStore()
  store.setMeta(show,{manualWatched:true})
  store.flush()
  store=make()
  let reloaded=store.initStore()
  assert.deepEqual(reloaded.folderMeta[show],{name:'Selected show',status:'watching',manualWatched:true})
  assert.equal(reloaded.folderMeta[neighbor].manualWatched,undefined)
  assert.deepEqual(reloaded.watched,watched);assert.deepEqual(reloaded.lastWatchedTime,timestamps)
  store.setMeta(show,{manualWatched:false})
  store.flush()
  reloaded=make().initStore()
  assert.equal(reloaded.folderMeta[show].manualWatched,false)
  assert.deepEqual(reloaded.watched,watched);assert.deepEqual(reloaded.lastWatchedTime,timestamps)
})
test('cover shows just an independent upper-right badge; genuine episode progress remains independent',()=>{
  const { AnimeCard }=fromProject('src/components/grid/AnimeCard.tsx')
  const props={folderPath:show,displayName:'Selected show',meta:{rating:7},isHidden:false,isPinned:false,watchedCount:1,totalVideos:4,onEnter(){},onContextMenu(){}}
  const plain=renderToStaticMarkup(React.createElement(AnimeCard,props))
  assert.doesNotMatch(plain,/✓ 已看/)
  const on=renderToStaticMarkup(React.createElement(AnimeCard,{...props,manualWatched:true,selectMode:true}))
  assert.match(on,/absolute top-1 right-1[^>]*>✓ 已看/)
  assert.match(on,/absolute top-1 left-1/)
  assert.match(on,/absolute bottom-1 right-1/)
  assert.match(on,/width:25%/)
})
test('list badge is independent; library statistics, loose-video menu, and original video progress scope are not repurposed',()=>{
  assert.match(gridText,/\{meta\?\.manualWatched === true && \(\s*<span [^>]*>✓ 已看/)
  assert.match(gridText,/const wl = p\.data\.watched\[fp\] \|\| \[\]/)
  assert.match(gridText,/watchedCount=\{wl\.length\}/)
  assert.doesNotMatch(page,/totalWatching|totalDone|collectFolderVideos|prepareFolderMark/)
  assert.equal(visit(grid,n=>ts.isJsxAttribute(n)&&n.name.getText(grid)==='onContextMenu'&&n.initializer?.getText(grid).includes('p.onVideoContextMenu')).length,2)
})
