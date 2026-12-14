export type VideoKind = 'mv' | 'video'
export type VideoDiscoverySource = 'recommend' | 'latest' | 'search'

export const videoIdentity = (item: Record<string, any>) => {
  const id = String(item.vid ?? item.id ?? '').trim()
  const kind: VideoKind =
    item.type === 1 || item.type === 'video' || !/^\d+$/.test(id) ? 'video' : 'mv'
  return { id, kind, key: `${kind}:${id}` }
}

export const videoRoute = (item: Record<string, any>) => {
  const { id, kind } = videoIdentity(item)
  return { path: `/mv/${encodeURIComponent(id)}`, query: { type: kind } }
}

export const videoTitle = (item: Record<string, any>): string => item.name || item.title || ''

export const videoCreators = (item: Record<string, any>): string => {
  if (item.artistName) return item.artistName
  const creators = Array.isArray(item.creator) ? item.creator : [item.creator].filter(Boolean)
  return (creators.length ? creators : item.artists || [])
    .filter(Boolean)
    .map((creator: any) => creator.userName || creator.nickname || creator.name || '')
    .filter(Boolean)
    .join(' / ')
}

export const videoSearchText = (item: Record<string, any>): string =>
  `${videoTitle(item)} ${videoCreators(item)}`.toLocaleLowerCase()

/** Retain card metadata only. Timeline payloads can also contain playback URLs and ads. */
export const recommendedVideoPage = (response: any, offset: number) => {
  if (response?.code !== 200 || !Array.isArray(response.datas)) {
    throw new Error('videoRecommendationsUnavailable')
  }
  const seen = new Set<string>()
  const items: Array<Record<string, any>> = []
  for (const row of response.datas) {
    const data = row?.data
    if (!data || !(data.vid ?? data.id) || !videoTitle(data)) continue
    const { id, kind, key } = videoIdentity(data)
    if (seen.has(key)) continue
    seen.add(key)
    const creator = (
      Array.isArray(data.creator) ? data.creator : [data.creator].filter(Boolean)
    ).map((person: any) => ({
      userId: person.userId,
      userName: person.userName || person.nickname || person.name || ''
    }))
    items.push({
      id,
      type: kind,
      title: videoTitle(data),
      artistName: data.artistName || videoCreators({ creator, artists: data.artists }),
      artistId: data.artistId,
      creator,
      coverUrl: data.coverUrl || data.cover || data.imgurl16v9 || ''
    })
  }
  return {
    items,
    nextOffset: offset + response.datas.length,
    hasMore: items.length > 0 && Boolean(response.hasmore ?? response.hasMore ?? true)
  }
}

export const discoveryVideoPage = (response: any, offset: number, source: VideoDiscoverySource) => {
  if (source === 'recommend') return recommendedVideoPage(response, offset)
  const rows = source === 'latest' ? response?.data : response?.result?.videos
  const total = response?.result?.videoCount
  const hasMore =
    source === 'latest'
      ? response?.hasMore
      : typeof total === 'number' && Array.isArray(rows)
        ? offset + rows.length < total
        : undefined
  return recommendedVideoPage(
    {
      code: response?.code,
      datas: Array.isArray(rows) ? rows.map((data) => ({ data })) : undefined,
      hasmore: hasMore
    },
    offset
  )
}

// One return position for the video list, scoped to its route history entry and account.
export const videoListScroll: {
  position?: {
    path: string
    historyPosition: unknown
    accountId: number | null
    query: string
    scrollTop: number
    cardKey: string
    cardTop?: number
  }
} = {}
