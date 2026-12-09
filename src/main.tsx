import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { AppProvider } from './store/useAppStore'
import { ErrorBoundary } from './components/ErrorBoundary'
import './index.css'

/**
 * [全局错误边界] 根部兜底：连 AppProvider 自身初始化异常也不会白屏；
 * App.tsx 里还有一层主边界，负责罩住全部页面子树。两层都是纯 UI 结构。
 */
const tree = (
  <React.StrictMode>
    <ErrorBoundary>
      <AppProvider>
        <App />
      </AppProvider>
    </ErrorBoundary>
  </React.StrictMode>
)

let activeRoot = ReactDOM.createRoot(document.getElementById('root')!)
activeRoot.render(tree)

/**
 * [冒烟/刷新] 用同一个 React 实例重新挂载，让 AppProvider 重读 localStorage。
 * 生产环境永不调用；仅供冒烟的「模拟刷新」使用，避免重新 import bundle 造成
 * 页面 chunk 与 React 双实例（React #321）。
 */
;(globalThis as unknown as { __LINGUA_REMOUNT__?: (host: HTMLElement) => void }).__LINGUA_REMOUNT__ = (host) => {
  try { activeRoot.unmount() } catch { /* 首次挂载未完成时忽略 */ }
  activeRoot = ReactDOM.createRoot(host)
  activeRoot.render(tree)
}
