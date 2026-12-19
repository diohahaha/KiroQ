/**
 * Bangumi API — 用 electron.net.fetch（走 Chromium 代理，解决国内超时）
 *
 * 搜索说明：
 * - 旧接口 /search/subject/{keyword} 的 type 参数写死 2（动画）会漏掉三次元
 *   真人特摄/日剧（如 假面骑士Amazons，subject 176974，type=6），所以同时搜 2 + 6。
 * - 新接口 POST /v0/search/subjects 支持 filter.type 数组，优先使用；失败再回退旧接口。
 * - 支持直接输入条目 ID / bgm.tv 链接（如 176974、https://bgm.tv/subject/176974）。
 */
import { ipcMain, net } from 'electron'
import * as path from 'path'
import * as fs from 'fs'
import { IPC } from '../../shared/types'

const API = 'https://api.bgm.tv'
const UA = 'KiroQ/2.0 (https://github.com/kiroq/kiroq)'

// 2 = 动画，6 = 三次元（真人剧/特摄/日剧等）
const SUBJECT_TYPES = [2, 6]

function jsonHeaders(): Record<string, string> {
  return {
    'User-Agent': UA,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  }
}

async function fetchJson(url: string, init?: RequestInit): Promise<any> {
  const resp = await net.fetch(url, {
    ...init,
    headers: { ...jsonHeaders(), ...(init?.headers as Record<string, string> | undefined) },
  })
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
  return resp.json()
}

async function downloadFile(url: string, savePath: string): Promise<boolean> {
  try {
    const resp = await net.fetch(url, {
      headers: { 'User-Agent': UA },
    })
    if (!resp.ok) return false
    const buf = await resp.arrayBuffer()
    fs.writeFileSync(savePath, Buffer.from(buf))
    return true
  } catch { return false }
}

function normalizeRating(r: any): number | null {
  if (typeof r === 'number') return r
  if (r?.score != null) return r.score
  return null
}

/** 把 v0 / 旧接口的字段统一成前端使用的格式 */
function normalizeSubject(item: any): any {
  return {
    id: item.id,
    name: item.name || '',
    name_cn: item.name_cn || item.name || '',
    image: (item.images || {}).large || '',
    summary: item.summary || '',
    air_date: item.date || item.air_date || '',
    eps: item.eps ?? item.eps_count ?? 0,
    rating: normalizeRating(item.rating),
    type: item.type ?? null,
  }
}

/** 从「176974」「https://bgm.tv/subject/176974」这类输入中解析条目 ID */
function parseSubjectId(input: string): number | null {
  const s = (input || '').trim()
  if (!s) return null
  if (/^\d{2,}$/.test(s)) return Number(s)
  const m = s.match(/(?:bgm\.tv|bangumi\.tv|bgmapi\.tv)\/subject\/(\d+)/i)
    || s.match(/\bsubject\/(\d+)/i)
  return m ? Number(m[1]) : null
}

async function getSubject(subjectId: number): Promise<any | null> {
  try {
    const item = await fetchJson(`${API}/v0/subjects/${subjectId}`)
    return normalizeSubject(item)
  } catch (e: any) {
    console.warn('[bangumi] getSubject error:', e.message)
    return null
  }
}

/** 新版搜索接口（支持一次搜多种类型） */
async function searchV0(keyword: string): Promise<any[]> {
  const resp = await fetchJson(`${API}/v0/search/subjects?limit=8`, {
    method: 'POST',
    body: JSON.stringify({
      keyword,
      sort: 'match',
      filter: { type: SUBJECT_TYPES },
    }),
  })
  return (resp.data || []).map(normalizeSubject)
}

