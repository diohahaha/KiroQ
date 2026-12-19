type DataMap = Record<string, unknown>
const object = (v: unknown): v is DataMap => v !== null && typeof v === 'object' && !Array.isArray(v)
const string = (v: unknown) => typeof v === 'string'
const boolean = (v: unknown) => typeof v === 'boolean'
const number = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0
const strings = (v: unknown) => Array.isArray(v) && v.every(string)
const record = (v: unknown, each: (item: unknown) => boolean) => object(v) && Object.values(v).every(each)
const type = (v: DataMap, key: string, valid: (value: unknown) => boolean) => !(key in v) || valid(v[key])
const numberMap = (v: unknown) => record(v, number)
const listMap = (v: unknown) => record(v, strings)
const nullableNumber = (v: unknown) => v === null || typeof v === 'number' && Number.isFinite(v)

const meta = (v: unknown, image: boolean) => object(v) &&
  ['path','name','desc','cover','note'].every(k => type(v, k, string)) &&
  type(v,'addedAt',number) &&
  (image ?
    type(v,'tags',strings) && type(v,'fileViewMode',string) :
    type(v,'status',string) && type(v,'manualWatched',boolean) &&
    type(v,'rating',nullableNumber) && type(v,'videoViewMode',string))

const shared = (v: DataMap, image: boolean) => string(v.root) &&
  type(v,'folderMeta',value => record(value,item => meta(item,image))) &&
  type(v,'addedTime',numberMap) && ['pinned','hidden'].every(k => type(v,k,strings)) &&
  type(v,'sortKey',string) && type(v,'sortKey2',value => value === null || string(value)) &&
  ['sortDesc','sortDesc2'].every(k => type(v,k,boolean))

function version(v: DataMap): 'valid' | 'invalid' | 'unsupported' {
  if (!('version' in v) || v.version === 1) return 'valid'
  return 'unsupported'
}

export function validateVideoData(v: unknown): 'valid' | 'invalid' | 'unsupported' {
  if (!object(v)) return 'invalid'
  const schema = version(v)
  if (schema !== 'valid') return schema
  if (!shared(v,false) || !['watched','lastWatchedTime','videoDurations'].some(k => k in v)) return 'invalid'
  return type(v,'watched',listMap) && type(v,'lastWatchedTime',numberMap) &&
    type(v,'videoDurations',numberMap) && type(v,'actualPlaybackMs',n => number(n) && Number.isSafeInteger(n)) ? 'valid' : 'invalid'
}

export function validateImageData(v: unknown): 'valid' | 'invalid' | 'unsupported' {
  if (!object(v)) return 'invalid'
  const schema = version(v)
  if (schema !== 'valid') return schema
  if (!shared(v,true) ||
      !['folderWatched','fileWatched','fileTags','lastOpened','tagDefs','typeFilter','autoFilterEmpty','filterKeywords'].some(k => k in v))
    return 'invalid'
  return type(v,'folderWatched',strings) && ['fileWatched','fileTags'].every(k => type(v,k,listMap)) &&
    type(v,'lastOpened',numberMap) && type(v,'autoFilterEmpty',boolean) && type(v,'filterKeywords',string) &&
    type(v,'typeFilter',f => object(f) && ['image','archive','ebook','video','other'].every(k => type(f,k,boolean))) &&
    type(v,'tagDefs',tags => Array.isArray(tags) && tags.every(t => object(t) && string(t.id) && string(t.label)
      && string(t.color) && (t.type === 'text' || t.type === 'color'))) ? 'valid' : 'invalid'
}
