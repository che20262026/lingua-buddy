import type { ReactNode } from 'react'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Layout } from './components/Layout'
import { useApp } from './store/useAppStore'
import type { View } from './types'
import { createLazyPage } from './lib/lazyPage'

/* ------------------------------------------------------------------
 * [性能改造] 首屏核心三块静态 import，其余页面全部代码分割：
 *   静态 = 首页(Home) / 学习对话(Dialogue) / 词场首页(WordLabHome)
 *   其余 = React.lazy + Suspense（createLazyPage 带预取缓存，见 lazyPage.tsx）
 * 底栏 7 项、View state 机、PAGES 结构与 {PAGES[view]} 一字未动。
 * 冒烟多次「刷新」走 main.tsx 的 __LINGUA_REMOUNT__ 复用同一 React 实例，
 * 因此懒加载页面不会因重新 import bundle 产生双实例（React #321）。
 * ------------------------------------------------------------------ */
import { Home } from './pages/Home'
import { Dialogue } from './pages/Dialogue'
import { WordLabHome } from './pages/WordLabHome'

const Analysis = createLazyPage(() => import('./pages/Analysis').then((m) => ({ default: m.Analysis })))
const ScenarioDetail = createLazyPage(() => import('./pages/ScenarioDetail').then((m) => ({ default: m.ScenarioDetail })))
const Review = createLazyPage(() => import('./pages/Review').then((m) => ({ default: m.Review })))
const GrowthHub = createLazyPage(() => import('./pages/GrowthHub').then((m) => ({ default: m.GrowthHub })))
const Settings = createLazyPage(() => import('./pages/Settings').then((m) => ({ default: m.Settings })))
const Library = createLazyPage(() => import('./pages/Library').then((m) => ({ default: m.Library })))
const CultureHub = createLazyPage(() => import('./pages/CultureHub').then((m) => ({ default: m.CultureHub })))
const WordSession = createLazyPage(() => import('./pages/WordSession').then((m) => ({ default: m.WordSession })))
const Report = createLazyPage(() => import('./pages/Report').then((m) => ({ default: m.Report })))
const BookDetail = createLazyPage(() => import('./pages/BookDetail').then((m) => ({ default: m.BookDetail })))
const Reader = createLazyPage(() => import('./pages/Reader').then((m) => ({ default: m.Reader })))
const Seminar = createLazyPage(() => import('./pages/Seminar').then((m) => ({ default: m.Seminar })))
const ReadingProgress = createLazyPage(() => import('./pages/ReadingProgress').then((m) => ({ default: m.ReadingProgress })))
const WatchPage = createLazyPage(() => import('./pages/WatchPage').then((m) => ({ default: m.WatchPage })))
const PostWatch = createLazyPage(() => import('./pages/PostWatch').then((m) => ({ default: m.PostWatch })))
const CultureReview = createLazyPage(() => import('./pages/CultureReview').then((m) => ({ default: m.CultureReview })))
const DeckPicker = createLazyPage(() => import('./pages/DeckPicker').then((m) => ({ default: m.DeckPicker })))
const ErrorBook = createLazyPage(() => import('./pages/ErrorBook').then((m) => ({ default: m.ErrorBook })))
const ChinaTrackHome = createLazyPage(() => import('./pages/ChinaTrackHome').then((m) => ({ default: m.ChinaTrackHome })))
const ChinaUnitPage = createLazyPage(() => import('./pages/ChinaUnitPage').then((m) => ({ default: m.ChinaUnitPage })))
const FreeTalk = createLazyPage(() => import('./pages/FreeTalk').then((m) => ({ default: m.FreeTalk })))
const Query = createLazyPage(() => import('./pages/Query').then((m) => ({ default: m.Query })))
const CetExamLibrary = createLazyPage(() => import('./pages/CetExamLibrary').then((m) => ({ default: m.CetExamLibrary })))
const CetExamSession = createLazyPage(() => import('./pages/CetExamSession').then((m) => ({ default: m.CetExamSession })))

const PAGES: Record<View, ReactNode> = {
  home: <Home />,
  analysis: <Analysis />,
  scenario: <ScenarioDetail />,
  dialogue: <Dialogue />,
  report: <Report />,
  review: <Review />,
  /** [任务B] 成长 + 进度合并页：progress / growth / achievements 三个旧路径都渲染同一合并页 */
  progress: <GrowthHub />,
  settings: <Settings />,
  library: <Library />,
  bookDetail: <BookDetail />,
  reader: <Reader />,
  seminar: <Seminar />,
  readingProgress: <ReadingProgress />,
  cultureHub: <CultureHub />,
  watch: <WatchPage />,
  postWatch: <PostWatch />,
  cultureReview: <CultureReview />,
  /** [新增] 词场四个视图（WordReview 并入既有复习页的「词场」tab） */
  wordLab: <WordLabHome />,
  deckPicker: <DeckPicker />,
  wordSession: <WordSession />,
  errorBook: <ErrorBook />,
  /** [任务B] 成长/进度/成就 三个旧视图全部指向合并页 */
  growth: <GrowthHub />,
  achievements: <GrowthHub />,
  /** [China Learner Track] 两个新视图 */
  chinaTrack: <ChinaTrackHome />,
  chinaUnit: <ChinaUnitPage />,
  /** [新增] 大肥鱼自由对话：独立闲聊沙盒 */
  freeTalk: <FreeTalk />,
  /** [新增] 查询 Query：三 Tab 工具页，不占底部导航 */
  query: <Query />,
  /** [新增] CET 历年真题：两个视图，不占底部导航 */
  cetExamLibrary: <CetExamLibrary />,
  cetExamSession: <CetExamSession />,
}

/**
 * [全局错误边界 · 双层] 最外层终结白屏，内层保住离线功能。
 * 外层（screen）：任何未捕获异常都不会让应用变成一片空白；
 * 内层（inline）：罩在「当前页面内容」外面，只兜当前模块。
 * 配合 resetKey={view}：切换视图时自动清空错误状态。
 */
export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  )
}

function AppContent() {
  const { view, navigate } = useApp()
  return (
    <Layout>
      <ErrorBoundary
        variant="inline"
        resetKey={view}
        onExit={() => navigate('home')}
        exitLabel="返回首页"
      >
        {PAGES[view]}
      </ErrorBoundary>
    </Layout>
  )
}
