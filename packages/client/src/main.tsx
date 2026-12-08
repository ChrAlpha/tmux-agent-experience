import { render } from 'preact'
import './styles/layers.css'
import './styles/tokens.css'
import './styles/base.css'
import './ui/kit/kit.css'
import { start } from './store'
import { App } from './ui/App'
import { frame } from './ui/frame'
import { headsUp } from './ui/headsUp'

frame()
render(<App />, document.body)
start()
headsUp()
