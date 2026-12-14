import { mvDetail, mvDetailInfo, mvUrl, videoDetail, videoDetailInfo, videoUrl } from '../api/mv'
import type { VideoKind } from '../utils/videoCollection'

export const loadVideoPlayback = async (id: string, kind: VideoKind) => {
  const response = kind === 'mv' ? await mvDetail(Number(id)) : await videoDetail(id)
  if (response?.code !== 200 || !response.data) throw new Error('detailUnavailable')
  const detail = response.data
  const resolutions: number[] =
    kind === 'mv'
      ? (detail.brs || []).map((item: any) => Number(item.br))
      : (detail.resolutions || []).map((item: any) => Number(item.resolution))
  const qualities = [...new Set(resolutions.filter((value) => value > 0))].sort((a, b) => b - a)
  const [info, ...responses] = await Promise.all([
    kind === 'mv' ? mvDetailInfo(Number(id)) : videoDetailInfo(id),
    ...(qualities.length ? qualities : [1080]).map((quality) =>
      kind === 'mv' ? mvUrl({ id: Number(id), r: quality }) : videoUrl(id, quality)
    )
  ])
  const sources = responses.flatMap((result) => {
    const urls = kind === 'mv' ? [result?.data] : result?.urls
    if (result?.code !== 200 || !Array.isArray(urls)) return []
    return urls
      .filter((url: any) => typeof url?.url === 'string' && /^https?:\/\//i.test(url.url))
      .map((url: any) => ({
        src: url.url.replace(/^http:/, 'https:'),
        type: 'video/mp4',
        size: Number(url.r) || 1080
      }))
  })
  if (!sources.length) throw new Error('sourceUnavailable')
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
      liked: Boolean(info?.liked),
      likedCount: Number(info?.likedCount) || 0,
      subed: Boolean(detail.subed),
      subCount: Number(detail.subCount || detail.subscribeCount) || 0
    },
    sources
  }
}
