import { chmodSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { inAppImage, keepCore, withoutAppImage } from '../../src/main/appimage'

const APPDIR = '/tmp/.mount_skandaAbC'

describe('an AppImage', () => {
  it('leaves nothing of itself to the shells', () => {
    const env = {
      APPDIR,
      APPIMAGE: '/home/me/skanda.AppImage',
      ARGV0: './skanda.AppImage',
      OWD: '/home/me',
      PATH: `${APPDIR}:${APPDIR}/usr/sbin:/usr/bin:/bin`,
      LD_LIBRARY_PATH: `${APPDIR}/usr/lib`,
      GSETTINGS_SCHEMA_DIR: `${APPDIR}/usr/share/glib-2.0/schemas:/opt/schemas`,
      HOME: '/home/me',
      EMPTY: '',
    }
    expect(withoutAppImage(env)).toEqual({ PATH: '/usr/bin:/bin', GSETTINGS_SCHEMA_DIR: '/opt/schemas', HOME: '/home/me', EMPTY: '' })
  })

  it('changes nothing without one', () => {
    const env = { PATH: '/usr/bin', LD_LIBRARY_PATH: '/opt/lib' }
    expect(withoutAppImage(env)).toEqual(env)
  })

  it('is told from an app that was started inside another AppImage', () => {
    const env = { APPDIR, APPIMAGE: '/home/me/other.AppImage' }
    expect(inAppImage(env, `${APPDIR}/resources/core`)).toBe(true)
    expect(inAppImage(env, '/opt/skanda/resources/core')).toBe(false)
    expect(inAppImage(env, `${APPDIR}-2/resources/core`)).toBe(false)
    expect(inAppImage({}, '/opt/skanda/resources/core')).toBe(false)
  })
})

describe('the kept core', () => {
  it('replaces an older one and can be run', () => {
    const folder = mkdtempSync(join(tmpdir(), 'keep-'))
    const binary = join(folder, 'bundled')
    writeFileSync(binary, 'new')
    chmodSync(binary, 0o555)
    mkdirSync(join(folder, 'profile'))
    writeFileSync(join(folder, 'profile/core'), 'old')
    const kept = keepCore(binary, join(folder, 'profile'))
    expect(kept).toBe(join(folder, 'profile/core'))
    expect(readFileSync(kept, 'utf8')).toBe('new')
    if (process.platform !== 'win32') expect(statSync(kept).mode & 0o777).toBe(0o755)
  })

  it('falls back to the bundled one', () => {
    expect(keepCore('/nowhere/core', join(mkdtempSync(join(tmpdir(), 'keep-')), 'profile'))).toBe('/nowhere/core')
  })
})
