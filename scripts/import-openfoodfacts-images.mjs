import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import { createGunzip } from 'node:zlib'
import { readCsvStream } from './usda-csv.mjs'

const MAX_FILE_BYTES = 5 * 1024 ** 3
const MAX_BATCH_SIZE = 500
const LICENSE = 'CC BY-SA 3.0'
const ATTRIBUTION = 'Open Food Facts contributors'

function parseOptions(args) {
  const options = new Map()
  for (let index = 0; index < args.length; index += 1) {
    const key = args[index]
    if (key === '--license-confirmed' || key === '--backup-confirmed') {
      if (options.has(key)) throw new Error(`Option ${key} was supplied more than once.`)
      options.set(key, true)
      continue
    }
    if (!['--input-file', '--project-ref', '--batch-size'].includes(key) || options.has(key)) {
      throw new Error(`Unknown or duplicate option: ${key}`)
    }
    const value = args[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`Option ${key} requires a value.`)
    options.set(key, value)
    index += 1
  }
  return options
}

function getImageUrl(row) {
  for (const field of ['image_front_url', 'image_url', 'image_front_small_url']) {
    const value = String(row[field] || '').trim()
    if (!value) continue
    try {
      const url = new URL(value)
      if (
        url.protocol === 'https:'
        && url.hostname === 'images.openfoodfacts.org'
        && url.pathname.startsWith('/images/products/')
      ) return url.toString()
    } catch {
      continue
    }
  }
  return null
}

async function postImageBatch(endpoint, serviceRoleKey, batch) {
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ image_batch: batch }),
    signal: AbortSignal.timeout(30_000),
    cache: 'no-store',
  })
  if (!response.ok) {
    const details = (await response.text()).slice(0, 1000)
    throw new Error(`Image import RPC failed (${response.status}): ${details}`)
  }
  const payload = await response.json()
  if (!Array.isArray(payload) || payload.length !== 1) {
    throw new Error('Image import RPC returned an invalid response.')
  }
  return payload[0]
}

async function main() {
  const options = parseOptions(process.argv.slice(2))
  const inputPath = options.get('--input-file')
  const projectRef = options.get('--project-ref')
  const batchSize = Number(options.get('--batch-size') || 100)
  if (!inputPath || !projectRef) {
    throw new Error('Usage: node scripts/import-openfoodfacts-images.mjs --input-file <products.tsv.gz> --project-ref <ref> --backup-confirmed --license-confirmed [--batch-size 1-500]')
  }
  if (!/^[a-z0-9-]{8,40}$/.test(projectRef)) throw new Error('Invalid Supabase project reference.')
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
    throw new Error(`Batch size must be an integer from 1 to ${MAX_BATCH_SIZE}.`)
  }
  if (options.get('--backup-confirmed') !== true) throw new Error('A verified recovery point is required before importing.')
  if (options.get('--license-confirmed') !== true) {
    throw new Error('Confirm that Open Food Facts data and image licenses and attribution have been reviewed.')
  }

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) throw new Error('Supabase URL and service-role key are required.')
  const parsedSupabaseUrl = new URL(supabaseUrl)
  const configuredProjectRef = parsedSupabaseUrl.hostname.split('.')[0]
  if (configuredProjectRef !== projectRef) throw new Error('The explicit project reference does not match the configured Supabase project.')

  const resolvedInputPath = resolve(inputPath)
  const fileInfo = await stat(resolvedInputPath)
  if (!fileInfo.isFile() || fileInfo.size < 1 || fileInfo.size > MAX_FILE_BYTES) {
    throw new Error('Input must be a non-empty local export no larger than 5 GiB.')
  }
  const source = createReadStream(resolvedInputPath, { encoding: 'utf8' })
  const stream = resolvedInputPath.endsWith('.gz') ? source.pipe(createGunzip()) : source
  const endpoint = new URL('/rest/v1/rpc/import_openfoodfacts_food_images', supabaseUrl).toString()
  let batch = []
  let scannedRows = 0
  let matchedImages = 0
  let skippedRows = 0

  console.log(`[Open Food Facts Images] Reading ${basename(resolvedInputPath)} for project ${projectRef}.`)
  for await (const record of readCsvStream(stream, basename(resolvedInputPath), '\t')) {
    scannedRows += 1
    if (!record.row) {
      skippedRows += 1
      continue
    }
    const rawCode = String(record.row.code || '').trim()
    if (!/^\d{8,14}$/.test(rawCode)) {
      skippedRows += 1
      continue
    }
    const imageUrl = getImageUrl(record.row)
    if (!imageUrl) {
      skippedRows += 1
      continue
    }

    batch.push({
      product_code: rawCode,
      image_url: imageUrl,
      source_url: `https://world.openfoodfacts.org/product/${rawCode}`,
      license: LICENSE,
      attribution: ATTRIBUTION,
    })
    if (batch.length < batchSize) continue

    const result = await postImageBatch(endpoint, serviceRoleKey, batch)
    matchedImages += Number(result.imported_count || 0)
    skippedRows += Number(result.skipped_count || 0)
    batch = []
    if (scannedRows % 100_000 === 0) {
      console.log(`[Open Food Facts Images] Scanned ${scannedRows.toLocaleString()} rows; matched ${matchedImages.toLocaleString()} images.`)
    }
  }

  if (batch.length) {
    const result = await postImageBatch(endpoint, serviceRoleKey, batch)
    matchedImages += Number(result.imported_count || 0)
    skippedRows += Number(result.skipped_count || 0)
  }

  console.log(`[Open Food Facts Images] Finished: scanned ${scannedRows.toLocaleString()} rows, upserted ${matchedImages.toLocaleString()} images, skipped ${skippedRows.toLocaleString()} malformed or unmatched rows.`)
}

main().catch(error => {
  console.error(`[Open Food Facts Images] ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
})
