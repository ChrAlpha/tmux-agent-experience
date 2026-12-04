import type { ComponentChildren } from 'preact'
import type { Where } from '../../places'
import { Folder } from '../icons'
import { Place } from './Tag'

// Placed is a place agents ran in, as a row of a list says it: a folder's
// glyph, its project's name and where in the project, its branch first,
// what else the list says of it at the end of that line, its path from ~,
// which keeps its end where it is cut, or where places name alike, the
// part of it that tells it from the others (see aparts), and under it what
// the list notes of the place's work. The row around it is the list's:
// what pressing it does.
export function Placed({
  w,
  path,
  apart,
  note,
  children,
}: {
  w: Where
  path: string
  apart?: string
  note?: string
  children?: ComponentChildren
}) {
  return (
    <>
      <Folder />
      <span class="folder-text">
        <span class="folder-line">
          <span class="folder-name">{w.name}</span>
          <Place w={w} />
          {children}
        </span>
        {apart ? (
          <span class="folder-path apart">{apart}</span>
        ) : (
          <span class="folder-path">
            <bdi>{path}</bdi>
          </span>
        )}
        {note && <span class="folder-note">{note}</span>}
      </span>
    </>
  )
}
