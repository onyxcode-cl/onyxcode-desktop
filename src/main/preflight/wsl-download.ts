/** MSI oficial con SHA fijado. La URL y la huella son del proyecto, nunca del renderer. */
import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export async function downloadWslMsi(
  fetcher: (url: string, init: { signal: AbortSignal }) => Promise<Response>,
  asset: { url: string; sha256: string },
  dest: string
): Promise<void> {
  const signal = AbortSignal.timeout(10 * 60_000)
  const response = await fetcher(asset.url, { signal })
  if (!response.ok || !response.body) throw new Error('WSL download failed')
  const hash = createHash('sha256')
  let size = 0
  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      new Transform({
        transform(chunk: Buffer, _encoding, cb) {
          size += chunk.length
          if (size > 350_000_000) return cb(new Error('WSL installer too large'))
          hash.update(chunk)
          cb(null, chunk)
        }
      }),
      createWriteStream(dest, { flags: 'wx', mode: 0o600 }),
      { signal }
    )
    if (hash.digest('hex') !== asset.sha256) throw Object.assign(new Error('WSL hash mismatch'), { code: 'hash' })
  } catch (e) {
    await rm(dest, { force: true })
    throw e
  }
}
