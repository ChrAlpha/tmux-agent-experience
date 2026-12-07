import './Pair.css'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../api'
import { explain } from '../explain'
import { computerName, nameable, parse } from '../route'
import { add, back, go, linked, named, notice, route, Twin } from '../store'
import { Button } from './kit/Button'
import { CodeBlock } from './kit/CodeBlock'
import { Notice } from './kit/Notice'
import { Header, Masthead, Screen, Scroll } from './kit/Screen'
import { Dots } from './kit/State'
import { useVisit } from './visit'
import { wide } from './wide'

// where says where the page reaches a computer by the name the person types:
// the path, once it is a name a computer may have, else what keeps it from
// being one.
function where(at: string): string {
  if (!at || nameable(at)) return `The path this page reaches it at: /${at || 'name'}/`
  if (computerName.test(at)) return `The page's own links use ${at}: choose another name.`
  return 'A name is letters a to z, digits and -, at most 32.'
}

// Pair pairs the page with a computer: the one that serves it, or another
// that the server in front of it proxies at `/NAME/v2/`. Another is offered
// where the person may mean one: adding a computer, a link that names one,
// the address that adds one, or once they say a code is from one; and only
// another once the page works with the one that serves it. A first pairing
// shows what the address names once it is paired; adding one goes back
// where the person came from, or on to the link that named it.
export function Pair({ adding = false }: { adding?: boolean }) {
  const r = route.value
  // The computer a link the person followed names: the one they went to
  // add from it, or on a first pairing the one the address names, which a
  // link they follow meanwhile changes. Another computer is what they mean
  // there, and on a first pairing at the address that adds one.
  const asked = linked.value?.name ?? ('at' in r ? r.at : '')
  const meant = !!asked || (!adding && r.name === 'add')
  const ours = !!named('')
  // A first pairing at the page's own address asks nothing of another
  // computer until the person says the code is from one.
  const [elsewhere, setElsewhere] = useState(false)
  const offered = !ours && (adding || meant || elsewhere)
  const [chosen, setChosen] = useState(meant)
  const other = ours || (offered && chosen)
  const [name, setName] = useState(asked)
  useEffect(() => {
    if (asked) setName(asked)
    if (meant) setChosen(true)
  }, [asked, meant])
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const at = other ? name.trim().toLowerCase() : ''
  const ids = useId()
  const field = useRef<HTMLInputElement>(null)
  // The name takes the keyboard once the person says the code is from another computer.
  useLayoutEffect(() => {
    if (elsewhere) field.current?.focus()
  }, [elsewhere])
  // Where a link to the computer being added went belongs to this visit,
  // and so does going on once it is paired: a pairing that ends after the
  // person left keeps its credential and moves them nowhere.
  const visit = useVisit()
  useEffect(
    () => () => {
      linked.value = null
    },
    [],
  )

  async function submit(ev: Event) {
    ev.preventDefault()
    if (busy) return
    // A name no computer may have is the field's to say, as it does.
    if (other && !nameable(at)) {
      setError('')
      field.current?.focus()
      return
    }
    setBusy(true)
    setError('')
    const then = linked.value
    const from = location.hash
    const v = visit()
    try {
      await add(at, code.replace(/\s+/g, '').toUpperCase())
      // Adding a computer moves the person on only while the screen they
      // began it on still shows. A first pairing's screen gives way by
      // itself as the page gets a computer: it moves them on while the
      // address is still the one they paired at.
      if (adding ? !v.here() : location.hash !== from) {
        if (v.shown()) setBusy(false)
        return
      }
      if (then?.name === at) go(parse(then.hash), { replace: true })
      else if (r.name === 'add') back()
    } catch (e) {
      // What became of an address of a computer the page works with is the
      // person's to know wherever they went meanwhile.
      if (!v.shown()) {
        if (e instanceof Twin) notice.value = { text: e.message, pair: false }
        return
      }
      // A code the computer that serves the page refuses may be another's.
      setError(
        e instanceof Failure && e.code === 'pairing'
          ? `That code is wrong, used or expired: get another.${at ? '' : ' If another computer made it, name that computer.'}`
          : explain(e),
      )
      setBusy(false)
    }
  }

  const forgot = !adding && notice.value
  return (
    <Screen
      class="pair"
      header={
        adding ? (
          <Header title="Add a computer" up={!wide.value} />
        ) : (
          <Masthead>
            <h1>Pair this device</h1>
          </Masthead>
        )
      }
    >
      <Scroll>
        <div class="pair-in">
          {forgot && (
            <Notice tone="danger" role="status">
              {forgot.text}
              {forgot.pair && ' Pair it again.'}
            </Notice>
          )}
          {!adding && (
            <p class="lead">
              See what the coding agents on your computer do, answer what they ask, and prompt them, from here.
            </p>
          )}
          <ol class="steps">
            <li>
              <p>Get a code. On the computer, run</p>
              <CodeBlock lang="sh" what="the command" code="tmag auth pair phone" />
              <p>or, on a device paired with it, choose Pair another device under Computers.</p>
            </li>
            <li>
              <p>Enter it here. A code works once, for ten minutes, and a new one replaces it.</p>
            </li>
          </ol>
          <form class="pair-form" onSubmit={submit} aria-busy={busy}>
            {offered && (
              <label class="check">
                <input type="checkbox" checked={chosen} onChange={(e) => setChosen(e.currentTarget.checked)} />
                Another computer, which this page reaches at /name/
              </label>
            )}
            {other && (
              <div class="form-field">
                <label class="group-name" for={`${ids}-name`}>
                  Name
                </label>
                <input
                  ref={field}
                  id={`${ids}-name`}
                  name="computer"
                  class="field"
                  autocapitalize="none"
                  autocomplete="off"
                  spellcheck={false}
                  required
                  aria-invalid={!!at && !nameable(at)}
                  aria-describedby={`${ids}-path`}
                  value={name}
                  onInput={(e) => setName(e.currentTarget.value)}
                />
                <p class="field-hint" id={`${ids}-path`}>
                  {where(at)}
                </p>
              </div>
            )}
            <div class="form-field">
              <label class="group-name" for={`${ids}-code`}>
                Code
              </label>
              <input
                id={`${ids}-code`}
                name="code"
                class="field code-field"
                autocomplete="one-time-code"
                autocapitalize="characters"
                spellcheck={false}
                enterkeyhint="go"
                required
                value={code}
                onInput={(e) => setCode(e.currentTarget.value)}
              />
            </div>
            {error && (
              <Notice tone="danger" role="alert">
                {error}
              </Notice>
            )}
            {!offered && !ours && (
              <Button
                kind="neutral"
                class="elsewhere"
                onClick={() => {
                  // What the computer that serves the page said of the code is of no use now.
                  setError('')
                  setElsewhere(true)
                  setChosen(true)
                }}
              >
                A code from another computer?
              </Button>
            )}
            <div class="submit">
              {busy && <Dots />}
              <Button kind="filled" type="submit" aria-disabled={busy}>
                Pair
              </Button>
            </div>
          </form>
        </div>
      </Scroll>
    </Screen>
  )
}
