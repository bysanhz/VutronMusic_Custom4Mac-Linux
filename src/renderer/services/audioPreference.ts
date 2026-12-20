import type { AudioLevel } from '../../shared/playbackInfo'
import { vipMembership } from '../api/auth'
import { readNeteaseMembership } from './neteaseMembership'

let cached: { uid: string; until: number; ceiling?: AudioLevel } | undefined

/** Only consult membership for Auto. The server still decides which source is playable. */
export async function membershipCeiling(
  uid: string,
  signal?: AbortSignal
): Promise<AudioLevel | undefined> {
  if (!/^\d+$/.test(uid) || uid === '0') return 'exhigh'
  if (cached?.uid === uid && cached.until > Date.now()) return cached.ceiling
  const timeout = AbortSignal.timeout(2500)
  const info = await vipMembership(
    uid,
    signal ? AbortSignal.any([timeout, signal]) : timeout
  ).catch(() => null)
  signal?.throwIfAborted()
  const member = readNeteaseMembership(info)
  const ceiling =
    member.kind === 'svip'
      ? 'jymaster'
      : member.kind === 'vip'
        ? 'jyeffect'
        : member.kind === 'none' || member.kind === 'music'
          ? 'exhigh'
          : undefined
  cached = {
    uid,
    ceiling,
    until: Math.min(member.expiresAt ?? Infinity, Date.now() + (ceiling ? 300_000 : 30_000))
  }
  return ceiling
}
