import { back, notice } from '../../store'
import { wide } from '../frame'
import { Sheet } from '../kit/Sheet'
import { Toast } from '../kit/say'
import { Page } from '../shell/Frame'
import { PairForm } from './PairForm'

// Pair is the page before it works with any computer: what it is for, why
// it forgot the computer it worked with if it did, and pairing the first.
// Beside a list's room it stands alone in the middle of the window, with
// what the page says under it; on a phone it is a page of its own.
export function Pair() {
  const forgot = notice.value
  const body = (
    <>
      {forgot && (
        <p class="callout is-failed" role="status">
          {forgot.text}
          {forgot.pair && ' Pair it again.'}
        </p>
      )}
      <p class="pair-lead">
        See what the coding agents on your computer do, answer what they ask, and prompt them, from here.
      </p>
      <PairForm begun="first" />
    </>
  )
  if (!wide.value)
    return (
      <div class="p-root">
        <Page large up={false} title="Pair this device">
          <div class="p-body pair-page">{body}</div>
        </Page>
      </div>
    )
  return (
    <main class="pair-desk">
      <div class="pair-scroll">
        <div class="pair-col">
          <h1 class="pair-title">Pair this device</h1>
          {body}
        </div>
      </div>
      <Toast />
    </main>
  )
}

// PairSheet adds a computer from the address that adds one, over what the
// page showed: a link that names one, the way to pair a forgotten one
// again, or the address a device paired with another computer was given.
export function PairSheet() {
  return (
    <Sheet title="Add a computer" onClose={back} class="pair-sheet">
      <PairForm begun="sheet" />
    </Sheet>
  )
}
