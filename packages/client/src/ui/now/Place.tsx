import type { Computer } from '../../computer'
import { where } from '../../places'
import { go, recent, title } from '../../store'
import { DirChanges } from '../changes/Changes'
import { wide } from '../frame'
import { Button } from '../kit/Button'
import { Glyph } from '../kit/Glyph'
import { Island } from '../kit/Island'
import { Long, Meta } from '../kit/Meta'
import { Page, Stage } from '../shell/Frame'
import { ranAgo, uncommitted, useLeft } from './rows'

// PlaceView is a place agents left on computer c: its project and branch,
// what it left uncommitted and when an agent last ran there, what its work
// tree changed, and the ways to start an agent there again, or to resume
// one of the conversations agents had there. A link may name a place no
// list shows, as one an agent runs in again: it shows all the same.
export function PlaceView({ c, dir }: { c: Computer; dir: string }) {
  const l = recent.value.find((x) => x.c === c && x.place.dir === dir)
  const w = l?.w ?? where(dir, c.repoAt(dir))
  const left = useLeft(l)
  const starts = c.serves.value
  const start = () => go({ name: 'start', at: c.name, dir })
  const resume = () => go({ name: 'start', at: c.name, dir, resume: true })
  const facts = [
    w.branch && (
      <Long key="br" class="br mono">
        {w.branch}
      </Long>
    ),
    !!left?.n && <span class="dirty">{uncommitted(left)}</span>,
    l && ranAgo(l.place.at),
  ]
  if (wide.value)
    return (
      <Stage
        lens="changes"
        head={
          <>
            <span class="sh-g">
              <Glyph kind="place" />
            </span>
            <h2 class="sh-title">{w.name}</h2>
            <Meta
              class="sh-meta"
              parts={[
                ...facts,
                <Long key="on" class="sh-comp">
                  {title(c)}
                </Long>,
              ]}
            />
            <span class="sp" />
            {starts && (
              <>
                <Button icon="resume" onClick={resume}>
                  Resume…
                </Button>
                <Button kind="primary" icon="play" onClick={start}>
                  Start here
                </Button>
              </>
            )}
          </>
        }
      >
        <div class="lens-pane">
          <DirChanges c={c} dir={dir} />
        </div>
      </Stage>
    )
  return (
    <Page
      title={w.name}
      sub={<Meta class="" parts={facts} />}
      bottom={
        starts && (
          <Island class="p-actions">
            <Button icon="resume" onClick={resume}>
              Resume…
            </Button>
            <Button kind="primary" icon="play" onClick={start}>
              Start here
            </Button>
          </Island>
        )
      }
    >
      <div class="p-body">
        <DirChanges c={c} dir={dir} />
      </div>
    </Page>
  )
}
