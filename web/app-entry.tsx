import { createRoot } from 'react-dom/client'
import { AgentVisualizer } from './components/agent-visualizer'
import { Mascots } from './components/agent-visualizer/mascots'
import { MASCOT_PATH } from './lib/mascots'
import './app/globals.css'

// Standalone CLI entry — no VS Code API, connects to relay via SSE
const rootElement = document.getElementById('root')
if (!rootElement) throw new Error('Root element #root not found')
const root = createRoot(rootElement)
root.render(window.location.pathname === MASCOT_PATH ? <Mascots /> : <AgentVisualizer />)
