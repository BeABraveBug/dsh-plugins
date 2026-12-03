import { describe, expect, it } from 'vitest'
import { clampFloatBox, defaultFloatBox, fitPaneWidths, GRIP, MIN_CHAT } from '../src/client/layout.ts'

const available = (width: number): number => width - MIN_CHAT - GRIP * 2

describe('three-column width fitting', () => {
  it('keeps the preferred widths when the container is wide enough', () => {
    expect(fitPaneWidths(900, 300, 270, false, false)).toEqual({ left: 300, right: 270 })
  })

  it('fits both side tracks between 696 and 830 pixels', () => {
    for (const width of [696, 700, 760, 800, 830]) {
      const display = fitPaneWidths(width, 300, 270, false, false)
      expect(display.left + display.right).toBeLessThanOrEqual(available(width) + 0.001)
      expect(display.left).toBeGreaterThanOrEqual(190)
      expect(display.right).toBeGreaterThanOrEqual(170)
    }
  })

  it('accounts for one collapsed rail', () => {
    const left = fitPaneWidths(700, 300, 270, true, false)
    expect(left.left).toBe(44)
    expect(left.left + left.right).toBeLessThanOrEqual(available(700) + 0.001)
    const right = fitPaneWidths(700, 300, 270, false, true)
    expect(right.right).toBe(44)
    expect(right.left + right.right).toBeLessThanOrEqual(available(700) + 0.001)
  })

  it('leaves stacking to the container query below the breakpoint', () => {
    expect(fitPaneWidths(650, 300, 270, false, false)).toEqual({ left: 300, right: 270 })
  })
})

describe('floating pane geometry', () => {
  it('places a default float inside the stage', () => {
    const left = defaultFloatBox('left', 900, 600, 1)
    expect(left.x).toBe(14)
    expect(left.width).toBeLessThanOrEqual(900)
    const right = defaultFloatBox('right', 900, 600, 2)
    expect(right.x + right.width).toBeLessThanOrEqual(900)
  })

  it('keeps a moved or resized float inside the stage', () => {
    const moved = clampFloatBox({ x: -100, y: -50, width: 400, height: 300, z: 3 }, 800, 500)
    expect(moved.x).toBeGreaterThanOrEqual(7)
    expect(moved.y).toBeGreaterThanOrEqual(7)
    const resized = clampFloatBox({ x: 10, y: 10, width: 5000, height: 5000, z: 4 }, 800, 500)
    expect(resized.width).toBeLessThanOrEqual(800)
    expect(resized.height).toBeLessThanOrEqual(500)
    expect(resized.x + resized.width).toBeLessThanOrEqual(800)
  })
})
