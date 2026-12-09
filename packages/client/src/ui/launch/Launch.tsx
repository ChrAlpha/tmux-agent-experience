import './launch.css'
import type { ComponentChildren } from 'preact'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { agentName } from '../../agents'
import type { Computer } from '../../computer'
import type { Action, ResumeDoc, StartDoc } from '../../contract'
import { explain } from '../../explain'
import { tilde, where } from '../../places'
import { hash, type Route } from '../../route'
import {
  after,
  derive,
  missing,
  opening,
  type Pin,
  placed,
  type Sheet as Shown,
  settle,
  templateName,
  type Who,
} from '../../start'
import {
  back,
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
} from '../../store'
import { asOf } from '../../view'
import { Missing } from '../computers/Computers'
import { coarse, wide } from '../frame'
import { apple, mod } from '../keys'
import { Button } from '../kit/Button'
import { cls } from '../kit/cls'
import { Fold } from '../kit/Fold'
import { nowhere } from '../kit/focus'
import { useGrow } from '../kit/grow'
import { Icon } from '../kit/Icon'
import { Item, Pop, Sep } from '../kit/Pop'
import { Sheet } from '../kit/Sheet'
import { useVisit } from '../visit'
import { Dirs } from './Dirs'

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

// LaunchSheet starts an agent, over the page that showed, as the sentence
// it says: Start an agent in a directory on a computer. A link to a
// computer the page does not work with says so in it, and how to add it.
export function LaunchSheet({ at, dir, resume }: { at: string; dir?: string; resume?: true }) {
  if (!named(at) && (at || dir))
    return (
      <Sheet title="Start an agent" class="launch" onClose={back}>
        <Missing name={at} bare />
      </Sheet>
    )
  return <Launch at={at} linked={dir} resumes={resume} />
}

