import { test, expect } from '@playwright/test'
import { readVideoState, saveVideoState } from '../src/renderer/utils/videoPreferences'

test('video playback preferences isolate accounts, trim old positions and forget finished videos', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const entries = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => entries.get(key),
      setItem: (key: string, value: string) => entries.set(key, value)
    }
  })
  try {
    const state = readVideoState('first')
    state.quality = 720
    state.speed = 1.25
    for (let i = 0; i <= 100; i++) saveVideoState('first', state, 'mv:' + i, 40.8, 60)
    const saved = readVideoState('first')
    expect(saved.quality).toBe(720)
    expect(saved.speed).toBe(1.25)
    expect(Object.keys(saved.positions)).toHaveLength(100)
    expect(saved.positions['mv:0']).toBeUndefined()
    expect(saved.positions['mv:100']).toBe(40)
    saveVideoState('first', saved, 'video:100', 31, 60)
    saveVideoState('first', saved, 'mv:100', 55, 60)
    saveVideoState('first', saved, 'mv:99', 2, 60)
    const positions = readVideoState('first').positions
    expect(positions['video:100']).toBe(31)
    expect(positions['mv:100']).toBeUndefined()
    expect(positions['mv:99']).toBeUndefined()
    expect(readVideoState('second')).toEqual({ quality: 1080, speed: 1, positions: {} })
    for (const key of entries.keys()) entries.set(key, '{')
    expect(readVideoState('first')).toEqual(readVideoState('second'))
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})
