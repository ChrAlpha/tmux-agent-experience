import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Failure } from '../../api'
import type { Computer } from '../../computer'
import { explain } from '../../explain'
import { computerName, nameable, parse } from '../../route'
import { add, back, go, linked, named, notice, route, Twin } from '../../store'
import { Button } from '../kit/Button'
import { Fold } from '../kit/Fold'
import { useVisit } from '../visit'
import { Code } from './Code'

// where says where the page reaches a computer by the name the person types:
// the path, once it is a name a computer may have, else what keeps it from
// being one.
function where(at: string): string {
  if (!at || nameable(at)) return `The path this page reaches it at: /${at || 'name'}/`
  if (computerName.test(at)) return `The page's own links use ${at}: choose another name.`
  return 'A name is letters a to z, digits and -, at most 32.'
}

/**
 * Where a pairing begins: the page's first, before it works with any
 * computer; the address that adds one, as a sheet; or among the computers,
 * where it opens in place.
 */
export type Begun = 'first' | 'sheet' | 'inline'

// PairForm pairs the page with a computer by a code: the one that serves
// it, or another that the server in front of it proxies at `/NAME/v2/`.
// Another is offered where the person may mean one: adding a computer, a
// link that names one, the address that adds one, or once they say a code
// is from one; and only another once the page works with the one that
// serves it. A first pairing shows what the address names once it is
// paired; the address that adds one goes back where the person came from,
// or on to the link that named it; among the computers, the form closes
// on the computer it added. What went wrong unfolds under the code, which
// it marks where the computer refused the code.
export function PairForm({ begun, cancel, done }: { begun: Begun; cancel?: () => void; done?: (c: Computer) => void }) {
  const adding = begun !== 'first'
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
  // What went wrong, and whether it was the code.
  const [error, setError] = useState<{ text: string; code: boolean } | null>(null)
  const at = other ? name.trim().toLowerCase() : ''
  const ids = useId()
  const box = useRef<HTMLFormElement>(null)
  const field = useRef<HTMLInputElement>(null)
  // The name takes the keyboard once the person says the code is from
  // another computer; the first field, as the person opens the form among
  // the computers.
  useLayoutEffect(() => {
    if (elsewhere) field.current?.focus()
  }, [elsewhere])
  useLayoutEffect(() => {
    if (begun === 'inline') box.current?.querySelector<HTMLInputElement>('input.field')?.focus()
  }, [begun])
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
      setError(null)
      field.current?.focus()
      return
    }
    setBusy(true)
    setError(null)
    const then = linked.value
    const from = location.hash
    const v = visit()
    try {
      const c = await add(at, code.replace(/\s+/g, '').toUpperCase())
      // Adding a computer moves the person on only while the form they
      // began it in still shows. A first pairing's page gives way by
      // itself as the page gets a computer: it moves them on while the
      // address is still the one they paired at.
      if (adding ? !v.here() : location.hash !== from) {
        if (v.shown()) setBusy(false)
        return
      }
      if (then?.name === at) go(parse(then.hash), { replace: true })
      else if (r.name === 'add') back()
      else done?.(c)
    } catch (e) {
      // What became of an address of a computer the page works with is the
      // person's to know wherever they went meanwhile.
      if (!v.shown()) {
        if (e instanceof Twin) notice.value = { text: e.message, pair: false }
        return
      }
      // A code the computer that serves the page refuses may be another's.
      const code = e instanceof Failure && e.code === 'pairing'
      setError({
        text: code
          ? `That code is wrong, used or expired: get another.${at ? '' : ' If another computer made it, name that computer.'}`
          : explain(e),
        code,
      })
      setBusy(false)
    }
  }

  return (
    <form class="pairing" ref={box} onSubmit={submit} aria-busy={busy}>
      <div class="pair-step">
        <span class="pair-n" aria-hidden="true">
          1
        </span>
        <div class="pair-do">
          <p>Get a code. On the computer, run</p>
          <Code lang="sh" what="the command" code="tmag auth pair phone" />
          <p>or, on a device paired with it, choose Pair another device under Computers.</p>
        </div>
      </div>
      <div class="pair-step">
        <span class="pair-n" aria-hidden="true">
          2
        </span>
        <div class="pair-do">
          <p>Enter it here. A code works once, for ten minutes, and a new one replaces it.</p>
          <Fold open={offered}>
            <label class="pair-check">
              <input type="checkbox" checked={chosen} onChange={(e) => setChosen(e.currentTarget.checked)} />
              <span>Another computer, which this page reaches at /name/</span>
            </label>
          </Fold>
          <Fold open={other}>
            <div class="fld">
              <label class="fld-l" for={`${ids}-name`}>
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
              <p class="fld-note" id={`${ids}-path`}>
                {where(at)}
              </p>
            </div>
          </Fold>
          <div class="fld">
            <label class="fld-l" for={`${ids}-code`}>
              Code
            </label>
            <input
              id={`${ids}-code`}
              name="code"
              class="field pair-code"
              autocomplete="one-time-code"
              autocapitalize="characters"
              spellcheck={false}
              enterkeyhint="go"
              required
              aria-invalid={error?.code || undefined}
              value={code}
              onInput={(e) => setCode(e.currentTarget.value)}
            />
          </div>
          <Fold open={!!error}>
            {error && (
              <p class="callout is-failed" role="alert">
                {error.text}
              </p>
            )}
          </Fold>
        </div>
      </div>
      <div class="pair-f">
        {!offered && !ours && (
          <Button
            kind="plain"
            size="sm"
            class="elsewhere"
            onClick={() => {
              // What the computer that serves the page said of the code is of no use now.
              setError(null)
              setElsewhere(true)
              setChosen(true)
            }}
          >
            A code from another computer?
          </Button>
        )}
        <span class="sp" />
        {busy && <span class="spin" aria-hidden="true" />}
        {cancel && (
          <Button kind="plain" onClick={cancel}>
            Cancel
          </Button>
        )}
        <Button kind="primary" type="submit" aria-disabled={busy}>
          Pair
        </Button>
      </div>
    </form>
  )
}
