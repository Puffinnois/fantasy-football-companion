import { describe, expect, it } from 'vitest'
import { IPC } from '@shared/ipc'

describe('IPC channels', () => {
  it('are all different: Electron refuses a second handler on one name', () => {
    const names = Object.values(IPC)
    expect(new Set(names).size).toBe(names.length)
  })
})
