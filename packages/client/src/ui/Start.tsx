import { Choice } from './kit/Choice'
import { useGrow } from './kit/grow'
import './Start.css'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { agentName } from '../agents'
import type { Computer } from '../computer'
import type { Action, ResumeDoc, StartDoc } from '../contract'
import { explain } from '../explain'
import { tilde, where } from '../places'
import { hash, type Route } from '../route'
import { after, derive, missing, opening, type Pin, type Sheet, settle, templateName, type Who } from '../start'
import {
  computers,
  go,
  holding,
  instanceOf,
  kept as keptAt,
  later,
  named,
  startEdits,
  startText,
  title,
} from '../store'
import { DirPicker } from './DirPicker'
import { Button } from './kit/Button'
import { Notice } from './kit/Notice'
import { Header, Screen, Scroll } from './kit/Screen'
import { Dots, State } from './kit/State'
import { useVisit } from './visit'
import { wide } from './wide'

const pin = (c: Computer): Pin => {
  const instance = instanceOf(c)
  return { c, ...(instance ? { instance } : {}) }
}

/** What the person was told went wrong: a sheet to mend, at the field to mend, or a start that failed. */
interface Told {
  text: string
  failed: boolean
  at?: string
}

// Start starts an agent on a computer, in a window of its own beside tmag
// serve's, in a directory the person chooses, with an agent the computer
// has or a template the person set there, and gives it a first prompt as
// send does; or opens an agent's own picker of the conversations it can
// resume, on the screen of its pane, where the person picks one. It works on
// the computer its link names, once that one said it starts agents, and only
// there; for a link that names neither a computer nor a directory, on the
// one that serves the page where it starts agents, else the first that
// does. What it first shows (the computer, then the directory once the
// computer said where its agents ran, and the agent once it said which it
// has) it keeps until the person changes it, and from the person's first
// act on it. If the computer it shows changes what it is while it is open,
// or the page moves its link to another address, it starts nothing until
// the person starts over: it never turns to another computer by itself.
export function Start({ at, dir: linked }: { at: string; dir?: string }) {
  const all = computers.value
  const able = all.filter((x) => x.can('start'))
  const [s, setSheet] = useState<Sheet>(() => opening(at, linked))
  const set = (part: Partial<Sheet>) => setSheet((now) => ({ ...now, ...part }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Told | null>(null)
  // How many times the person was told what is wrong: each telling is said anew.
  const [told, setTold] = useState(0)
  // The session a start that ended in part made, on the instance it started on.
  const [started, setStarted] = useState<{ go: Route; of: Computer; instance?: string } | null>(null)
  // How many times the person turned to another computer: a start begun
  // before the last turn ends in the bar, not on the sheet of another.
  const turned = useRef(0)
  // A start can take a while: what it ends in goes to the sheet while the
  // person stays on it, and to a bar once they left it.
  const visit = useVisit()
  const form = useId()
  const ids = {
    computer: `${form}-computer`,
    where: `${form}-where`,
    dir: `${form}-dir`,
    branch: `${form}-branch`,
    agent: `${form}-agent`,
    template: `${form}-template`,
    resume: `${form}-resume`,
    prompt: `${form}-prompt`,
  }
  // What the person is told to mend takes them to it, each time it is told.
  useLayoutEffect(() => {
    if (error?.at) document.getElementById(error.at)?.focus()
  }, [error])

  // Another start link opens another sheet. One the page moved, as it forgot
  // the address it named as another of a computer it works with, is a sheet
  // whose computers changed.
  const moved = at !== s.at || linked !== s.linked
  const rewritten = moved && linked === s.linked && !named(s.at) && keptAt(s.at) === at
  const over = () => {
    turned.current++
    setSheet(opening(at, linked))
    setError(null)
    setStarted(null)
  }
  useLayoutEffect(() => {
    if (!moved) return
    if (rewritten) {
      turned.current++
      set({ at, changed: true })
    } else over()
  })

  const routed = named(at)
  const strict = !!at || !!linked
  const p = s.pinned
  // The computer it pinned, while the page works with it and it is the same instance.
  const kept = p && all.includes(p.c) && instanceOf(p.c) === p.instance ? p.c : undefined
  const name = p
    ? kept?.name
    : routed?.can('start')
      ? routed.name
      : strict
        ? routed && !routed.info.value
          ? null
          : undefined
        : able[0]?.name
  const c = able.find((x) => x.name === name)
  // The sheet keeps the computer it shows, and the directory and agent once
  // the computer said where its agents ran and which it has; never a
  // directory it does not show yet.
  useEffect(() => {
    // A sheet whose computer changed stays so, whatever comes at its address.
    if (p && !kept && !s.changed) return set({ changed: true })
    if (!c || moved || s.changed) return
    if (!s.pinned) return set({ pinned: pin(c) })
    const d = derive(c, s)
    const part = d.pending ? {} : settle(s, d)
    if (Object.keys(part).length) set(part)
  })

  const header = (meta?: string) => <Header title="New agent" meta={meta} up={!wide.value} />

  if (s.changed || (p && !kept)) {
    return (
      <Screen class="start" header={header()}>
        <Scroll>
          <State
            title="The computers changed while this sheet was open"
            action={
              <Button kind="filled" onClick={over}>
                Start over
              </Button>
            }
          >
            {p && !kept
              ? `${p.c.name ? `/${p.c.name}/` : location.host} is not the computer it showed any more. `
              : 'The page moved its link to another address of the same computer. '}
            It starts nothing there until you look again. Your first prompt stays.
          </State>
        </Scroll>
      </Screen>
    )
  }

  if (!c) {
    const waits = name === null ? routed : strict || p ? undefined : all.find((x) => !x.info.value)
    return (
      <Screen class="start" header={header()}>
        <Scroll>
          {waits ? (
            <State kind="loading">
              Asking {title(waits)} what it serves…{waits.problem.value ? ` ${explain(waits.problem.value)}` : ''}
            </State>
          ) : routed?.info.value && !routed.info.value.instance ? (
            <State title={`${title(routed)} does not say which computer it is`}>The page starts no agent there.</State>
          ) : routed ? (
            <State title={`tmag on ${title(routed)} is older than tmag start`}>
              The page starts no agent there{linked ? ` in ${linked}` : ''}. Update tmag on it to start agents from
              here.
            </State>
          ) : (
            <State title="No computer starts agents">
              The tmag of each computer the page works with is older than tmag start.
            </State>
          )}
        </Scroll>
      </Screen>
    )
  }

  const several = all.length > 1
  const d = derive(c, s)
  const { home, value, dir, agents, who, offer, pending } = d
  const open = s.opened ?? !value
  const repo = dir.startsWith('/') ? c.repoAt(dir) : undefined
  const lists = c.can('dirs')
  // The agent's own picker of conversations is offered where tmag says it
  // opens one for the agent that runs, by its name or a template's.
  const resumed = s.resume && !!offer?.resume
  // A worktree is offered where the directory is in a repository, or where
  // the computer does not say whether it is; one the person asked for stays,
  // for them to take back. A resume takes none, and its box stays where it
  // is, out of use, so that the box that asked for the resume, under it,
  // stays under the person's finger.
  const offered = !!repo || !lists || s.branch !== null
  const templates = c.places.value.value?.templates ?? []
  const text = startText.value
  // Until it said whether a directory is one, the sheet does not start an
  // agent there.
  const listed = lists && dir.startsWith('/') ? c.dirOf(dir).value : undefined
  const checking = !!listed && !listed.value && !listed.error
  // What the person does on the sheet keeps what it shows, and takes away
  // what they were told to mend: Start tells it again if it still holds.
  const act = (part: Partial<Sheet> = {}) => {
    set({ ...settle(s, d), ...part })
    if (error && !error.failed) setError(null)
  }
  // The session a start made in part opens at the address the page keeps of
  // the instance it started on.
  const madeOn = started ? holding(started.instance, started.of) : undefined
  const madeAt = started && 'at' in started.go && madeOn ? { ...started.go, at: madeOn.name } : undefined
  const tell = (problem: Told) => {
    setError(problem)
    setTold((n) => n + 1)
  }

  async function submit(ev: Event) {
    ev.preventDefault()
    if (!c || !who) return
    const tpl = 'template' in who ? who.template || s.template.trim() : ''
    const worktree = resumed ? '' : (s.branch?.trim() ?? '')
    const mend = (text: string, at: string): Told => ({ text, failed: false, at })
    const problem = !dir.startsWith('/')
      ? mend('Choose a directory, or give it as an absolute path.', ids.dir)
      : lists && missing(c, dir)
        ? mend(`${tilde(dir, home)} is no directory on ${title(c)}.`, ids.dir)
        : 'template' in who && !templateName.test(tpl)
          ? mend(
              'A template is named by lowercase letters, digits, - and _, as @tmag-start-NAME names it.',
              ids.template,
            )
          : !resumed && s.branch !== null && !worktree
            ? mend('Name the branch its worktree is for.', ids.branch)
            : undefined
    if (problem) return tell(problem)
    act()
    const prompt = !resumed && text.trim() ? text : ''
    const action: Action = {
      verb: 'start',
      ...('template' in who ? { template: tpl } : { agent: who.agent }),
      dir,
      ...(resumed ? { resume: true } : {}),
      ...(worktree ? { worktree } : {}),
      ...(prompt ? { text: prompt } : {}),
    }
    const what = `${'template' in who ? `@tmag-start-${tpl}` : agentName(who.agent)} in ${tilde(dir, home)}${several ? ` on ${title(c)}` : ''}`
    // What it ends in belongs to the instance it starts on, at whichever
    // address the page keeps of it then, and shows on the sheet only while
    // the person is still there on that computer.
    const on = { instance: instanceOf(c), c }
    const turn = turned.current
    setBusy(true)
    setError(null)
    setStarted(null)
    const visited = visit()
    const here = () => visited.here() && turn === turned.current && holding(on.instance, on.c) === on.c
    // left says what became of the start in a bar, once the person left
    // where they began it; a sheet still showing is ready for another.
    const left = (said: string, to?: Route, label?: string) => {
      later.value = {
        text: `${what}: ${said}`,
        ...(to && { go: to, label, of: on.c, ...(on.instance ? { instance: on.instance } : {}) }),
      }
      setBusy(false)
    }
    // The prompt leaves the sheet once the agent has it, unless the person
    // wrote in it since.
    const edits = startEdits.value
    const gave = () => {
      if (prompt && startEdits.value === edits) startText.value = ''
    }
    const ended = (e: unknown) => {
      const r = after(holding(on.instance, on.c), e, prompt)
      if (!here()) left(r.text, r.go, r.label)
      else if (r.go?.name === 'pane') go(r.go, { replace: true })
      else {
        tell({ text: r.text, failed: true })
        setStarted(
          r.go?.name === 'session' ? { go: r.go, of: on.c, ...(on.instance ? { instance: on.instance } : {}) } : null,
        )
        setBusy(false)
      }
    }
    try {
      if (resumed) {
        // The conversations show on the screen of its pane, where the person
        // picks one with keys; its session shows once they did.
        const doc = await c.act<ResumeDoc>(action)
        const now = holding(on.instance, on.c)
        const to: Route | undefined = now && { name: 'pane', at: now.name, pane: `${doc.pane.server}:${doc.pane.id}` }
        if (here() && to) go(to, { replace: true })
        else left('its conversations show on its screen, for you to pick one.', to, 'Open its pane')
        return
      }
      const doc = await c.act<StartDoc>(action)
      gave()
      const now = holding(on.instance, on.c)
      const to: Route | undefined = now && { name: 'session', at: now.name, id: doc.session.id }
      if (here() && to) go(to, { replace: true })
      else left('it started.', to, 'Open it')
    } catch (e) {
      ended(e)
    }
  }

  const isOn = (w: Who) =>
    !!who && ('agent' in w ? 'agent' in who && who.agent === w.agent : 'template' in who && who.template === w.template)
  const pick = (w: Who) => act({ who: w, chose: true })
  const project = repo ? where(dir, repo).name : ''

  return (
    <Screen
      class="start"
      header={header(`on ${title(c)}`)}
      dock={
        <>
          {error && (
            <Notice
              key={told}
              tone={error.failed ? 'danger' : 'needs'}
              role="alert"
              actions={
                madeAt && (
                  <Button compact href={hash(madeAt)}>
                    Open it
                  </Button>
                )
              }
            >
              {error.text}
            </Notice>
          )}
          <div class="submit">
            {busy && <Dots />}
            <Button kind="filled" type="submit" form={form} disabled={busy || pending || checking || !who}>
              {busy ? (resumed ? 'Opening…' : 'Starting…') : resumed ? 'Resume' : 'Start'}
            </Button>
          </div>
        </>
      }
    >
      <Scroll>
        <form id={form} class="start-form" onSubmit={submit}>
          {several && (
            <fieldset class="start-group" aria-labelledby={ids.computer}>
              <p class="group-name" id={ids.computer}>
                Computer
              </p>
              <div class="choices">
                {able.map((x) => (
                  <Choice
                    key={x.name}
                    name="computer"
                    label={title(x)}
                    on={x === c}
                    onPick={() => {
                      // Another computer starts from its own defaults, or
                      // from the directory the link named on it.
                      if (x === c) return set({ pinned: pin(x) })
                      turned.current++
                      const back = x === routed && linked
                      set({
                        pinned: pin(x),
                        typed: back ? linked : null,
                        opened: back ? false : null,
                        who: null,
                        chose: false,
                        template: '',
                        branch: null,
                        resume: false,
                      })
                      setError(null)
                      setStarted(null)
                    }}
                  />
                ))}
              </div>
            </fieldset>
          )}
          <fieldset class="start-group" aria-labelledby={ids.where}>
            <p class="group-name" id={ids.where}>
              Where
            </p>
            <DirPicker
              key={instanceOf(c) ?? c.name}
              id={ids.dir}
              c={c}
              value={value}
              onChange={(t, stay = true) => act({ typed: t, opened: stay })}
              onChoose={() => {
                // A place picked starts the agent usual there, unless the
                // person picked one.
                if (!s.chose) set({ who: null })
              }}
              open={open}
              setOpen={(o) => act({ opened: o })}
            />
            {offered && (
              <label class="check">
                <input
                  type="checkbox"
                  checked={s.branch !== null}
                  disabled={resumed}
                  aria-describedby={resumed ? ids.resume : undefined}
                  onChange={(e) => act({ branch: e.currentTarget.checked ? '' : null })}
                />
                In a worktree of its own
              </label>
            )}
            {offered && s.branch !== null && (
              <div class="branch">
                <input
                  id={ids.branch}
                  class="field mono"
                  aria-label="Branch"
                  placeholder={`A branch${project ? ` of ${project}` : ''}, new or not`}
                  autocapitalize="none"
                  autocomplete="off"
                  spellcheck={false}
                  disabled={resumed}
                  value={s.branch}
                  onInput={(e) => act({ branch: e.currentTarget.value })}
                />
                <p class="start-hint">
                  tmag uses the branch's worktree or adds one, and never removes it. A new branch starts from this
                  directory's HEAD.
                </p>
              </div>
            )}
          </fieldset>
          <fieldset class="start-group" aria-labelledby={ids.agent}>
            <p class="group-name" id={ids.agent}>
              Agent
            </p>
            {!agents ? (
              <div class="choices" aria-hidden="true">
                <span class="choice bones">
                  <span class="bone" />
                </span>
                <span class="choice bones">
                  <span class="bone" />
                </span>
              </div>
            ) : (
              <>
                {lists && !agents.length && (
                  <Notice>
                    None of Claude Code, Codex, Pi or oh-my-pi is on the PATH tmag runs with on {title(c)}.
                  </Notice>
                )}
                <div class="choices">
                  {agents.map((a) => (
                    <Choice
                      key={a.agent}
                      name="who"
                      label={agentName(a.agent)}
                      on={isOn({ agent: a.agent })}
                      onPick={() => pick({ agent: a.agent })}
                    />
                  ))}
                  {lists ? (
                    templates.map((t) => (
                      <Choice
                        key={`@${t.name}`}
                        name="who"
                        label={`${t.name} · ${agentName(t.agent)}`}
                        on={isOn({ template: t.name })}
                        off={t.missing}
                        note={t.missing ? `needs ${agentName(t.agent)}` : agentName(t.agent)}
                        onPick={() => pick({ template: t.name })}
                      >
                        {t.name}
                      </Choice>
                    ))
                  ) : (
                    <Choice
                      name="who"
                      label="A template"
                      on={isOn({ template: '' })}
                      onPick={() => pick({ template: '' })}
                    />
                  )}
                </div>
              </>
            )}
            {who && 'template' in who && !lists && (
              <input
                id={ids.template}
                class="field mono"
                aria-label="Template"
                placeholder="Its name, as @tmag-start-NAME names it"
                autocapitalize="none"
                spellcheck={false}
                value={s.template}
                onInput={(e) => act({ template: e.currentTarget.value })}
              />
            )}
            {offer?.resume && (
              <label class="check">
                <input type="checkbox" checked={s.resume} onChange={(e) => act({ resume: e.currentTarget.checked })} />
                Pick a conversation to resume
              </label>
            )}
            {resumed && offer && (
              <p class="start-hint" id={ids.resume}>
                {agentName(offer.agent)} lists its conversations on its screen, which opens next: pick one there. A
                resume takes no first prompt or worktree.
              </p>
            )}
          </fieldset>
          {!resumed && (
            <div class="start-group">
              <label class="group-name" for={ids.prompt}>
                Prompt
              </label>
              <Prompt
                id={ids.prompt}
                text={text}
                edit={(t) => {
                  act()
                  startText.value = t
                  startEdits.value++
                }}
              />
            </div>
          )}
        </form>
      </Scroll>
    </Screen>
  )
}

// Prompt is the first prompt, in a field that grows with what it holds.
function Prompt({ id, text, edit }: { id: string; text: string; edit: (text: string) => void }) {
  const box = useRef<HTMLTextAreaElement>(null)
  useGrow(box, text)
  return (
    <textarea
      ref={box}
      id={id}
      class="field"
      aria-label="Prompt"
      rows={5}
      placeholder="Optional. Without one, it waits for your first prompt."
      value={text}
      onInput={(e) => edit(e.currentTarget.value)}
    />
  )
}
