const { test }=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
const path=require('node:path')
const Module=require('node:module')
const { EventEmitter }=require('node:events')
const { PassThrough }=require('node:stream')
const { buildSync }=require('esbuild')

function fromProject(file, mocked={}) {
  const target=path.resolve(__dirname,'..',file)
  const result=buildSync({entryPoints:[target],bundle:true,write:false,platform:'node',format:'cjs',external:['electron'],logLevel:'silent'})
  const m=new Module(target,module);m.filename=target;m.paths=module.paths
  m.require=(name)=>Object.hasOwn(mocked,name)?mocked[name]:module.require(name)
  m._compile(result.outputFiles[0].text,target)
  return m.exports
}

const { PlaybackClock, matchesPotPlayerFileTitle }=fromProject('electron/services/playbackClock.ts')
const file='[Test & Chapter] 01.MKV'
const sample=(position, state=2, extras={})=>({position,state,title:file+' - PotPlayer',handle:'804',duration:1440000,...extras})
const when=(clock,time,s,wall=time)=>clock.observe(s,time,wall+1700000000000)

test('strict full filename and extension, no partial or neighboring title match',()=>{
  assert.ok(matchesPotPlayerFileTitle(file.toLowerCase()+' - PotPlayer',file))
  assert.ok(matchesPotPlayerFileTitle(file,file))
  assert.equal(matchesPotPlayerFileTitle('[Test & Chapter] 01 - PotPlayer',file),false)
  assert.equal(matchesPotPlayerFileTitle('Other '+file+' - PotPlayer',file),false)
  assert.equal(matchesPotPlayerFileTitle(file+' - other player',file),false)
})
test('only stable intervals of wall time are counted, not 2x media progress or full length',()=>{
  const clock=new PlaybackClock(file)
  assert.equal(when(clock,0,sample(100000)),0)
  assert.equal(when(clock,750,sample(101500)),0) // calibrate
  assert.equal(when(clock,1500,sample(103000)),750)
  assert.equal(when(clock,2250,sample(104500)),750)
  assert.equal(when(clock,3000,sample(104500)),0) // stalled
})
test('pauses, forward and backward seeks, sleep, missing polls and packet bursts do not add time',()=>{
  const c=new PlaybackClock(file)
  for(const [t,pos,state,expected,wall] of [
    [0,2000,2,0],[750,2750,2,0],[1500,3500,2,750],[2250,3900,1,0],
    [3000,3900,1,0],[3750,4200,2,0],[4500,4950,2,750],
    [5250,6200,2,0],[6000,6950,2,750],[6750,80000,2,0],[7500,80750,2,750],
    [8250,20000,2,0],[9000,20750,2,750],
    [9750,21500,2,0,59750],[10500,22250,2,750,60500],
    [10530,23000,2,0,60530],[20000,23750,2,0,70000],[20750,24500,2,750,70750],
  ]) assert.equal(when(c,t,sample(pos,state),wall),expected,'at '+t)
  assert.equal(when(c,21500,null,71500),0)
  assert.equal(when(c,22250,sample(26000),72250),0)
})
test('media change, handle change, or inconsistent duration permanently ends recognized session',()=>{
  for(const extras of [{title:'02.mkv - PotPlayer'},{handle:'3'},{duration:1340000}]){
    const c=new PlaybackClock(file)
    when(c,0,sample(0));when(c,750,sample(750));when(c,1500,sample(1500))
    assert.equal(when(c,2250,sample(2250,2,extras)),0)
    assert.ok(c.isInvalidated())
    assert.equal(when(c,3000,sample(3000)),0)
  }
})
test('only one hidden Windows probe per launch, with exact launched PID and bounded read-only window messages',()=>{
  if(process.platform!=='win32')return
  const spawnLog=[]
  class Child extends EventEmitter {
    stdout=new PassThrough()
    killed=false
    kill(){this.killed=true;return true}
  }
  const { startPlaybackTiming,stopPlaybackTiming,isPotPlayerPath,psProbe }=fromProject('electron/services/potplayerClock.ts',{
    child_process:{spawn:(...args)=>{const child=new Child();spawnLog.push({args,child});return child}}
  })
  assert.ok(isPotPlayerPath('C:\\Program Files\\DAUM\\PotPlayerMini64.exe'))
  assert.equal(isPotPlayerPath('C:\\Other\\mpv.exe'),false)
  assert.throws(()=>psProbe(-1))
  startPlaybackTiming(51,'D:\\Test\\'+file,()=>{},()=>{})
  startPlaybackTiming(52,'D:\\Test\\'+file,()=>{},()=>{})
  assert.equal(spawnLog.length,2);assert.ok(spawnLog[0].child.killed)
  const [command,args,options]=spawnLog[1].args
  const encoded=Buffer.from(args.at(-1),'base64').toString('utf16le')
  assert.equal(command,'powershell.exe');assert.equal(options.windowsHide,true)
  assert.match(encoded,/\$owner -eq 52/)
  assert.match(encoded,/Get-Process -Id 52/)
  assert.match(encoded,/SendMessageTimeout/)
  assert.match(encoded,/0x5006/);assert.match(encoded,/0x5004/);assert.match(encoded,/0x5002/)
  assert.doesNotMatch(encoded,/SetWindow|0x5007|0x5005/)
  stopPlaybackTiming();assert.ok(spawnLog[1].child.killed)
})
test('old history and media lengths are not counted; checkpoint on stop/exit survives reopening unchanged',()=>{
  const memory=new Map()
  const dp=path.join('C:\\isolated-test','kiroq-data.json')
  const watched={'D:\\Video':['D:\\Video\\thing.mkv']}
  const times={'D:\\Video':56000}
  memory.set(dp,JSON.stringify({root:'D:\\Video',watched,lastWatchedTime:times,videoDurations:{'D:\\Video\\thing.mkv':1440}}))
  const {fs:fake}=require('./memory-json-fs.cjs').makeMemoryJsonFs(memory)
  const make=()=>fromProject('electron/services/store.ts',{electron:{app:{getPath:()=>path.dirname(dp)}},fs:fake})
  let store=make();store.initStore()
  assert.equal(store.actualPlaybackTotal(),0)
  assert.equal(store.addActualPlaybackTime(2001),0)
  assert.equal(store.addActualPlaybackTime(750),750)
  store.checkpointActualPlayback();store.flush()
  store=make();const r=store.initStore()
  assert.equal(r.actualPlaybackMs,750);assert.deepEqual(r.watched,watched);assert.deepEqual(r.lastWatchedTime,times)
  for(let i=0;i<15;i++)store.addActualPlaybackTime(1000)
  store.flush();assert.equal(make().initStore().actualPlaybackMs,15750)
})
test('source entry submits only PotPlayer launches to stopwatch, quits in stop/checkpoint/flush order and never uses full lengths for the new total',()=>{
  const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8')
  const main=read('electron/main.ts'),ipc=read('electron/ipc/player.ts'),view=read('src/pages/LibraryPage.tsx')
  assert.match(main,/before-quit[^}]*stopPlaybackTiming\(\);\s*flush\(\)/)
  assert.match(ipc,/if \(monitoredPotPlayer\)[\s\S]*startPlaybackTiming\(proc\.pid, videoFilePath/)
  assert.match(ipc,/checkpointActualPlayback\(\)\s*publishPlayback\(actualPlaybackTotal\(\)\)/)
  assert.match(view,/实际播放/)
  assert.doesNotMatch(view,/累计观看时长|fmtTotal/)
})


