import { render } from 'preact'
import './styles/layers.css'
import './styles/tokens.css'
import './styles/base.css'
import './ui/kit/kit.css'
import { start } from './store'
import { App } from './ui/App'
import { frame } from './ui/frame'
import { headsUp } from './ui/headsUp'

// Safari shows what is pressed (:active) only under a listener for
// touches; one that does nothing, and never holds up a scroll, is enough.
document.addEventListener('touchstart', () => {}, { passive: true })
frame()
render(<App />, document.body)
start()
headsUp()
