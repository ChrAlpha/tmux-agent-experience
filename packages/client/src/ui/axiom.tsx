import { register as registerAcrylic } from '@ax-design/acrylic'
import { registerElevationLayer } from '@ax-design/elevation'
import { register as registerPressure } from '@ax-design/pressure'
import { registerRevealLayer } from '@ax-design/reveal-highlight'
import { register as registerSurface } from '@ax-design/surface'
import type { HTMLAttributes } from 'preact'

// The page draws with the Axiom Design System: surfaces whose layers Axiom
// paints (the acrylic of a bar, the shadow of what floats, the light that
// finds what a mouse comes near) and the press of what the person taps.

/**
 * Whether the device points with a mouse. Only then does Reveal light what
 * the pointer comes near: on a touch screen it would flash under a finger,
 * and follow it across a list as it scrolls.
 */
export const reveals = typeof matchMedia === 'function' && matchMedia('(hover: hover) and (pointer: fine)').matches

/** The layers of a surface the person presses, with Reveal's light where the device has one. */
export const lit = (layers: string) => (reveals ? `${layers} reveal` : layers)

// registerAxiom defines the elements and layers the page uses. It runs
// before the page renders: Preact sets what an element defines as a
// property, and anything else as an attribute.
export function registerAxiom() {
  registerSurface()
  registerPressure()
  registerElevationLayer()
  registerAcrylic()
  if (reveals) registerRevealLayer()
}

type Axiom = HTMLAttributes<HTMLElement>

// Surface is a box Axiom paints its layers on, under what it holds. Preact
// gives an element as a property whatever it has one of, and a surface
// keeps its layers in a field of that name: the layers go to it as its
// attribute instead, by a name it has no property of, which the document
// lowercases to the attribute's.
export const Surface = ({ layers, ...rest }: Axiom & { layers: string }) => (
  <ax-surface {...rest} Layers={layers} onDragStartCapture={native} />
)

// native lets the browser drag a link out of a surface, as anywhere: a
// surface cancels the drags that reach it, so the page's surfaces stop them
// on their way in, before they come back out to it.
export const native = (event: DragEvent) => event.stopPropagation()

// Lamp is Reveal's light over what the person presses, where the device
// points with a mouse: it follows the pointer, and leans with a press.
export const Lamp = () => (reveals ? <Surface class="lamp" layers="reveal" aria-hidden="true" /> : null)

declare module 'preact' {
  namespace JSX {
    interface IntrinsicElements {
      'ax-surface': Axiom & { Layers: string }
      'ax-pressure': Axiom
    }
  }
}
