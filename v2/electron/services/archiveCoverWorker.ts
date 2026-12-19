/** Isolated Electron utility entry. No image bytes, archives or media decoding in the main thread. */
import * as fs from 'node:fs'
import * as path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import * as yauzl from 'yauzl'
import { naturalSort } from '../../shared/sort'
import { MAX_ARCHIVE_SIZE, ABSOLUTE_MAX_SIZE } from './coverLimits'
import type { ImageCoverRequest, ImageCoverResult } from './coverLimits'

const IMAGE_RE = /\.(jpe?g|png|webp|bmp|gif|jfif|avif|tiff?)$/i
const FILE_LIMIT = 48 * 1024 * 1024
const XML_LIMIT = 2 * 1024 * 1024
const LIST_LIMIT = 24 * 1024 * 1024
const ENTRY_LIMIT = 60000
const LONG_EDGE = 600
const COMMAND_TIMEOUT = 15000
const ORIGINAL_FALLBACK_LIMIT = 8 * 1024 * 1024
const PIXEL_LIMIT = 40000000
let activeSignal: AbortSignal | undefined

function openZip(source: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(source, { lazyEntries: true, autoClose: false, validateEntrySizes: true }, (err, zip) => {
      if (err || !zip) reject(err || new Error('无法打开 ZIP')); else resolve(zip)
    })
  })
}

function listZip(zip: yauzl.ZipFile, select: (entry: yauzl.Entry) => boolean): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: yauzl.Entry[] = []
    let seen = 0
    const onEntry = (entry: yauzl.Entry) => {
      if (activeSignal?.aborted || ++seen > ENTRY_LIMIT) {
        done(new Error('压缩包条目数超出封面处理上限'))
        return
      }
      if (select(entry)) entries.push(entry)
      zip.readEntry()
    }
    const done = (err?: Error) => {
      zip.off('entry', onEntry)
      zip.off('end', done)
      zip.off('error', done)
      if (err) reject(err); else resolve(entries)
    }
    zip.on('entry', onEntry)
    zip.once('end', done)
    zip.once('error', done)
    zip.readEntry()
  })
}

function zipBytes(zip: yauzl.ZipFile, entry: yauzl.Entry, max: number): Promise<Buffer> {
  activeSignal?.throwIfAborted()
  if (entry.uncompressedSize <= 0 || entry.uncompressedSize > max) {
    return Promise.reject(new Error('图片或书籍清单超过处理上限'))
  }
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (err, stream) => {
      if (err || !stream) { reject(err || new Error('条目无法读取')); return }
      const chunks: Buffer[] = []
      let size = 0
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (activeSignal?.aborted) stream.destroy(new Error('封面任务已取消'))
        else if (size > max) stream.destroy(new Error('条目解压后超过处理上限'))
        else chunks.push(chunk)
      })
      stream.once('end', () => resolve(Buffer.concat(chunks, size)))
      stream.once('error', reject)
    })
  })
}

