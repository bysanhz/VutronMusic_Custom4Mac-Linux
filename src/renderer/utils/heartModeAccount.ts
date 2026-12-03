/** Local recommendation evidence belongs to the account listening when it was collected. */
export type ListeningAccount = number | null | undefined

export const listeningStorageKey = (base: string, accountId: ListeningAccount): string =>
  accountId ? `${base}:account:${accountId}` : `${base}:guest`

export const isNeteaseEvidenceTrack = (track: { type?: string; matched?: boolean }): boolean =>
  track.type === 'online' || (track.type === 'local' && track.matched === true)

export const NETEASE_LIKE_CHANGED = 'vutronmusic-netease-like-changed'

export interface NeteaseLikeChanged {
  accountId: number
  trackId: number
  liked: boolean
  playbackStartedAt?: number
}
