import path from 'node:path'

export const cacheByteLimit = (limitMiB: unknown) =>
  typeof limitMiB === 'number' && Number.isFinite(limitMiB) && limitMiB >= 0
    ? limitMiB * 1024 * 1024
    : Infinity

/** Only a file created for this song directly inside the selected cache folder is eligible. */
export function isManagedCacheTrack(track: any, directory: string): boolean {
  return (
    track?.type === 'online' &&
    track.cache === true &&
    Number.isSafeInteger(track.id) &&
    typeof track.url === 'string' &&
    path.isAbsolute(track.url) &&
    path.dirname(path.resolve(track.url)) === path.resolve(directory) &&
    path.basename(track.url).startsWith(String(track.id) + '-') &&
    /^\d+-\d+-.+\.(?:mp3|ogg|wav|flac|m4a|aac|mp4|opus|aiff|aif|alac)$/i.test(
      path.basename(track.url)
    )
  )
}
