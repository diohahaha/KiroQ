// Run with: node --test scripts/folder-reading-history.test.cjs
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const Module = require('node:module')
const { buildSync } = require('esbuild')
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
const root = path.resolve(__dirname, '..')
function fromProject(file) {
  const target = path.join(root, file)
  const { outputFiles } = buildSync({
    entryPoints: [target], bundle: true, write: false, platform: 'node', format: 'cjs',
    jsx: 'automatic', alias: { '@': path.join(root, 'src'), '@shared': path.join(root, 'shared') },
    external: ['react', 'react-dom', 'framer-motion'], logLevel: 'silent'
  })
  const mod = new Module(target, module)
  mod.filename = target
  mod.paths = module.paths
  mod._compile(outputFiles[0].text, target)
  return mod.exports
}
const { latestByChildFolder } = fromProject('src/utils/folderReadingHistory.ts')
const base = 'D:\\Books'
const history = {
  'D:\\Books\\A\\01\\01.jpg': 10, 'D:/Books/A/01/02.jpg': 20,
  'd:/books/a/第42.5話/03.jpg': 35, 'D:/Books/AB/01/10.jpg': 80,
  'D:/Other/A/第42.5話/88.jpg': 200, 'D:/Books2/A/42/66.jpg': 205,
  'D:/Books/file.mobi': 300, 'D:/Books/AB/file.mobi': 79
}
test('each child remembers only its newest descendant; mixed separators/case and decimal chapters work', () => {
  const m = latestByChildFolder(base + '\\', ['A', 'AB', 'unread'], history)
  assert.deepEqual([...m.keys()].sort(), ['A','AB'])
  assert.deepEqual(m.get('A'), { relativePath: '第42.5話/03.jpg', openedAt:35 })
  assert.deepEqual(m.get('AB'), { relativePath:'01/10.jpg', openedAt:80 })
})
test('nested folders, same chapter name and sibling prefix collisions do not share history', () => {
  const a = latestByChildFolder(base+'/A', ['01', '第42.5話','第42話'], history)
  const b = latestByChildFolder(base+'/AB', ['01'], history)
  assert.deepEqual(a.get('01'), { relativePath:'02.jpg', openedAt:20 })
  assert.deepEqual(b.get('01'), { relativePath:'10.jpg', openedAt:80 })
  assert.equal(a.get('第42話'),undefined)
})
test('unopened, unrelated, empty and bad timestamps stay unmarked; archives/e-books preserve their file names', () => {
  assert.equal(latestByChildFolder(base,[],history).size,0)
  assert.equal(latestByChildFolder(base,['Z'],history).size,0)
  assert.equal(latestByChildFolder(base,['Z'],{'D:/Books/Z/1.jpg':-1,'D:/Books/Z/2.jpg':NaN}).size,0)
  const m=latestByChildFolder(base,['Z','Y'],{'D:/Books/Z/v02.cbz':15,'D:/Books/Y/v01.mobi':16})
  assert.equal(m.get('Z').relativePath,'v02.cbz'); assert.equal(m.get('Y').relativePath,'v01.mobi')
})
test('reading marker is in the top-left of the cover only with history; full text is in tooltip', () => {
  const { ImageFolderCard }=fromProject('src/components/grid/ImageFolderCard.tsx')
  const props={folderPath:'D:/Books/A',meta:null,isPinned:false,isHidden:false,isWatched:false,tagDefs:[],showOriginalName:false,onEnter(){},onContextMenu(){}}
  const plain=renderToStaticMarkup(React.createElement(ImageFolderCard,props))
  assert.equal(plain.includes('上次打开'),false)
  const seen=renderToStaticMarkup(React.createElement(ImageFolderCard,{...props,lastOpenedEntry:{relativePath:'第42.5話/03.jpg',openedAt:1700000000000}}))
  assert.match(seen,/title="上次打开：第42\.5話\/03\.jpg · [^"]+"><span aria-hidden="true">上次打开<\/span><span class="sr-only">上次打开：第42\.5話\/03\.jpg · /)
  assert.match(seen,/rounded-lg overflow-hidden[^>]*>[\s\S]*?class="absolute left-1[^"]* top-1"/)
  const mixed=renderToStaticMarkup(React.createElement(ImageFolderCard,{...props,isWatched:true,selectMode:true,isSelected:true,
    tagDefs:[{id:'t',type:'text',label:'Comic test',color:'#224466'}],meta:{name:'A',tags:['t']},
    lastOpenedEntry:{relativePath:'第42.5話/03.jpg',openedAt:1700000000000}}))
  assert.match(mixed,/absolute top-1 right-1[\s\S]*?absolute top-1 left-1[\s\S]*?absolute left-1[^"]* top-6"[^>]*max-width:122px/)
  assert.match(mixed,/absolute bottom-1 right-1[^>]*title="Comic test"/)
})
test('list row puts the same history just below the name and does not add an action', () => {
  const { ImageFolderRow }=fromProject('src/components/grid/ImageFolderRow.tsx')
  const props={folderPath:'D:/Books/A',meta:{name:'Folder A'},isPinned:false,isWatched:true,tagDefs:[],showOriginalName:true,onEnter(){},onContextMenu(){}}
  const plain=renderToStaticMarkup(React.createElement(ImageFolderRow,props))
  assert.doesNotMatch(plain,/上次打开/)
  assert.match(plain,/kq-row[^>]*py-2/)
  const seen=renderToStaticMarkup(React.createElement(ImageFolderRow,{...props,compact:true,lastOpenedEntry:{relativePath:'第42.5話/03.jpg',openedAt:1700000000000}}))
  assert.match(seen,/kq-row[^>]*py-1/)
  assert.match(seen,/title="Folder A">Folder A<\/div><div class="[^>]*truncate"[^>]*title="上次打开：第42\.5話\/03\.jpg · [^"]+"/)
  assert.doesNotMatch(seen,/<button|<a /)
})
test('home never opts in; only subfolder cards and rows on image detail pages opt in', () => {
  const cardProps=(file)=>{
    const ast=ts.createSourceFile(file,fs.readFileSync(path.join(root,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
    const found=[]
    function visit(n){ if((ts.isJsxOpeningElement(n)||ts.isJsxSelfClosingElement(n))&&['ImageFolderCard','ImageFolderRow'].includes(n.tagName.getText(ast))) found.push(n.attributes.properties.map(p=>p.name?.getText(ast))); ts.forEachChild(n,visit) }
    visit(ast); return found
  }
  const home=cardProps('src/pages/ImageLibraryPage.tsx'), detail=cardProps('src/pages/ImageDetailPage.tsx')
  assert.equal(home.length,2); assert.equal(detail.length,2); assert.ok(home.every(p=>!p.includes('lastOpenedEntry'))); assert.ok(detail.every(p=>p.includes('lastOpenedEntry')))
})



test('one most recent child marker, with stable ties; all history is still available', () => {
  const { latestChildReadingMarker } = fromProject('src/utils/folderReadingHistory.ts')
  const markers = latestByChildFolder(base, ['A','AB'], history)
  assert.equal(markers.size, 2)
  assert.equal(latestChildReadingMarker(markers).name, 'AB')
  const updated = latestByChildFolder(base, ['A','AB'], {...history, 'd:/books/a/04.jpg': 500})
  assert.equal(updated.size, 2)
  assert.deepEqual(latestChildReadingMarker(updated), {name:'A',entry:{relativePath:'04.jpg',openedAt:500}})
  const tied = {relativePath:'01.jpg', openedAt:123}
  assert.equal(latestChildReadingMarker(new Map([['AB',tied],['A',tied]])).name,'A')
  assert.equal(latestChildReadingMarker(new Map()),undefined)
  const src = fs.readFileSync(path.join(root,'src/pages/ImageDetailPage.tsx'),'utf8')
  assert.equal((src.match(/lastOpenedEntry=\{lastOpenedMarker\?\.kind === 'folder' && lastOpenedMarker\.name === item\.name/g)||[]).length,2)
})
