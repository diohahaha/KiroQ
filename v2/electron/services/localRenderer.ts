import { net, protocol } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'url'

// Keep the existing development origin so both launchers share UI preferences.
// Serve only the built UI inside Electron, without starting a listening server.
export const localOrigin = 'http://localhost:5173'
export function registerLocalRenderer(dist: string) {
  protocol.handle('http', request => {
    const url = new URL(request.url)
    if (url.origin !== localOrigin) {
      return net.fetch(request, { bypassCustomProtocolHandlers: true })
    }
    const asset = url.pathname === '/' ? '/index.html' : url.pathname
    if (asset !== '/index.html' && !/^\/assets\/[a-zA-Z0-9_-]+\.(js|css|woff2?|png|svg)$/.test(asset)) {
      return new Response(null, { status: 404 })
    }
    return net.fetch(pathToFileURL(join(dist, asset)).href)
  })
}
