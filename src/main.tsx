import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, Routes, Route } from 'react-router-dom'
import './index.css'
import App from './App.tsx'
import { AnnotationTool } from './components/AnnotationTool.tsx'
import { browserHealDeps, healIfUnstyled } from './engine/styleGuard'

// CSS が当たっていない（キャッシュ汚染など）なら、SW とキャッシュを捨てて 1 回だけ読み直す
{
  const heal = () => { void healIfUnstyled(browserHealDeps()); };
  if (document.readyState === 'complete') heal(); else window.addEventListener('load', heal, { once: true });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<App />} />
        <Route path="/annotate" element={<AnnotationTool />} />
      </Routes>
    </BrowserRouter>
  </StrictMode>,
)
