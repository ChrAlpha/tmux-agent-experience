import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Button } from './kit/Button'

export type Decide = (
  decision: 'allow' | 'deny',
  extra?: { message?: string; answers?: Record<string, string> },
) => void

// Decision answers a permission or a plan: Allow, the one thing to do,
// filled; Deny in words beside it. Where a reason may go with Deny, Deny
// first opens the field for it, so that the choice stays two words until
// the person wants to say more.
export function Decision({
  plan = false,
  busy,
  decide,
  reason = false,
  compact = false,
}: {
  plan?: boolean
  busy: boolean
  decide: Decide
  reason?: boolean
  compact?: boolean
}) {
  const [denying, setDenying] = useState(false)
  const [why, setWhy] = useState('')
  const field = useRef<HTMLInputElement>(null)
  // The field for a reason takes the keyboard as it opens.
  useLayoutEffect(() => {
    if (denying) field.current?.focus({ preventScroll: true })
  }, [denying])
  const no = plan ? 'Keep planning' : 'Deny'
  if (reason && denying) {
    return (
      <div class="decision denying">
        <input
          class="field reason"
          aria-label="Reason"
          placeholder={plan ? 'What to change (optional)' : 'Why not (optional)'}
          value={why}
          disabled={busy}
          onInput={(e) => setWhy(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') decide('deny', why.trim() ? { message: why.trim() } : {})
          }}
          ref={field}
        />
        <div class="actions">
          <Button compact={compact} disabled={busy} onClick={() => setDenying(false)}>
            Back
          </Button>
          <Button
            kind="filled"
            compact={compact}
            disabled={busy}
            onClick={() => decide('deny', why.trim() ? { message: why.trim() } : {})}
          >
            {no}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div class="decision actions">
      <Button compact={compact} disabled={busy} onClick={() => (reason ? setDenying(true) : decide('deny'))}>
        {reason ? `${no}…` : no}
      </Button>
      <Button kind="filled" compact={compact} disabled={busy} onClick={() => decide('allow')}>
        {plan ? 'Approve' : 'Allow'}
      </Button>
    </div>
  )
}