function attrs(tag: string): Record<string, string> {
  const values: Record<string, string> = Object.create(null)
  for (const match of tag.matchAll(/([\w:-]+)\s*=\s*(['"])([\s\S]*?)\2/g)) {
    values[match[1].toLowerCase()] = match[3].replace(/&(?:amp|quot|apos|lt|gt);/g, encoded =>
      ({ '&amp;': '&', '&quot;': '"', '&apos;': "'", '&lt;': '<', '&gt;': '>' } as Record<string, string>)[encoded])
  }
  return values
}

function epubRelative(base: string, href: string): string[] {
  const raw = href.split(/[?#]/, 1)[0]
  if (!raw || /^[a-z][\w+.-]*:/i.test(raw) || raw.startsWith('/')) return []
  const candidates = [raw]
  try { if (decodeURIComponent(raw) !== raw) candidates.push(decodeURIComponent(raw)) } catch { /* retain literal name */ }
  return candidates.map(name => path.posix.join(base, name))
    .filter(name => name !== '..' && !name.startsWith('../') && !name.startsWith('/'))
}

async function epubCover(zip: yauzl.ZipFile, entries: yauzl.Entry[]): Promise<Buffer | null> {
  const byName = new Map(entries.map(entry => [entry.fileName, entry]))
  const container = byName.get('META-INF/container.xml')
  if (!container) return null
  const containerXml = (await zipBytes(zip, container, XML_LIMIT)).toString('utf8')
  const rootTags = Array.from(containerXml.matchAll(/<(?:[\w.-]+:)?rootfile\b[^>]*>/gi), match => attrs(match[0]))
  const roots = rootTags.sort((a, b) => Number(b['media-type'] === 'application/oebps-package+xml') - Number(a['media-type'] === 'application/oebps-package+xml'))
  for (const root of roots) {
    if (!root['full-path']) continue
    for (const opfPath of epubRelative('', root['full-path'])) {
      const opf = byName.get(opfPath)
      if (!opf) continue
      const opfXml = (await zipBytes(zip, opf, XML_LIMIT)).toString('utf8')
      const tags = Array.from(opfXml.matchAll(/<(?:[\w.-]+:)?item\b[^>]*>/gi), match => attrs(match[0]))
      const coverId = Array.from(opfXml.matchAll(/<(?:[\w.-]+:)?meta\b[^>]*>/gi), match => attrs(match[0])).find(tag => tag.name?.toLowerCase() === 'cover')?.content
      const covers = tags.filter(tag => tag.properties?.split(/\s+/).includes('cover-image'))
      if (coverId) covers.push(...tags.filter(tag => tag.id === coverId))
      for (const cover of covers) {
        if (!cover.href) continue
        for (const key of epubRelative(path.posix.dirname(opfPath), cover.href)) {
          const img = byName.get(key)
          if (!img) continue
          try { return await zipBytes(zip, img, FILE_LIMIT) } catch { /* try valid fallback */ }
        }
      }
    }
  }
  return null
}

function run7z(cmd: string, args: string[], maxBuffer: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: COMMAND_TIMEOUT, maxBuffer, encoding: 'buffer', signal: activeSignal }, (error, stdout) => {
      if (error) reject(error); else resolve(stdout)
    })
  })
}

let sevenZip: string | null | undefined
async function findSevenZip(): Promise<string | null> {
  if (sevenZip !== undefined) return sevenZip
  for (const dir of process.platform === 'win32'
    ? [process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)']
    : ['/usr/bin', '/usr/local/bin', '/opt/homebrew/bin']) {
    try {
      const list = process.platform === 'win32'
        ? (await fs.promises.readdir(dir,{withFileTypes:true})).filter(e => e.isDirectory() && /7-?zip/i.test(e.name)).map(e => path.join(dir,e.name,'7z.exe'))
        : [path.join(dir,'7z')]
      for (const candidate of [process.env.KIROQ_7Z_PATH, ...list]) {
        if (!candidate) continue
        try { await fs.promises.access(candidate,fs.constants.X_OK); return (sevenZip = candidate) } catch { /* try next */ }
      }
    } catch { /* directory unavailable */ }
  }
  try {
    const found = (await run7z(process.platform === 'win32' ? 'where.exe' : 'which', ['7z'], 64 * 1024))
      .toString().split(/\r?\n/,1)[0].trim()
    return (sevenZip = found || null)
  } catch { return (sevenZip = null) }
}

async function sevenZipCover(source: string, warn: (msg: string) => void): Promise<Buffer | null> {
  const exe = await findSevenZip()
  if (!exe) { warn('未找到可用的 7-Zip'); return null }
  const listed = (await run7z(exe, ['l','-slt','-sccUTF-8','-p-','--',source], LIST_LIMIT)).toString('utf8')
  const candidates = listed.split(/\r?\n\r?\n/).map(block => ({
    name: /^Path = (.+)$/m.exec(block)?.[1].replace(/\r$/,'') || '',
    dir: /^Attributes = D/m.test(block) || /^Folder = \+/m.test(block),
    size: Number(/^Size = (\d+)$/m.exec(block)?.[1]),
  })).filter(entry => !entry.dir && entry.size > 0 && entry.size <= FILE_LIMIT && IMAGE_RE.test(entry.name))
    .sort((a,b) => naturalSort(a.name,b.name))
  for (const { name } of candidates) {
    activeSignal?.throwIfAborted()
    try {
      // -spd treats names literally. Never extract an untrusted filesystem path.
      const bytes = await run7z(exe, ['x','-so','-bd','-bb0','-spd','-sccUTF-8','-p-','--',source,name], FILE_LIMIT)
      if (bytes.length) return bytes
    } catch (e) {
      warn('7-Zip 条目无法读取；尝试下一张：' + (e as Error).message)
    }
  }
  return null
}

let ffmpeg: string | undefined
async function findFfmpeg(): Promise<string> {
  if (ffmpeg) return ffmpeg
  const file = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
  for (const base of [process.resourcesPath, process.cwd(), path.join(__dirname,'..')]) {
    if (!base) continue
    const candidate = path.join(base,'bin',file)
    try { await fs.promises.access(candidate,fs.constants.X_OK); return (ffmpeg = candidate) } catch { /* try next */ }
  }
  return (ffmpeg = file)
}

/** Preserve already-small common images byte-for-byte (including alpha and animation). */
function imageBounds(b: Buffer): { w:number; h:number } {
  let w = 0, h = 0
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.toString('ascii',12,16) === 'IHDR') {
    w = b.readUInt32BE(16); h = b.readUInt32BE(20)
  } else if (b.length >= 10 && /^GIF8[79]a$/.test(b.toString('ascii',0,6))) {
    w = b.readUInt16LE(6); h = b.readUInt16LE(8)
  } else if (b.length >= 26 && b.toString('ascii',0,2) === 'BM' && b.readUInt32LE(14) >= 40) {
    w = b.readInt32LE(18); h = Math.abs(b.readInt32LE(22))
  } else if (b.length >= 12 && b.readUInt16BE(0) === 0xffd8) {
    let offset = 2
    while (offset + 9 <= b.length && b[offset] === 0xff) {
      const marker = b[offset+1]
      if (marker === 0xff) { offset++; continue }
      if (marker === 0xda || marker === 0xd9 || marker === 0x00) break
      const len = b.readUInt16BE(offset+2)
      if (len < 2 || offset + 2 + len > b.length) break
      if (len >= 7 && marker >= 0xc0 && marker <= 0xcf && ![0xc4,0xc8,0xcc].includes(marker)) {
        h = b.readUInt16BE(offset+5); w = b.readUInt16BE(offset+7); break
      }
      offset += 2 + len
    }
  } else if (b.length >= 30 && b.toString('ascii',0,4) === 'RIFF' && b.toString('ascii',8,12) === 'WEBP') {
    const header = b.toString('ascii',12,16)
    if (header === 'VP8X') { w = 1+b.readUIntLE(24,3); h = 1+b.readUIntLE(27,3) }
    if (header === 'VP8L' && b[20] === 0x2f) { const wh = b.readUInt32LE(21); w=1+(wh&0x3fff); h=1+((wh>>>14)&0x3fff) }
    if (header === 'VP8 ' && b.readUIntLE(23,3) === 0x2a019d) { w=b.readUInt16LE(26)&0x3fff; h=b.readUInt16LE(28)&0x3fff }
  }
  return { w,h }
}