test('accept only the known single-file local PotPlayer association with no extra switches or unknown delegates',()=>{
  const { parsePotPlayerProgId,parseDirectPotPlayerCommand }=fromProject('electron/services/defaultPotPlayer.ts')
  const id='PotPlayerMini64.MKV'
  assert.equal(parsePotPlayerProgId('    ProgId    REG_SZ    '+id+'\r\n'),id)
  assert.equal(parsePotPlayerProgId('    ProgId    REG_SZ    OtherPlayer.MKV\r\n'),null)
  const base='HKEY_CLASSES_ROOT\\'+id+'\\shell\\open'
  const executable='C:\\Program Files\\DAUM\\PotPlayer\\PotPlayerMini64.exe'
  const command=base+'\\command\r\n    (Default)    REG_SZ    "'+executable+'" "%1"\r\n'
  const drop=base+'\\DropTarget\r\n    Clsid    REG_SZ    {7CAD4875-0AB6-4178-9E77-7EFB04692A19}\r\n'
  assert.equal(parseDirectPotPlayerCommand(command+drop,id),executable)
  assert.equal(parseDirectPotPlayerCommand(command.replace('"%1"','"%1" /add')+drop,id),null)
  assert.equal(parseDirectPotPlayerCommand(command.replace('REG_SZ','REG_EXPAND_SZ'),id),null)
  assert.equal(parseDirectPotPlayerCommand(command+'    DelegateExecute    REG_SZ    {other}\r\n',id),null)
  assert.equal(parseDirectPotPlayerCommand(command+drop.replace('7CAD','9CAD'),id),null)
  assert.equal(parseDirectPotPlayerCommand(command+base+'\\ddeexec\r\n',id),null)
})