/** 旧版搜索接口（逐个类型请求后合并；兼容老账号/老网络环境） */
async function searchLegacy(keyword: string): Promise<any[]> {
  const all: any[] = []
  for (const type of SUBJECT_TYPES) {
    try {
      const resp = await fetchJson(
        `${API}/search/subject/${encodeURIComponent(keyword)}?type=${type}&responseGroup=large&max_results=8`
      )
      for (const item of (resp.list || [])) all.push(normalizeSubject(item))
    } catch (e: any) {
      // 单个类型失败不影响另一个类型
      console.warn(`[bangumi] legacy search type=${type} error:`, e.message)
    }
  }
  return dedupe(all)
}

function dedupe(list: any[]): any[] {
  const seen = new Set<number>()
  return list.filter(it => {
    if (!it?.id || seen.has(it.id)) return false
    seen.add(it.id)
    return true
  })
}

/**
 * 生成搜索关键词变体：
 * 「假面骑士Amazons」→「假面骑士 Amazons」→「Amazons」→「假面骑士」
 * 有些条目中文名和英文名连写时，Bangumi 分词会匹配不到，拆开再搜能兜底。
 */
function keywordVariants(keyword: string): string[] {
  const base = keyword.trim().replace(/\s+/g, ' ')
  if (!base) return []
  const out: string[] = [base]

  const spaced = base
    .replace(/([\u3400-\u9fff])([A-Za-z0-9])/g, '$1 $2')
    .replace(/([A-Za-z0-9])([\u3400-\u9fff])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
  if (spaced !== base) out.push(spaced)

  const segs = base.match(/[\u3400-\u9fff]+|[A-Za-z][A-Za-z0-9'’:\-!&.]*/g) || []
  if (segs.length > 1) {
    const uniq = [...new Set(segs)].filter(s => s.length >= 2)
    // 英文/数字段一般辨识度更高，优先搜
    uniq.sort((a, b) => {
      const al = /^[A-Za-z]/.test(a) ? 1 : 0
      const bl = /^[A-Za-z]/.test(b) ? 1 : 0
      return bl - al || b.length - a.length
    })
    out.push(...uniq)
  }

  return [...new Set(out)].filter(Boolean).slice(0, 5)
}

async function search(keyword: string): Promise<any[]> {
  // 直接输入 ID / 链接：不搜索，直接取条目
  const sid = parseSubjectId(keyword)
  if (sid) {
    const item = await getSubject(sid)
    return item ? [item] : []
  }

  for (const kw of keywordVariants(keyword)) {
    // 优先新接口
    try {
      const results = await searchV0(kw)
      if (results.length) return dedupe(results).slice(0, 8)
    } catch (e: any) {
      console.warn('[bangumi] v0 search error:', e.message)
    }

    // 回退旧接口
    try {
      const results = await searchLegacy(kw)
      if (results.length) return results.slice(0, 8)
    } catch (e: any) {
      console.warn('[bangumi] legacy search error:', e.message)
    }
  }
  return []
}

export function registerBangumiIpc(): void {
  ipcMain.handle(IPC.BANGUMI_SEARCH, async (_e, keyword: string) => {
    console.log('[bangumi] search:', keyword)
    try {
      const results = await search(String(keyword || ''))
      console.log('[bangumi] found:', results.length)
      return results
    } catch (e: any) {
      console.warn('[bangumi] search error:', e.message)
      return []
    }
  })

  ipcMain.handle(IPC.BANGUMI_GET_SUBJECT, async (_e, subjectId: number) => {
    const sid = parseSubjectId(String(subjectId))
    if (!sid) return null
    return getSubject(sid)
  })

  ipcMain.handle(IPC.BANGUMI_DOWNLOAD_COVER, async (_e, url: string, saveDir: string) => {
    if (!url) return null
    const savePath = path.join(saveDir, `cover_${Date.now()}.jpg`)
    const ok = await downloadFile(url, savePath)
    return ok ? savePath : null
  })

  // 通用 JSON 抓取（自定义来源用）
  ipcMain.handle('generic:fetchJson', async (_e, url: string) => {
    try {
      return await fetchJson(url)
    } catch (e: any) {
      console.warn('[generic:fetchJson] failed:', e.message)
      return null
    }
  })
}
