import { mvDetail, mvDetailInfo, mvUrl, videoDetail, videoDetailInfo, videoUrl } from '../api/mv'
import type { VideoKind } from '../utils/videoCollection'

export type VideoSource = { src: string; type: string; size: number }

export const loadVideoPlayback = async (
  id: string,
  kind: VideoKind,
  preferred = 1080,
  signal?: AbortSignal
) => {
  const response = kind === 'mv' ? await mvDetail(Number(id)) : await videoDetail(id)
  if (response?.code !== 200 || !response.data) throw new Error('detailUnavailable')
  const detail = response.data
  const resolutions: number[] =
    kind === 'mv'
      ? (detail.brs || []).map((item: any) => Number(item.br))
      : (detail.resolutions || []).map((item: any) => Number(item.resolution))
  const qualities = [...new Set(resolutions.filter((value) => value > 0))].sort((a, b) => b - a)
  signal?.throwIfAborted()
  const info = (kind === 'mv' ? mvDetailInfo(Number(id)) : videoDetailInfo(id))
    .then((result) =>
      result?.code === 200
        ? { liked: Boolean(result.liked), likedCount: Number(result.likedCount) || 0 }
        : null
    )
    .catch(() => null)
  if (!qualities.length) qualities.push(1080)
  const first = qualities.find((q) => q <= preferred) ?? qualities.at(-1)!
  const resolveQuality = async (quality: number): Promise<VideoSource[]> => {
    signal?.throwIfAborted()
    const result = await (kind === 'mv'
      ? mvUrl({ id: Number(id), r: quality }, signal)
      : videoUrl(id, quality, signal))
    const urls = kind === 'mv' ? [result?.data] : result?.urls
    if (result?.code !== 200 || !Array.isArray(urls)) throw new Error('sourceUnavailable')
    const sources = urls
      .filter((item) => typeof item?.url === 'string' && /^https?:\/\//i.test(item.url))
      .map((item) => ({
        src: item.url.replace(/^http:/, 'https:'),
        type: 'video/mp4',
        size: Number(item.r) || quality
      }))
    if (!sources.length) throw new Error('sourceUnavailable')
    return sources
  }

  // Give the preferred quality a head start. A slow CDN or counter must not gate playback.
  const primary = resolveQuality(first)
  const startOthers = Promise.race([
    primary.then(
      () => {},
      () => {}
    ),
    new Promise<void>((resolve) => setTimeout(resolve, 300))
  ])
  const jobs = [
    primary,
    ...qualities.filter((q) => q !== first).map((q) => startOthers.then(() => resolveQuality(q)))
  ]
  const sources = await Promise.any(jobs)
  return {
    data: {
      id,
      name: detail.name || detail.title || '',
      artistId: kind === 'mv' ? detail.artistId : undefined,
      artistName: detail.artistName || detail.creator?.nickname || detail.creator?.userName || '',
      creatorId: kind === 'video' ? detail.creator?.userId : undefined,
      desc: detail.desc || detail.description || '',
      cover: detail.cover || detail.coverUrl || '',
      publishTime:
        kind === 'video' && typeof detail.publishTime === 'number'
          ? new Date(detail.publishTime).toLocaleDateString()
          : detail.publishTime || '',
      playCount: detail.playCount || detail.playTime || 0,
      liked: false,
      likedCount: 0,
      subed: Boolean(detail.subed),
      subCount: Number(detail.subCount || detail.subscribeCount) || 0
    },
    sources,
    info,
    qualities: jobs.map((job) => job.catch(() => []))
  }
}
