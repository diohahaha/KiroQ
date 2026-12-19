import { nativeImage } from 'electron'

// Use a small OS thumbnail. Group similar colours so a single bright pixel
// cannot dominate a large area of softer colour.
export async function wallpaperAccent(file: string): Promise<string | null> {
  try {
    const image = await nativeImage.createThumbnailFromPath(file, { width: 48, height: 48 })
    const pixels = image.toBitmap()
    const bins = new Map<number, { sum: number[]; weight: number }>()
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] < 220) continue
      const rgb = [pixels[i + 2], pixels[i + 1], pixels[i]]
      const high = Math.max(...rgb), low = Math.min(...rgb)
      if (high < 45 || high - low < 20) continue
      const key = rgb.reduce((n, c) => n * 8 + (c >> 5), 0)
      const bin = bins.get(key) ?? { sum: [0, 0, 0], weight: 0 }
      const weight = (high - low) / 255
      bin.weight += weight
      rgb.forEach((c, index) => { bin.sum[index] += c * weight })
      bins.set(key, bin)
    }
    const best = [...bins.values()].sort((a, b) => b.weight - a.weight)[0]
    if (!best) return null
    const rgb = best.sum.map(c => c / best.weight)
    // Keep white button labels legible and lift very dark colours.
    const brightness = .299 * rgb[0] + .587 * rgb[1] + .114 * rgb[2]
    const scale = Math.min(116 / brightness, Math.max(1, 155 / Math.max(...rgb)))
    return '#' + rgb.map(c => Math.round(c * scale).toString(16).padStart(2, '0')).join('')
  } catch { return null }
}