async function scaleImage(bytes: Buffer): Promise<Buffer> {
  activeSignal?.throwIfAborted()
  const { w,h } = imageBounds(bytes)
  if (w > 0 && h > 0 && w <= LONG_EDGE && h <= LONG_EDGE) return bytes
  const executable = await findFfmpeg()
  return new Promise((resolve, reject) => {
    const scale = "scale=w='min(600,iw)':h='min(600,ih)':force_original_aspect_ratio=decrease"
    const ff = spawn(executable, ['-hide_banner','-v','error','-nostdin','-threads','1','-filter_threads','1',
      '-max_alloc','134217728','-max_pixels',String(PIXEL_LIMIT),'-protocol_whitelist','pipe','-i','pipe:0','-vf',scale,
      '-an','-frames:v','1','-f','image2pipe','-c:v','mjpeg','-threads','1','-q:v','3','pipe:1'],
    { windowsHide:true, stdio:['pipe','pipe','ignore'], signal:activeSignal })
    const chunks: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => { ff.kill(); reject(new Error('缩放超时')) }, COMMAND_TIMEOUT)
    ff.stdin.on('error', () => { /* decoder may end before reading the whole file */ })
    ff.once('error', error => { clearTimeout(timer); reject(error) })
    ff.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 3 * 1024 * 1024) { ff.kill(); reject(new Error('缩放输出超过上限')) }
      else chunks.push(chunk)
    })
    ff.once('close', code => {
      clearTimeout(timer)
      if (code === 0 && size > 0 && size <= 3 * 1024 * 1024) resolve(Buffer.concat(chunks,size))
      else reject(new Error('解码器不支持该图片或无法缩放'))
    })
    ff.stdin.end(bytes)
  })
}

