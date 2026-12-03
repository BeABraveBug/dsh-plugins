export const MIN_LEFT = 190
export const MIN_RIGHT = 170
export const MIN_CHAT = 245
export const GRIP = 8
export const RAIL = 44
export const STACK_BREAKPOINT = 696

export interface DisplayWidths {
  readonly left: number
  readonly right: number
}

/** Fit the two side tracks into the container without mutating the user's desired widths. */
export function fitPaneWidths(
  containerWidth: number,
  left: number,
  right: number,
  leftCollapsed: boolean,
  rightCollapsed: boolean,
): DisplayWidths {
  if (containerWidth < STACK_BREAKPOINT) return { left, right }
  const available = Math.max(0, containerWidth - MIN_CHAT - GRIP * 2)
  let displayLeft = leftCollapsed ? RAIL : left
  let displayRight = rightCollapsed ? RAIL : right
  if (displayLeft + displayRight <= available) return { left: displayLeft, right: displayRight }
  if (leftCollapsed) {
    displayRight = Math.max(RAIL, available - RAIL)
  } else if (rightCollapsed) {
    displayLeft = Math.max(RAIL, available - RAIL)
  } else {
    const flex = Math.max(0, available - MIN_LEFT - MIN_RIGHT)
    const desired = Math.max(1, Math.max(0, left - MIN_LEFT) + Math.max(0, right - MIN_RIGHT))
    const scale = flex / desired
    displayLeft = MIN_LEFT + Math.max(0, left - MIN_LEFT) * scale
    displayRight = MIN_RIGHT + Math.max(0, right - MIN_RIGHT) * scale
  }
  return { left: displayLeft, right: displayRight }
}

export type PaneMode = 'docked' | 'floating' | 'collapsed'

export type FloatSide = 'left' | 'right'

export interface FloatBox {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly z: number
}

const FLOAT_MIN_WIDTH = 220
const FLOAT_MIN_HEIGHT = 210
const FLOAT_MARGIN = 7

function clamp(value: number, lower: number, upper: number): number {
  return Math.max(lower, Math.min(upper, value))
}

/** Keep one floating pane inside the stage while preserving its layer. */
export function clampFloatBox(box: FloatBox, stageWidth: number, stageHeight: number): FloatBox {
  const width = clamp(box.width, FLOAT_MIN_WIDTH, Math.max(FLOAT_MIN_WIDTH, stageWidth - FLOAT_MARGIN * 2))
  const height = clamp(box.height, FLOAT_MIN_HEIGHT, Math.max(FLOAT_MIN_HEIGHT, stageHeight - FLOAT_MARGIN * 2))
  const x = clamp(box.x, FLOAT_MARGIN, Math.max(FLOAT_MARGIN, stageWidth - width - FLOAT_MARGIN))
  const y = clamp(box.y, FLOAT_MARGIN, Math.max(FLOAT_MARGIN, stageHeight - height - FLOAT_MARGIN))
  return { x, y, width, height, z: box.z }
}

/** Initial geometry placed beside the centre conversation. */
export function defaultFloatBox(
  side: FloatSide,
  stageWidth: number,
  stageHeight: number,
  z: number,
): FloatBox {
  const width = Math.min(340, Math.max(FLOAT_MIN_WIDTH, stageWidth - 28))
  const height = Math.min(440, Math.max(FLOAT_MIN_HEIGHT, stageHeight - 28))
  const x = side === 'left' ? 14 : Math.max(FLOAT_MARGIN, stageWidth - width - 14)
  return clampFloatBox({ x, y: 14, width, height, z }, stageWidth, stageHeight)
}
