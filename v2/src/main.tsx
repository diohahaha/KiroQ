import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './App'
import './styles/tailwind.css'
import './styles/themes.css'
import './styles/global.css'
import './styles/interface.css'

// React 挂载后移除启动画面
document.getElementById('splash')?.remove()

const root = document.getElementById('root')
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  )
}