async function generate(job: ImageCoverRequest): Promise<ImageCoverResult> {
  const { source, kind, temporary, force } = job
  const warnings: string[] = []
  const warn = (m: string) => { if (warnings.length < 8) warnings.push(m.slice(0,400)) }
  const size = (await fs.promises.stat(source)).size
  const ext = path.extname(source).toLowerCase()
  if (force) sevenZip = undefined
  if (kind !== 'image' && ((!force && size > MAX_ARCHIVE_SIZE) || (kind === 'ebook' && size > ABSOLUTE_MAX_SIZE))) {
    return { status:'skip', warnings:['文件超过封面自动处理上限'] }
  }

  let bytes: Buffer | null = null
  if (kind === 'image') {
    if (size <= FILE_LIMIT) bytes = await fs.promises.readFile(source)
  } else if (kind === 'archive' || kind === 'ebook' && ext === '.epub') {
    if (ext === '.7z' || ext === '.rar') bytes = await sevenZipCover(source,warn)
    else {
      let zip: yauzl.ZipFile | undefined
      try {
        zip = await openZip(source)
        // Avoid an unobserved error if the archive reports issues between individual reads.
        zip.on('error', err => warn(String(err)))
        const entries = await listZip(zip,entry => kind === 'ebook' || IMAGE_RE.test(entry.fileName))
        if (kind === 'ebook') bytes = await epubCover(zip,entries)
        else {
          entries.sort((a,b) => naturalSort(a.fileName,b.fileName))
          for (const entry of entries) {
            try { bytes = await zipBytes(zip,entry,FILE_LIMIT); if (bytes.length) break }
            catch { warn('压缩包条目无法读取，已尝试下一张') }
          }
        }
      } catch (error) {
        warn(String(error))
      } finally { try { zip?.close() } catch { /* already closed */ } }
      if (!bytes && kind === 'archive') bytes = await sevenZipCover(source,warn)
    }
  }
  activeSignal?.throwIfAborted()
  if (!bytes?.length || bytes.length > FILE_LIMIT) return { status:'none', warnings }
  let cover: Buffer
  try { cover = await scaleImage(bytes) }
  catch (error) {
    activeSignal?.throwIfAborted()
    const { w,h } = imageBounds(bytes)
    if (bytes.length > ORIGINAL_FALLBACK_LIMIT || w * h > PIXEL_LIMIT) return { status:'skip', warnings:['原图超过封面解码上限'] }
    // Keep unsupported, bounded images available to Chromium as before.
    warn('封面缩放失败，保留原图片数据：' + (error as Error).message)
    cover = bytes
  }
  activeSignal?.throwIfAborted()
  await fs.promises.writeFile(temporary, cover, { flag:'wx', signal:activeSignal })
  return { status:'ok', warnings }
}

const port = process.parentPort
let current: { id:number; controller:AbortController } | undefined
port?.on('message', async event => {
  const data = event.data as ImageCoverRequest | { cancel:number }
  if ('cancel' in data) {
    if (current?.id === data.cancel) current.controller.abort()
    return
  }
  if (current) return
  const controller = new AbortController()
  current = { id:data.id, controller }
  activeSignal = controller.signal
  const deadline = setTimeout(() => controller.abort(),50000).unref()
  let result: ImageCoverResult
  try { result = await generate(data) }
  catch (error) {
    await fs.promises.unlink(data.temporary).catch(() => {})
    result = controller.signal.aborted ? { status:'retry', warnings:['封面任务超时或已取消'] }
      : { status:'none', warnings:[String(error).slice(0,400)] }
  } finally {
    clearTimeout(deadline)
    activeSignal = undefined
    current = undefined
  }
  port.postMessage({ id:data.id, result })
})
