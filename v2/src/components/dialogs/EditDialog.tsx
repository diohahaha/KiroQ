/**
 * 编辑番剧信息 — 搜索 + 数据来源管理
 */
import { useState, useEffect, useCallback } from 'react'
import { Modal } from '@/components/common/Modal'
import type { AnimeFolder } from '@shared/types'
import { STATUS_OPTIONS } from '@shared/types'
import { cleanSearchKeyword } from '@/utils/cleanName'

interface CustomSource { name: string; apiUrl: string }

interface SubjectRef {
  id: number | null
  kind: 'bare' | 'bgm' | 'other'
  host: string
  url: string
}

/**
 * 通用条目引用解析：
 * - 纯数字 ID
 * - Bangumi：https://bgm.tv/subject/<条目ID>
 * - MAL：https://myanimelist.net/anime/16498
 * - AniList：https://anilist.co/anime/16498
 * - 其他站点：取路径里最后一段数字 / ?id= 参数
 */
function parseSubjectRef(raw: string): SubjectRef | null {
  const s = (raw || '').trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return { id: Number(s), kind: 'bare', host: '', url: '' }

  let u: URL
  try { u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`) } catch { return null }
  const host = u.hostname.replace(/^www\./i, '').toLowerCase()
  if (!/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(host)) return null

  const kind: SubjectRef['kind'] =
    /(^|\.)(bgm\.tv|bangumi\.tv|bgmapi\.tv)$/i.test(host) ? 'bgm' : 'other'

  let id: number | null = null
  const pathMatch = u.pathname.match(/\/(?:subject|anime|manga|movie|tv|title|game|music|book|character|person)\/(\d+)/i)
    || u.pathname.match(/\/(\d+)(?:\/|$)/)
  if (pathMatch) id = Number(pathMatch[1])

  if (id == null) {
    for (const key of ['id', 'mal_id', 'anilist_id', 'subject_id', 'subjectid']) {
      const v = u.searchParams.get(key)
      if (v && /^\d+$/.test(v)) { id = Number(v); break }
    }
  }
  if (id == null) {
    const segs = u.pathname.split('/').filter(Boolean)
    for (let i = segs.length - 1; i >= 0; i--) {
      if (/^\d+$/.test(segs[i])) { id = Number(segs[i]); break }
    }
  }
  return { id, kind, host, url: s }
}

function resultList(raw: any): any[] {
  if (!raw) return []
  if (Array.isArray(raw)) return raw
  if (Array.isArray(raw.data)) return raw.data
  if (Array.isArray(raw.results)) return raw.results
  if (raw.data && typeof raw.data === 'object') return [raw.data]
  if (raw.results && typeof raw.results === 'object') return [raw.results]
  if (raw.id != null || raw.mal_id != null || raw.title || raw.name) return [raw]
  return []
}

function ratingValue(r: any): number | null {
  if (typeof r === 'number') return r
  if (r?.score != null) return r.score
  return null
}

/** 自定义来源字段映射：兼容 Jikan / AniList / 通用 JSON */
function mapCustomItem(item: any): any {
  return {
    id: item.mal_id ?? item.id ?? item.anime_id ?? null,
    name: item.title || item.name || '',
    name_cn: item.title_english || item.title || item.name_cn || item.name || '',
    image: item.images?.jpg?.large_image_url || item.images?.jpg?.image_url
      || (typeof item.image === 'string' ? item.image : '') || item.cover || '',
    summary: item.synopsis || item.summary || item.description || '',
    air_date: item.aired?.from?.slice(0, 10) || item.year || item.air_date || item.date || '',
    eps: item.episodes ?? item.eps ?? 0,
    rating: ratingValue(item.score ?? item.rating),
    url: item.url || item.link || item.siteUrl || item.site_url || '',
  }
}

function loadSources(): CustomSource[] {
  try { return JSON.parse(localStorage.getItem('kiroq-sources') || '[]') } catch { return [] }
}
function saveSources(s: CustomSource[]) {
  localStorage.setItem('kiroq-sources', JSON.stringify(s))
}

interface Props {
  open: boolean; folderPath: string | null; meta: AnimeFolder | null
  onSave: (partial: Partial<AnimeFolder>) => void; onClose: () => void
}

export function EditDialog({ open, folderPath, meta, onSave, onClose }: Props) {
  const [name, setName] = useState(''); const [desc, setDesc] = useState('')
  const [link, setLink] = useState(''); const [note, setNote] = useState('')
  const [rating, setRating] = useState(''); const [status, setStatus] = useState('')
  const [source, setSource] = useState('bangumi')
  const [cover, setCover] = useState('')
  const [bgmId, setBgmId] = useState<number | null>(null)
  const [linkLoading, setLinkLoading] = useState(false)
  const [linkError, setLinkError] = useState('')
  const [searchKw, setSearchKw] = useState('')
  const [searchResults, setSearchResults] = useState<any[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [customSources, setCustomSources] = useState<CustomSource[]>(loadSources)
  const [showManager, setShowManager] = useState(false)
  const [newName, setNewName] = useState('')
  const [newUrl, setNewUrl] = useState('')

  useEffect(() => {
    setName(meta?.name || '')
    setDesc(meta?.desc || '')
    setLink(meta?.link || '')
    setNote(meta?.note || '')
    setRating(meta?.rating != null ? String(meta.rating) : '')
    setStatus(meta?.status || '')
    setSource(localStorage.getItem('kiroq-last-source') || 'bangumi')
    setCover(meta?.cover || '')
    setBgmId(meta?.bgmId ?? null)
    setLinkLoading(false)
    setLinkError('')
    setSearchKw(meta?.name || folderPath?.split('\\').pop() || '')
    setSearchResults([])
    setSearchError('')
    setSearching(false)
    setShowManager(false)
    setCustomSources(loadSources())
  }, [open, folderPath, meta])

  // 记住上次选的数据来源
  useEffect(() => { localStorage.setItem('kiroq-last-source', source) }, [source])

  const doSearch = useCallback(async () => {
    if (!searchKw.trim()) return
    setSearching(true)
    setSearchError('')
    setLinkError('')
    setSearchResults([])
    try {
      const inputRef = parseSubjectRef(searchKw.trim())
      // 粘贴了 Bangumi 链接就按 Bangumi 搜，不受当前来源影响
      if (inputRef?.kind === 'bgm' && source !== 'bangumi') {
        setSource('bangumi')
        const results = await window.api.bangumiSearch(searchKw.trim())
        setSearchResults(results || [])
        if (!results || results.length === 0) setSearchError('没有找到该 Bangumi 条目')
        setSearching(false)
        return
      }
      if (source === 'bangumi' && inputRef?.kind === 'other') {
        setSearchError('检测到非 Bangumi 链接，请先在「数据来源」里切换到对应来源')
        setSearching(false)
        return
      }

      if (source === 'bangumi') {
        const raw = searchKw.trim()
        const ref = parseSubjectRef(raw)
        let results = await window.api.bangumiSearch(raw)
        // 原始关键词没结果时，再用清洗后的文件夹名兜底（去掉 [压制组] 1080p 等噪声）
        if ((!results || results.length === 0) && !ref) {
          const cleaned = cleanSearchKeyword(raw)
          if (cleaned && cleaned !== raw) {
            results = await window.api.bangumiSearch(cleaned)
          }
        }
        setSearchResults(results || [])
        if (!results || results.length === 0) {
          setSearchError(ref?.id
            ? `没有找到条目 ${ref.id}，请确认链接或 ID 是否正确`
            : '没有找到结果，换个关键词试试')
        }
      } else {
        const cs = customSources.find(s => s.name === source)
        if (!cs?.apiUrl) { setSearchError('该来源未配置 API 地址'); setSearching(false); return }
        const kw = searchKw.trim()
        const ref = parseSubjectRef(kw)
        // 配置了 {id} 时优先按条目 ID 直取，否则把 ID 当关键词搜
        const url = (ref?.id && cs.apiUrl.includes('{id}'))
          ? cs.apiUrl.replace('{id}', String(ref.id)).replace('{keyword}', encodeURIComponent(String(ref.id)))
          : cs.apiUrl.replace('{keyword}', encodeURIComponent(ref?.id ? String(ref.id) : kw))
        const rawData = await window.api.genericFetchJson(url)
        if (!rawData) { setSearchError('请求失败，请检查 API 地址'); setSearching(false); return }
        const list = resultList(rawData).map(mapCustomItem)
        if (list.length === 0) { setSearchError('没有找到结果'); setSearching(false); return }
        setSearchResults(list)
      }
    } catch (e: any) {
      setSearchError(`搜索失败：${e.message || '未知错误'}`)
    }
    setSearching(false)
  }, [searchKw, source, customSources])

  /**
   * 解析外部链接（按当前数据源）：
   * - Bangumi 源：ID / bgm.tv 链接 → 直接取条目；普通文字 → 搜索第一条
   * - 自定义源：ID / 任意站点链接 → 用该源 API（支持 {id} 时直取，否则按 ID 搜索）
   * - 自定义源输入普通文字 → 按关键词搜索第一条
   */
  const resolveLink = useCallback(async (rawInput?: string) => {
    const raw = (rawInput ?? link).trim()
    if (!raw) return
    setLinkLoading(true)
    setLinkError('')
    setSearchError('')
    try {
      const ref = parseSubjectRef(raw)
      // Bangumi 链接永远走 Bangumi；其他站点链接走自定义源；纯名字/ID 跟当前来源
      const useBangumi = ref?.kind === 'bgm' || (ref?.kind !== 'other' && source === 'bangumi')
      if (!useBangumi && source === 'bangumi') {
        setLinkError('检测到非 Bangumi 链接，请先在「数据来源」里切换到对应来源')
        return
      }
      let item: any = null

      if (useBangumi) {
        let id = ref?.id ?? null
        if (id == null) {
          // 不是 ID/链接，就当番剧名搜索
          const results = await window.api.bangumiSearch(raw)
          if (!results || results.length === 0) {
            setLinkError('没有找到对应条目，请检查链接或 ID')
            return
          }
          id = results[0]?.id ?? null
        }
        if (id == null) {
          setLinkError('无法从链接中识别条目 ID')
          return
        }
        item = (await window.api.bangumiGetSubject(id)) || null
        if (!item) {
          setLinkError(`没有找到条目 ${id}，请确认链接或 ID 是否正确`)
          return
        }
        setName(item.name_cn || item.name || name)
        setDesc(item.summary || desc)
        setLink(`https://bgm.tv/subject/${item.id}`)
        setBgmId(item.id)
        setSource('bangumi')
      } else {
        const cs = customSources.find(s => s.name === source)
        if (!cs?.apiUrl) {
          setLinkError('该数据来源未配置 API 地址')
          return
        }
        const url = (ref?.id && cs.apiUrl.includes('{id}'))
          ? cs.apiUrl.replace('{id}', String(ref.id)).replace('{keyword}', encodeURIComponent(String(ref.id)))
          : cs.apiUrl.replace('{keyword}', encodeURIComponent(ref?.id ? String(ref.id) : raw))
        const rawData = await window.api.genericFetchJson(url)
        if (!rawData) {
          setLinkError('请求失败，请检查该来源的 API 地址')
          return
        }
        const list = resultList(rawData).map(mapCustomItem)
        if (list.length === 0) {
          setLinkError('没有找到对应条目，请检查链接或 ID')
          return
        }
        item = list[0]
        setName(item.name_cn || item.name || name)
        setDesc(item.summary || desc)
        if (item.url) setLink(item.url)
        else if (ref?.kind === 'other') setLink(raw)
        setBgmId(null)
      }

      if ((item.rating ?? 0) > 0) setRating(String(item.rating))
      if (item.image && folderPath) {
        const coverPath = await window.api.bangumiDownloadCover(item.image, folderPath)
        if (coverPath) setCover(coverPath)
      }
    } catch (e: any) {
      setLinkError(`获取失败：${e.message || '未知错误'}`)
    } finally {
      setLinkLoading(false)
    }
  }, [link, name, desc, folderPath, source, customSources])

  const applyBangumi = useCallback(async (match: any) => {
    // 只有 Bangumi 才调 getSubject 拿完整信息，其他来源直接用搜索结果
    const item = source === 'bangumi'
      ? ((await window.api.bangumiGetSubject(match.id)) || match)
      : match
    setName(item.name_cn || item.name || name)
    setDesc(item.summary || desc)
    setLink(source === 'bangumi' ? `https://bgm.tv/subject/${item.id}` : (match.url || ''))
    setBgmId(source === 'bangumi' ? item.id : null)
    setLinkError('')
    if ((item.rating ?? 0) > 0) setRating(String(item.rating))
    setSearchResults([])
    setSearchError('')
    // 下载封面（异步，不阻塞）
    let coverPath = null
    if (item.image && folderPath) {
      coverPath = await window.api.bangumiDownloadCover(item.image, folderPath)
    }
    onSave({
      name: item.name_cn || item.name || name,
      desc: item.summary || desc,
      link: source === 'bangumi' ? `https://bgm.tv/subject/${item.id}` : (match.link || match.url || ''),
      rating: item.rating ?? null,
      cover: coverPath || undefined,
      bgmId: source === 'bangumi' ? item.id : null,
      source,
      fetched: true,
    })
    onClose()
  }, [name, desc, folderPath, source, onSave, onClose, customSources])

  const addSource = () => {
    const n = newName.trim()
    if (!n) return
    const updated = [...customSources.filter(s => s.name !== n), { name: n, apiUrl: newUrl.trim() }]
    setCustomSources(updated)
    saveSources(updated)
    setNewName('')
    setNewUrl('')
  }

  const removeSource = (name: string) => {
    const updated = customSources.filter(s => s.name !== name)
    setCustomSources(updated)
    saveSources(updated)
    if (source === name) setSource('bangumi')
  }

  const handleSave = () => {
    const ref = parseSubjectRef(link)
    const nextBgmId = source === 'bangumi'
      ? (ref?.id ?? (link.trim() ? bgmId : null))
      : (ref?.kind === 'bgm' ? ref.id : null)
    onSave({ name: name.trim(), desc: desc.trim(), link: link.trim(), note: note.trim(), rating: rating ? parseFloat(rating) : null, status: status as AnimeFolder['status'], source, cover: cover || undefined, bgmId: nextBgmId, fetched: true })
    onClose()
  }

  return (
    <Modal open={open} onClose={onClose} className="w-[580px]" closeOnOverlay={false}>
      <div className="p-6 space-y-4 max-h-[85vh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold" style={{ color: 'var(--kq-text-primary)' }}>编辑番剧信息</h3>
          <button onClick={onClose} className="text-sm hover:opacity-70 px-1" style={{ color: 'var(--kq-text-dim)' }}>✕</button>
        </div>

        {/* 搜索栏 */}
        <div className="flex gap-2 p-3 rounded-lg" style={{ backgroundColor: 'var(--kq-bg-nav)' }}>
          <input value={searchKw} onChange={e => setSearchKw(e.target.value)}
            placeholder={source === 'bangumi'
              ? '番剧名 / bgm.tv 链接 / 条目 ID'
              : `番剧名 / ${source} 条目链接 / 条目 ID`}
            onKeyDown={e => e.key === 'Enter' && doSearch()}
            className="flex-1 px-2 py-1.5 text-xs rounded border outline-none"
            style={{ backgroundColor: 'var(--kq-bg-card)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
          {searchKw && (
            <button onClick={() => { setSearchKw(''); setSearchResults([]); setSearchError('') }}
              className="text-xs hover:opacity-70 px-1" style={{ color: 'var(--kq-text-dim)' }}>✕</button>
          )}
          <button onClick={doSearch} disabled={searching}
            className="px-3 py-1.5 text-xs rounded text-white font-medium"
            style={{ backgroundColor: 'var(--kq-accent)' }}>
            {searching ? '搜索中…' : '🔍 搜索'}
          </button>
        </div>

        {/* 搜索错误 */}
        {searchError && (
          <div className="text-xs px-2 py-1 rounded" style={{ color: '#cc6666', backgroundColor: 'var(--kq-bg-nav)' }}>{searchError}</div>
        )}

        {/* 搜索结果 */}
        {searchResults.length > 0 && (
          <div className="space-y-px border rounded overflow-hidden max-h-[200px] overflow-y-auto" style={{ borderColor: 'var(--kq-border)' }}>
            {searchResults.map((item: any, i: number) => (
              <div key={item.id} className="flex items-center gap-3 px-3 py-2 text-xs cursor-pointer select-none transition-colors"
                style={{ backgroundColor: i % 2 === 0 ? 'var(--kq-row-even)' : 'var(--kq-row-odd)' }}
                onMouseEnter={e => { e.currentTarget.style.backgroundColor = 'var(--kq-row-hover)' }}
                onMouseLeave={e => { e.currentTarget.style.backgroundColor = i % 2 === 0 ? 'var(--kq-row-even)' : 'var(--kq-row-odd)' }}
                onClick={() => applyBangumi(item)}>
                {item.image && <img src={item.image} alt="" className="w-10 h-14 rounded object-cover shrink-0" />}
                <div className="flex-1 min-w-0">
                  <div className="font-medium truncate" style={{ color: 'var(--kq-text-primary)' }}>{item.name_cn || item.name}</div>
                  <div style={{ color: 'var(--kq-text-dim)' }}>
                    {[item.air_date, item.eps > 0 && `${item.eps}话`, item.rating > 0 && `⭐${item.rating}`, item.type === 6 && '三次元'].filter(Boolean).join('  ·  ')}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 表单 */}
        <div className="space-y-3">
          <div>
            <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>显示名称</label>
            <input value={name} onChange={e => setName(e.target.value)}
              className="w-full mt-1 px-3 py-2 rounded-md text-sm border outline-none"
              style={{ backgroundColor: 'var(--kq-bg-nav)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
          </div>
          <div>
            <div className="flex items-center justify-between">
              <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>外部链接</label>
              <span className="text-[10px]" style={{ color: 'var(--kq-text-dim)' }}>
                {source === 'bangumi'
                  ? '支持 bgm.tv 链接或条目 ID'
                  : `支持 ${source} 条目链接或 ID`}
              </span>
            </div>
            <div className="flex gap-2 mt-1">
              <input value={link} onChange={e => { setLink(e.target.value); setLinkError('') }}
                placeholder={source === 'bangumi'
                  ? 'https://bgm.tv/subject/… 或条目 ID'
                  : `${source} 条目链接或条目 ID`}
                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); resolveLink() } }}
                onPaste={e => {
                  const text = e.clipboardData.getData('text')
                  if (parseSubjectRef(text)?.id) { e.preventDefault(); setLink(text); resolveLink(text) }
                }}
                className="flex-1 px-3 py-2 rounded-md text-sm border outline-none"
                style={{ backgroundColor: 'var(--kq-bg-nav)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
              <button onClick={() => resolveLink()} disabled={linkLoading || !link.trim()}
                className="px-3 py-2 text-xs rounded-md text-white shrink-0"
                style={{ backgroundColor: 'var(--kq-accent)', opacity: linkLoading || !link.trim() ? 0.6 : 1 }}>
                {linkLoading ? '获取中…' : '获取信息'}
              </button>
            </div>
            {linkError && <div className="text-xs mt-1" style={{ color: '#cc6666' }}>{linkError}</div>}
          </div>
          <div className="flex gap-4">
            <div className="flex-1">
              <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>评分 (0-10)</label>
              <input value={rating} onChange={e => setRating(e.target.value)} placeholder="8.5"
                className="w-full mt-1 px-3 py-2 rounded-md text-sm border outline-none"
                style={{ backgroundColor: 'var(--kq-bg-nav)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
            </div>
            <div className="flex-1">
              <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>备注</label>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="随便写点什么…"
                className="w-full mt-1 px-3 py-2 rounded-md text-sm border outline-none"
                style={{ backgroundColor: 'var(--kq-bg-nav)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
            </div>
          </div>
          <div>
            <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>简介</label>
            <textarea value={desc} onChange={e => setDesc(e.target.value)} rows={4}
              className="w-full mt-1 px-3 py-2 rounded-md text-sm border outline-none resize-none"
              style={{ backgroundColor: 'var(--kq-bg-nav)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
          </div>
          <div>
            <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>标签</label>
            <div className="flex gap-2 mt-1 flex-wrap">
              {STATUS_OPTIONS.filter(s => s.key).map(s => (
                <button key={s.key} onClick={() => setStatus(s.key === status ? '' : s.key)}
                  className="px-3 py-1 text-xs rounded-full border-2 transition-colors"
                  style={{ backgroundColor: s.key === status ? 'var(--kq-accent)' : 'transparent', borderColor: s.key === status ? 'var(--kq-accent)' : 'var(--kq-border)', color: s.key === status ? '#fff' : 'var(--kq-text-dim)' }}>
                  {s.emoji} {s.label}
                </button>
              ))}
            </div>
          </div>
          {/* 封面图片 */}
          <div>
            <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>封面图片</label>
            <div className="flex items-center gap-2 mt-1">
              <button onClick={async () => { const p = await window.api.pickImage(); if (p) setCover(p) }}
                className="px-3 py-1.5 text-xs rounded border hover:opacity-80"
                style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}>选择图片</button>
              <span className="text-xs truncate" style={{ color: 'var(--kq-text-dim)' }}>
                {cover ? (cover.length > 40 ? '…' + cover.slice(-38) : cover) : '未选择'}
              </span>
              {cover && (
                <button onClick={() => setCover('')}
                  className="w-5 h-5 rounded-full flex items-center justify-center text-[10px] hover:opacity-70 shrink-0"
                  style={{ backgroundColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} title="清除封面">✕</button>
              )}
            </div>
          </div>

          {/* 数据来源 + 管理 */}
          <div>
            <div className="flex items-center gap-2">
              <label className="text-xs" style={{ color: 'var(--kq-text-dim)' }}>数据来源</label>
              <button onClick={() => setShowManager(!showManager)}
                className="text-xs underline hover:opacity-70" style={{ color: 'var(--kq-text-dim)' }}>
                {showManager ? '关闭' : '管理'}
              </button>
            </div>
            <select value={source} onChange={e => setSource(e.target.value)}
              className="w-full mt-1 px-3 py-2 rounded-md text-sm border outline-none cursor-pointer"
              style={{ backgroundColor: 'var(--kq-bg-nav)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}>
              <option value="bangumi">Bangumi</option>
              {customSources.map(s => (
                <option key={s.name} value={s.name}>{s.name}</option>
              ))}
            </select>
          </div>

          {/* 来源管理面板 */}
          {showManager && (
            <div className="p-3 rounded-lg space-y-2" style={{ backgroundColor: 'var(--kq-bg-nav)' }}>
              <div className="text-xs font-medium" style={{ color: 'var(--kq-text-dim)' }}>管理数据来源</div>
              {/* 已有来源列表 */}
              {customSources.length > 0 && (
                <div className="space-y-1">
                  {customSources.map(s => (
                    <div key={s.name} className="flex items-center gap-2 text-xs">
                      <span style={{ color: 'var(--kq-text-primary)' }}>{s.name}</span>
                      <span className="truncate" style={{ color: 'var(--kq-text-dim)' }}>{s.apiUrl || '（使用内置 API）'}</span>
                      <div className="flex-1" />
                      <button onClick={() => removeSource(s.name)}
                        className="text-xs hover:opacity-70" style={{ color: '#cc6666' }}>删除</button>
                    </div>
                  ))}
                </div>
              )}
              {/* 添加新来源 */}
              <div className="flex gap-2">
                <input value={newName} onChange={e => setNewName(e.target.value)}
                  placeholder="来源名称"
                  className="flex-1 px-2 py-1 text-xs rounded border outline-none"
                  style={{ backgroundColor: 'var(--kq-bg-card)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
                <input value={newUrl} onChange={e => setNewUrl(e.target.value)}
                  placeholder="API 地址（支持 {keyword} / {id}）"
                  className="flex-[2] px-2 py-1 text-xs rounded border outline-none"
                  style={{ backgroundColor: 'var(--kq-bg-card)', borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }} />
                <button onClick={addSource}
                  className="px-2 py-1 text-xs rounded text-white shrink-0"
                  style={{ backgroundColor: 'var(--kq-accent)' }}>添加</button>
              </div>
              <div className="text-[10px] leading-relaxed" style={{ color: 'var(--kq-text-dim)' }}>
                {'{keyword} 替换成搜索词；{id} 替换成条目 ID。配置了 {id} 后，外部链接可以直接按 ID 获取详情。'}
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-3 pt-2">
          <button onClick={onClose} className="px-4 py-2 text-sm rounded-md border"
            style={{ borderColor: 'var(--kq-border)', color: 'var(--kq-text-primary)' }}>取消</button>
          <button onClick={handleSave} className="px-4 py-2 text-sm rounded-md text-white font-medium"
            style={{ backgroundColor: 'var(--kq-accent)' }}>保存</button>
        </div>
      </div>
    </Modal>
  )
}
