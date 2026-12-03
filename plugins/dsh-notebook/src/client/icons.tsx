import type { ReactElement } from 'react'
import { createElement as h } from 'react'

interface IconProps {
  readonly size?: number
}

function svg(children: unknown, size = 20): ReactElement | null {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.7,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }, children as never)
}

export function NotebookIcon({ size = 20 }: IconProps): ReactElement | null {
  return svg([
    h('rect', { key: 'r', x: 4.25, y: 3.25, width: 15.5, height: 17.5, rx: 2.25 }),
    h('path', { key: 's', d: 'M8 3.25v17.5' }),
    h('path', { key: 'l1', d: 'M11.5 8h4.75' }),
    h('path', { key: 'l2', d: 'M11.5 12h4.75' }),
    h('path', { key: 'l3', d: 'M11.5 16h3' }),
  ], size)
}

export function PlusIcon({ size = 18 }: IconProps): ReactElement | null {
  return svg([h('path', { key: 'p', d: 'M12 5v14M5 12h14' })], size)
}

export function SearchIcon({ size = 16 }: IconProps): ReactElement | null {
  return svg([
    h('circle', { key: 'c', cx: 10.5, cy: 10.5, r: 6.5 }),
    h('path', { key: 'l', d: 'm15.5 15.5 4 4' }),
  ], size)
}

export function BackIcon({ size = 18 }: IconProps): ReactElement | null {
  return svg([h('path', { key: 'b', d: 'm14.5 5-7 7 7 7' })], size)
}

export function ChevronLeftIcon({ size = 18 }: IconProps): ReactElement | null {
  return svg([h('path', { key: 'b', d: 'm14.5 5-7 7 7 7' })], size)
}

export function ChevronRightIcon({ size = 18 }: IconProps): ReactElement | null {
  return svg([h('path', { key: 'b', d: 'm9.5 5 7 7-7 7' })], size)
}

export function BookIcon({ size = 18 }: IconProps): ReactElement | null {
  return svg([
    h('path', { key: 'p', d: 'M5 4.5h9.5A2.5 2.5 0 0 1 17 7v12.5H7.5A2.5 2.5 0 0 1 5 17V4.5Z' }),
    h('path', { key: 'l', d: 'M5 17a2.5 2.5 0 0 1 2.5-2.5H17' }),
  ], size)
}

export function NoteIcon({ size = 18 }: IconProps): ReactElement | null {
  return svg([
    h('path', { key: 'p', d: 'M6 3.5h8l4 4v13H6z' }),
    h('path', { key: 'l1', d: 'M14 3.5v4h4' }),
    h('path', { key: 'l2', d: 'M9 12h6M9 15.5h4' }),
  ], size)
}

export function ExternalLinkIcon({ size = 15 }: IconProps): ReactElement | null {
  return svg([
    h('path', { key: 'b', d: 'M14 4h6v6' }),
    h('path', { key: 'l', d: 'm20 4-8.5 8.5' }),
    h('path', { key: 'f', d: 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5' }),
  ], size)
}

export function MoveIcon({ size = 15 }: IconProps): ReactElement | null {
  return svg([
    h('path', { key: 'v', d: 'M12 3v18M3 12h18' }),
    h('path', { key: 'a', d: 'm9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3' }),
  ], size)
}

export function ResizeIcon({ size = 15 }: IconProps): ReactElement | null {
  return svg([
    h('path', { key: 'a', d: 'M15 4h5v5' }),
    h('path', { key: 'b', d: 'M20 4 9 15' }),
    h('path', { key: 'c', d: 'M13 20H4V9' }),
  ], size)
}
