import { useEffect, useState } from 'react'

export function useLibraryView(library: 'video' | 'image') {
  const key = 'kq-library-view-' + library
  const [mode, setMode] = useState<'grid' | 'list'>(() =>
    localStorage.getItem(key) === 'list' ? 'list' : 'grid'
  )
  useEffect(() => { localStorage.setItem(key, mode) }, [key, mode])
  return [mode, setMode] as const
}