// Launch starts an agent on a computer, in a window of its own beside tmag
// serve's, in a directory the person chooses, with an agent the computer
// has or a template the person set there, in a worktree of its own or not,
// and gives it a first prompt as send does; or opens an agent's own picker
// of the conversations it can resume, on the screen of its pane, where the
// person picks one. It works on the computer its link names, once that one
// said it starts agents, and only there; for a link that names neither a
// computer nor a directory, on the one that serves the page where it starts
// agents, else the first that does. What it first shows (the computer,
// then the directory once the computer said where its agents ran, the agent
// once it said which it has, and whether it starts in a worktree once it
// said whether the directory is in a repository) it keeps until the person
// changes it, and from the person's first act on it. Where other agents run
// in the directory's work tree it says so, and starts in a worktree of its
// own unless the person says otherwise. If the computer it shows changes
// what it is while it is open, or the page moves its link to another
// address, it starts nothing until the person starts over: it never turns
// to another computer by itself.
function Launch({ at, linked, resumes }: { at: string; linked?: string; resumes?: true }) {
  const all = computers.value
  const able = all.filter((x) => x.can('start'))
  const [s, setSheet] = useState<Shown>(() => opening(at, linked, resumes))
  const set = (part: Partial<Shown>) => setSheet((now) => ({ ...now, ...part }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<Told | null>(null)
  // How many times the person was told what is wrong: each telling is said anew.
  const [told, setTold] = useState(0)
  // The session a start that ended in part made, on the instance it started on.
  const [started, setStarted] = useState<{ go: Route; of: Computer; instance?: string } | null>(null)
  // How many times the person turned to another computer: a start begun
  // before the last turn ends in the notices, not on the sheet of another.
  const turned = useRef(0)
  // A start can take a while: what it ends in goes to the sheet while the
  // person stays on it, and to the notices once they left it.
  const visit = useVisit()
  const form = useId()
  const ids = {
    dir: `${form}-dir`,
    branch: `${form}-branch`,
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
  const moved = at !== s.at || linked !== s.linked || resumes !== s.resumes
  const rewritten = moved && linked === s.linked && resumes === s.resumes && !named(s.at) && keptAt(s.at) === at
  const over = () => {
    turned.current++
    setSheet(opening(at, linked, resumes))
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
  // The sheet keeps the computer it shows, and the directory, agent and
  // worktree once the computer said what they are; never a directory it
  // does not show yet.
  useEffect(() => {
    // A sheet whose computer changed stays so, whatever comes at its address.
    if (p && !kept && !s.changed) return set({ changed: true })
    if (!c || moved || s.changed) return
    if (!s.pinned) return set({ pinned: pin(c) })
    const d = derive(c, s)
    const part = d.pending ? {} : settle(s, d)
    if (Object.keys(part).length) set(part)
  })

  const d = c ? derive(c, s) : undefined
  const lists = !!c?.can('dirs')
  const places = c?.places.value.value
  // Where the computer lists directories, where its agents ran is read as
  // the sheet shows, and the directory chosen, for the repository it is in.
  useEffect(() => {
    if (c && lists && !places) c.loadPlaces()
  }, [c, lists, places])
  const path = d?.dir ?? ''
  useEffect(() => {
    if (!c || !lists || !path.startsWith('/')) return
    const read = setTimeout(() => c.loadDir(path), 300)
    return () => clearTimeout(read)
  }, [c, lists, path])

  // Focus follows the person between the directory and its picker: one who
  // opened it from the keyboard, or with a mouse, types next; one who closed
  // it from in it is back on the directory, where the focus would otherwise
  // be lost.
  const token = useRef<HTMLButtonElement>(null)
  const [grab, setGrab] = useState(false)
  const open = d ? (s.opened ?? !d.value) : false
  const was = useRef(open)
  // Each opening is a picker of its own, which takes the keyboard as the
  // person opened it, though the last one still folds away.
  const openings = useRef(0)
  if (open && !was.current) openings.current++
  useLayoutEffect(() => {
    if (was.current && !open && nowhere()) token.current?.focus({ preventScroll: true })
    was.current = open
  }, [open])

  const ready = !!c && !!d && !busy && !d.pending && !!d.who && !checkingOf(c, d.dir)
  const submit = useRef<() => void>(() => {})
  // Cmd or Ctrl with Enter starts, wherever the focus is on the sheet, as
  // Start does, once it may.
  useEffect(() => {
    const press = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.isComposing) return
      if (apple ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return
      if (!(e.target as Element | null)?.closest?.('.launch') || document.querySelector('[role=menu]')) return
      e.preventDefault()
      submit.current()
    }
    document.addEventListener('keydown', press)
    return () => document.removeEventListener('keydown', press)
  }, [])

  const close = () => back()

  if (s.changed || (p && !kept)) {
    return (
      <Sheet
        title="Start an agent"
        class="launch"
        onClose={close}
        foot={
          <>
            <span class="sp" />
            <Button kind="plain" onClick={close}>
              Cancel
            </Button>
            <Button kind="primary" onClick={over}>
              Start over
            </Button>
          </>
        }
      >
        <div class="lc-state">
          <p class="lc-state-t">The computers changed while this sheet was open</p>
          <p class="lc-state-s">
            {p && !kept
              ? `${p.c.name ? `/${p.c.name}/` : location.host} is not the computer it showed any more. `
              : 'The page moved its link to another address of the same computer. '}
            It starts nothing there until you look again. Your first prompt stays.
          </p>
        </div>
      </Sheet>
    )
  }

  if (!c || !d) {
    const waits = name === null ? routed : strict || p ? undefined : all.find((x) => !x.info.value)
    return (
      <Sheet title="Start an agent" class="launch" onClose={close}>
        <div class="lc-state" role="status">
          {waits ? (
            <p class="lc-state-s">
              <span class="spin" aria-hidden="true" /> Asking {title(waits)} what it serves…
              {waits.problem.value ? ` ${explain(waits.problem.value)}` : ''}
            </p>
          ) : routed?.info.value && !routed.info.value.instance ? (
            <>
              <p class="lc-state-t">{title(routed)} does not say which computer it is</p>
              <p class="lc-state-s">The page starts no agent there.</p>
            </>
          ) : routed ? (
            <>
              <p class="lc-state-t">tmag on {title(routed)} is older than tmag start</p>
              <p class="lc-state-s">
                The page starts no agent there{linked ? ` in ${linked}` : ''}. Update tmag on it to start agents from
                here.
              </p>
            </>
          ) : (
            <>
              <p class="lc-state-t">No computer starts agents</p>
              <p class="lc-state-s">The tmag of each computer the page works with is older than tmag start.</p>
            </>
          )}
        </div>
      </Sheet>
    )
  }

  const several = all.length > 1
  const { home, value, dir, agents, who, offer, repo, trees, others, worktree } = d
  const templates = places?.templates ?? []
  const text = startText.value
  // The agent's own picker of conversations is offered where tmag says it
  // opens one for the agent that runs, by its name or a template's.
  const resumed = s.resume && !!offer?.resume
  // A worktree is offered where the directory is in a repository, or where
  // the computer does not say whether it is; one the person asked for stays,
  // for them to take back. A resume takes none.
  const offered = !resumed && (trees || worktree)
  const branching = offered && worktree
  // What the person does on the sheet keeps what it shows, and takes away
  // what they were told to mend: Start tells it again if it still holds.
  const act = (part: Partial<Shown> = {}) => {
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

  async function start() {
    if (!c || !d || !who || !ready) return
    const tpl = 'template' in who ? who.template || s.template.trim() : ''
    const branch = branching ? s.branch.trim() : ''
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
          : branching && !branch
            ? mend('Name the branch its worktree is for.', ids.branch)
            : undefined
    if (problem) {
      // A directory to mend is mended in its picker.
      if (problem.at === ids.dir) set({ opened: true })
      return tell(problem)
    }
    act()
    const prompt = !resumed && text.trim() ? text : ''
    const action: Action = {
      verb: 'start',
      ...('template' in who ? { template: tpl } : { agent: who.agent }),
      dir,
      ...(resumed ? { resume: true } : {}),
      ...(branch ? { worktree: branch } : {}),
      ...(prompt ? { text: prompt } : {}),
    }
    const what = `${'template' in who ? `@tmag-start-${tpl}` : agentName(who.agent)} in ${tilde(dir, home)}${several ? ` on ${title(c)}` : ''}`
    // What it ends in belongs to the instance it starts on, at whichever
    // address the page keeps of it then, and shows on the sheet only while
    // the person is still there on that computer. What it opens rises in
    // place of the sheet, which goes the way it came: back from it goes
    // where the sheet was opened from.
    const on = { instance: instanceOf(c), c }
    const turn = turned.current
    setBusy(true)
    setError(null)
    setStarted(null)
    const visited = visit()
    const here = () => visited.here() && turn === turned.current && holding(on.instance, on.c) === on.c
    // left says what became of the start in the notices, once the person
    // left where they began it; a sheet still showing is ready for another.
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
      else if (r.go?.name === 'pane') go(r.go, { up: true })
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
        if (here() && to) go(to, { up: true })
        else left('its conversations show on its screen, for you to pick one.', to, 'Open its pane')
        return
      }
      const doc = await c.act<StartDoc>(action)
      gave()
      const now = holding(on.instance, on.c)
      const to: Route | undefined = now && { name: 'session', at: now.name, id: doc.session.id }
      if (here() && to) go(to, { up: true })
      else left('it started.', to, 'Open it')
    } catch (e) {
      ended(e)
    }
  }
  submit.current = () => void start()

  const isOn = (w: Who) =>
    !!who && ('agent' in w ? 'agent' in who && who.agent === w.agent : 'template' in who && who.template === w.template)
  const pick = (w: Who) => act({ who: w, chose: true })
  const turnTo = (x: Computer) => {
    // Another computer starts from its own defaults, or from the directory
    // the link named on it.
    if (x === c) return set({ pinned: pin(x) })
    turned.current++
    const backTo = x === routed && linked
    set({
      pinned: pin(x),
      typed: backTo ? linked : null,
      opened: backTo ? false : null,
      who: null,
      chose: false,
      template: '',
      worktree: null,
      split: false,
      branch: '',
      resume: !!(backTo && resumes),
    })
    setError(null)
    setStarted(null)
  }
  const w = dir.startsWith('/') ? where(dir, repo) : undefined
  const shownDir = tilde(dir, home)
  const whoName = !who
    ? agents
      ? 'an agent'
      : '…'
    : 'agent' in who
      ? agentName(who.agent)
      : who.template || (lists ? '' : 'a template')
  const desk = wide.value
  // Who runs in the directory's work tree already, in a few words.
  const runs = others.length === 1 ? `${agentName(others[0] ?? '')} runs` : `${others.length} agents run`
  const tree = repo ? 'this work tree' : 'this directory'
  const verb = resumed ? 'Resume' : 'Start'

  return (
    <Sheet
      title={resumed ? 'Resume an agent' : 'Start an agent'}
      class="launch"
      onClose={close}
      foot={
        <>
          {/* What went wrong unfolds over the foot's buttons, and comes in
              again each time it is told, so a press that tells the same
              thing again shows it did something. */}
          <Fold open={!!error} class="lc-told-fold">
            {error && (
              <div key={told} class={cls('callout lc-told', error.failed ? 'is-failed' : 'is-warn')} role="alert">
                <Icon name="info" size="sm" />
                <span class="lc-told-t">{error.text}</span>
                {madeAt && (
                  <a class="btn btn-secondary btn-sm" href={hash(madeAt)}>
                    Open it
                  </a>
                )}
              </div>
            )}
          </Fold>
          {desk && (
            <span class="sh-hint" aria-hidden="true">
              <kbd>{mod}</kbd>
              <kbd>⏎</kbd> to {verb.toLowerCase()}
            </span>
          )}
          <span class="sp" />
          <Button kind="plain" onClick={close}>
            Cancel
          </Button>
          <Button kind="primary" icon="play" type="submit" form={form} busy={busy} disabled={!ready}>
            {busy ? (resumed ? 'Opening…' : 'Starting…') : verb}
          </Button>
        </>
      }
    >
      <form
        id={form}
        class="lc-form"
        onSubmit={(e) => {
          e.preventDefault()
          void start()
        }}
      >
        <div class="sentence">
          {offer?.resume ? (
            <Token
              label={resumed ? 'Resume a conversation it had, change it' : 'Start a new conversation, change it'}
              menu="Start or resume"
              shows={verb}
            >
              <Item checked={!resumed} onSelect={() => act({ resume: false })}>
                <span>Start</span> <span class="pop-dim">a new conversation</span>
              </Item>
              <Item checked={resumed} onSelect={() => act({ resume: true })}>
                <span>Resume</span> <span class="pop-dim">a conversation it had</span>
              </Item>
            </Token>
          ) : (
            <span class="lc-word">{verb}</span>
          )}{' '}
          <Token
            label={who ? `Agent ${whoName}, change it` : agents ? 'Agent, choose one' : 'Agent, not known yet'}
            menu="Agents"
            shows={whoName || 'a template'}
            disabled={!agents}
            mono={!!who && 'template' in who}
          >
            {agents?.map((a) => (
              <Item key={a.agent} checked={isOn({ agent: a.agent })} onSelect={() => pick({ agent: a.agent })}>
                <span>{agentName(a.agent)}</span>
              </Item>
            ))}
            {!!agents?.length && (!lists || templates.length > 0) && <Sep />}
            {lists ? (
              templates.map((t) => (
                <Item
                  key={`@${t.name}`}
                  checked={isOn({ template: t.name })}
                  disabled={t.missing}
                  onSelect={() => pick({ template: t.name })}
                >
                  <span class="mono">{t.name}</span>{' '}
                  <span class="pop-dim">{t.missing ? `needs ${agentName(t.agent)}` : agentName(t.agent)}</span>
                </Item>
              ))
            ) : (
              <Item checked={isOn({ template: '' })} onSelect={() => pick({ template: '' })}>
                <span>A template</span> <span class="pop-dim">@tmag-start-NAME</span>
              </Item>
            )}
          </Token>{' '}
          in{' '}
          <button
            ref={token}
            type="button"
            class="tok mono lc-dir"
            aria-label={`Directory ${dir || 'not chosen'}, change it`}
            aria-expanded={open}
            aria-controls={open ? `${ids.dir}-picker` : undefined}
            onClick={(e) => {
              setGrab(e.detail === 0 || !coarse.value)
              act({ opened: !open })
            }}
          >
            <span class="tok-t">
              <bdi>{shownDir || 'a directory'}</bdi>
            </span>
            <Icon name="chev-d" size="sm" />
          </button>{' '}
          on{' '}
          {several ? (
            <Token label={`Computer ${title(c)}, change it`} menu="Computers" shows={title(c)}>
              {able.map((x) => {
                const off = !x.live.value && !!x.problem.value
                return (
                  <Item key={x.name} checked={x === c} onSelect={() => turnTo(x)}>
                    <span class={cls('hdot', off && 'is-off')} aria-hidden="true" />
                    <span>{title(x)}</span>{' '}
                    <span class="pop-dim">
                      {off ? `not answering · ${asOf(x.heard.value)}` : `tmag ${x.info.value?.version ?? ''}`}
                    </span>
                  </Item>
                )
              })}
            </Token>
          ) : (
            <span class="lc-word">{title(c)}</span>
          )}
        </div>
        <Fold open={open}>
          <Dirs
            key={`${instanceOf(c) ?? c.name} ${openings.current}`}
            id={ids.dir}
            c={c}
            value={value}
            grab={grab}
            invalid={error?.at === ids.dir}
            onChange={(t, stay = true) => act({ typed: t, opened: stay })}
            onChoose={() => setSheet((now) => ({ ...now, ...placed(now) }))}
            onClose={() => act({ opened: false })}
          />
        </Fold>
        <Fold open={lists && !!agents && !agents.length}>
          <p class="callout is-warn lc-lacks">
            <Icon name="info" size="sm" />
            <span>None of Claude Code, Codex, Pi or oh-my-pi is on the PATH tmag runs with on {title(c)}.</span>
          </p>
        </Fold>
        <Fold open={!!who && 'template' in who && !lists}>
          <label class="fld">
            <span class="fld-l">Template</span>
            <input
              id={ids.template}
              class="field mono"
              placeholder="Its name, as @tmag-start-NAME names it"
              autocapitalize="none"
              spellcheck={false}
              aria-invalid={error?.at === ids.template || undefined}
              value={s.template}
              onInput={(e) => act({ template: e.currentTarget.value })}
            />
          </label>
        </Fold>
        <Fold open={others.length > 0}>
          <p class={cls('callout lc-beside', !branching && 'is-warn')}>
            <Icon name="info" size="sm" />
            <span>
              <b>{runs}</b> in {tree}
              {branching
                ? '. A worktree of its own keeps the two from editing the same files.'
                : ': both will edit the same files.'}
            </span>
          </p>
        </Fold>
        <Fold open={offered}>
          <div class="choice" role="radiogroup" aria-label="Where in the repository">
            <Opt
              name={`${form}-tree`}
              on={!worktree}
              label={others.length ? `Run beside ${others.length === 1 ? 'it' : 'them'}` : 'This directory'}
              onPick={() => act({ worktree: false, split: true })}
            >
              <span class="mono">{shownDir}</span>
              {w?.branch ? ` · ${w.branch}` : ''}
            </Opt>
            <Opt
              name={`${form}-tree`}
              on={worktree}
              label="New worktree"
              onPick={() => act({ worktree: true, split: true })}
            >
              Opens the branch's worktree, or adds one from HEAD of <span class="mono">{shownDir}</span>. tmag never
              removes it.
            </Opt>
            <Fold open={worktree}>
              <label class="fld fld-in">
                <span class="fld-l">Branch</span>
                <input
                  id={ids.branch}
                  class="field"
                  placeholder={`A branch${w?.name && repo ? ` of ${w.name}` : ''}, new or not`}
                  autocapitalize="none"
                  autocomplete="off"
                  spellcheck={false}
                  aria-invalid={error?.at === ids.branch || undefined}
                  value={s.branch}
                  onInput={(e) => act({ branch: e.currentTarget.value })}
                />
              </label>
            </Fold>
          </div>
        </Fold>
        <Fold open={resumed}>
          {offer && (
            <p class="fld-note" id={ids.resume}>
              {agentName(offer.agent)} lists its conversations on its screen, which opens next: pick one there. A resume
              takes no first prompt or worktree.
            </p>
          )}
        </Fold>
        <Fold open={!resumed}>
          <Prompt
            id={ids.prompt}
            text={text}
            who={who && 'agent' in who ? agentName(who.agent) : 'it'}
            focus={desk}
            edit={(t) => {
              act()
              startText.value = t
              startEdits.value++
            }}
          />
        </Fold>
      </form>
    </Sheet>
  )
}

// checkingOf says whether the computer has yet to say whether a directory
// is one: until it did, the sheet starts no agent there.
function checkingOf(c: Computer, dir: string): boolean {
  if (!c.can('dirs') || !dir.startsWith('/')) return false
  const read = c.dirOf(dir).value
  return !read.value && !read.error
}

// Token is a word of the sentence the person may change: a tinted capsule
// that opens a menu under it, at its left, or at its right where the sheet
// has no room past it.
function Token({
  label,
  menu,
  shows,
  disabled,
  mono,
  children,
}: {
  label: string
  menu: string
  shows?: string
  disabled?: boolean
  mono?: boolean
  children: ComponentChildren
}) {
  const [align, setAlign] = useState<'left' | 'right'>('left')
  return (
    <Pop
      class="tokpop"
      align={align}
      label={menu}
      anchor={(a) => (
        <button
          ref={a.ref}
          type="button"
          class={cls('tok', mono && 'mono', disabled && 'is-unknown')}
          aria-label={label}
          aria-expanded={a['aria-expanded']}
          aria-haspopup={a['aria-haspopup']}
          disabled={disabled}
          onClick={(e) => {
            const box = e.currentTarget.getBoundingClientRect()
            const room = e.currentTarget.closest('.sh-body')?.getBoundingClientRect()
            setAlign(room && box.left + 280 > room.right ? 'right' : 'left')
            a.toggle()
          }}
        >
          <span class="tok-t">{shows ?? label}</span>
          <Icon name="chev-d" size="sm" />
        </button>
      )}
    >
      <div ref={reveal} class="tokpop-in">
        {children}
      </div>
    </Pop>
  )
}

// reveal scrolls the sheet just enough to show a menu that opened past its
// end.
const reveal = (el: HTMLElement | null) => el?.closest('.pop')?.scrollIntoView({ block: 'nearest' })

// Opt is one of the few ways a choice may go, as a cell with its words
// under its name: a radio to assistive technology.
function Opt({
  name,
  on,
  label,
  onPick,
  children,
}: {
  name: string
  on: boolean
  label: string
  onPick: () => void
  children: ComponentChildren
}) {
  const id = useId()
  return (
    <label class={cls('opt', on && 'is-on')}>
      <input
        class="hidden"
        type="radio"
        name={name}
        checked={on}
        aria-labelledby={`${id}-l`}
        aria-describedby={`${id}-d`}
        onChange={onPick}
      />
      <span class="opt-mark" aria-hidden="true" />
      <span class="opt-body">
        <span class="opt-label" id={`${id}-l`}>
          {label}
        </span>
        <span class="opt-desc" id={`${id}-d`}>
          {children}
        </span>
      </span>
    </label>
  )
}

// Prompt is the first prompt, in a field that grows with what it holds,
// which takes the keyboard as the sheet opens beside a list.
function Prompt({
  id,
  text,
  who,
  focus,
  edit,
}: {
  id: string
  text: string
  who: string
  focus: boolean
  edit: (text: string) => void
}) {
  const box = useRef<HTMLTextAreaElement>(null)
  useGrow(box, text)
  // A sheet that showed before its form, while it asked its computer what it
  // serves, gives the prompt the keyboard once it shows.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the prompt shows
  useEffect(() => {
    if (focus && (nowhere() || document.activeElement?.matches('.sheet'))) box.current?.focus({ preventScroll: true })
  }, [])
  return (
    <label class="fld">
      <span class="fld-l">First prompt</span>
      <textarea
        ref={box}
        id={id}
        class="field"
        rows={3}
        autofocus={focus}
        placeholder={`What should ${who} do? Without a prompt, it waits for yours.`}
        value={text}
        onInput={(e) => edit(e.currentTarget.value)}
      />
    </label>
  )
}