const season='D:\\Show\\Season 1', first=season+'\\01.mkv', next=season+'\\02.mkv', planned=season+'\\03.mkv'
const episode=(position, media, extras={})=>sample(position,2,{title:path.win32.basename(media)+' - PotPlayer',mediaPath:media,duration:8000,...extras})
test('verified same-window next episode has its own fresh baseline and separately eligible path; pause and unknown path cannot be marked',()=>{
  const clock=new PlaybackClock(first,['01.mkv','02.mkv','03.mkv'])
  assert.equal(when(clock,0,episode(4000,first)),0)
  assert.equal(when(clock,750,episode(4750,first)),0)
  assert.equal(when(clock,1500,episode(5500,first)),750)
  assert.equal(clock.verifiedCurrentFile(),first)
  assert.equal(when(clock,2250,episode(0,next,{duration:10500})),0)
  assert.equal(when(clock,3000,episode(750,next,{duration:10500,state:1})),0)
  assert.equal(when(clock,3750,episode(750,next,{duration:10500})),0)
  assert.equal(when(clock,4500,episode(1500,next,{duration:10500})),0)
  assert.equal(when(clock,5250,episode(2250,next,{duration:10500})),750)
  assert.equal(clock.verifiedCurrentFile(),next)
  // Incoming title looks identical to episode 02, but absolute path is from another folder.
  assert.equal(when(clock,6000,episode(3000,'D:\\Elsewhere\\02.mkv',{duration:10500})),0)
  assert.ok(clock.isInvalidated())
  assert.equal(when(clock,6750,episode(0,planned)),0)
})
test('no path verification permits only probable same-folder auto-next timing, never exposes a markable episode',()=>{
  const clock=new PlaybackClock(first,['01.mkv','02.mkv','03.mkv'])
  const without=(pos,file)=>episode(pos,file,{mediaPath:undefined})
  assert.equal(when(clock,0,without(6200,first)),0)
  assert.equal(when(clock,750,without(6950,first)),0)
  assert.equal(when(clock,1500,without(7700,first)),750)
  assert.equal(when(clock,2250,without(300,next)),0)
  assert.equal(when(clock,3000,without(1050,next)),0)
  assert.equal(when(clock,3750,without(1800,next)),0)
  assert.equal(when(clock,4500,without(2550,next)),750)
  assert.equal(clock.verifiedCurrentFile(),undefined)
})
test('case-insensitive duplicate titles and an early manual switch are ambiguous in filename-only mode',()=>{
  for(const [siblings,position] of [[['01.mkv','02.mkv','02.MKV'],7400],[['01.mkv','02.mkv'],1000]]){
    const clock=new PlaybackClock(first,siblings)
    when(clock,0,episode(position,first,{mediaPath:undefined}))
    assert.equal(when(clock,750,episode(0,next,{mediaPath:undefined})),0)
    assert.ok(clock.isInvalidated())
  }
})
test('a player returning verified paths pauses across missing-path packets and accepts a full-path caption when available',()=>{
  const clock=new PlaybackClock(first,['01.mkv','02.mkv'])
  when(clock,0,episode(1000,first));when(clock,750,episode(1750,first))
  assert.equal(when(clock,1500,episode(2500,first,{mediaPath:undefined})),0)
  assert.equal(when(clock,2250,episode(3250,first,{mediaPath:undefined,title:first+' - PotPlayer'})),0)
  assert.equal(when(clock,3000,episode(4000,first)),0)
  assert.equal(when(clock,3750,episode(4750,first)),750)
  assert.equal(clock.verifiedCurrentFile(),first)
})
