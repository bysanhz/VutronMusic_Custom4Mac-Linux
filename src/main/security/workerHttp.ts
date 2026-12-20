import dns from 'dns/promises'
import { createWriteStream } from 'node:fs'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import http from 'http'
import https from 'https'
import { isAllowedRemoteAddress, isUnsafeHostname, parseSafeExternalUrl } from './validation'

const MAX_REDIRECTS = 5
const DEFAULT_TIMEOUT_MS = 30_000

type DownloadOptions = {
  maxBytes: number
  timeoutMs?: number
  headers?: Record<string, string>
}

type DownloadResult = {
  buffer: Buffer
  contentType: string
  size: number
  url: string
}

const assertPublicUrl = async (value: string | URL): Promise<URL> => {
  const url = parseSafeExternalUrl(value instanceof URL ? value.toString() : value)
  if (!url || isUnsafeHostname(url.hostname)) {
    throw new Error('下载地址不是受允许的公网 HTTP(S) 地址')
  }

  const addresses = await dns.lookup(url.hostname, { all: true, verbatim: true })
  if (!addresses.length || addresses.some((item) => !isAllowedRemoteAddress(url, item.address))) {
    throw new Error('下载地址解析到了私有或保留 IP')
  }
  return url
}

const normalizeContentType = (value: string | string[] | undefined): string => {
  return String(Array.isArray(value) ? value[0] : value || 'application/octet-stream')
    .split(';')[0]
    .trim()
    .toLowerCase()
}

type FileResult = Omit<DownloadResult, 'buffer'>
const requestTo = async (
  url: URL,
  options: Required<DownloadOptions>,
  createDestination: () => Writable,
  redirectCount = 0
): Promise<FileResult> => {
  await assertPublicUrl(url)

  return await new Promise<FileResult>((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http
    const request = client.get(
      url,
      {
        headers: options.headers,
        timeout: options.timeoutMs
      },
      async (response) => {
        const status = response.statusCode || 0
        if ([301, 302, 303, 307, 308].includes(status)) {
          const location = response.headers.location
          response.resume()
          if (!location) return reject(new Error(`重定向响应缺少 Location：${status}`))
          if (redirectCount >= MAX_REDIRECTS) return reject(new Error('下载重定向次数过多'))

          try {
            const nextUrl = await assertPublicUrl(new URL(location, url))
            resolve(await requestTo(nextUrl, options, createDestination, redirectCount + 1))
          } catch (error) {
            reject(error)
          }
          return
        }

        if (status < 200 || status >= 300) {
          response.resume()
          reject(new Error(`下载失败，HTTP 状态码：${status}`))
          return
        }

        const declaredLength = Number(response.headers['content-length'] || 0)
        if (declaredLength > options.maxBytes) {
          response.destroy()
          reject(new Error('下载内容超过允许大小'))
          return
        }

        let receivedBytes = 0
        const counter = new Transform({
          transform(chunk: Buffer, _encoding, done) {
            receivedBytes += chunk.length
            if (receivedBytes > options.maxBytes) return done(new Error('下载内容超过允许大小'))
            done(null, chunk)
          }
        })
        try {
          await pipeline(response, counter, createDestination())
          resolve({
            contentType: normalizeContentType(response.headers['content-type']),
            size: receivedBytes,
            url: url.toString()
          })
        } catch (error) {
          reject(error)
        }
      }
    )

    request.on('timeout', () => request.destroy(new Error('下载请求超时')))
    request.on('error', reject)
  })
}

const defaults = (options: DownloadOptions) => ({
  maxBytes: options.maxBytes,
  timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  headers: options.headers ?? {}
})

export const downloadPublicFile = async (
  value: string | URL,
  filename: string,
  options: DownloadOptions
): Promise<FileResult> =>
  requestTo(await assertPublicUrl(value), defaults(options), () =>
    createWriteStream(filename, { flags: 'wx', mode: 0o600 })
  )

export const downloadPublicBuffer = async (
  value: string | URL,
  options: DownloadOptions
): Promise<DownloadResult> => {
  const chunks: Buffer[] = []
  const result = await requestTo(
    await assertPublicUrl(value),
    defaults(options),
    () =>
      new Writable({
        write(chunk: Buffer, _encoding, done) {
          chunks.push(chunk)
          done()
        }
      })
  )
  return { ...result, buffer: Buffer.concat(chunks, result.size) }
}
