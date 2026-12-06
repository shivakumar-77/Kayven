import { readdir } from 'node:fs/promises'
import { join } from 'node:path'

export function normalizeFoodDataCentralType(value) {
  const type = String(value || '').toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (type.includes('foundation')) return 'foundation'
  if (type.includes('sr legacy')) return 'sr legacy'
  if (type.includes('fndds') || type.includes('survey')) return 'survey (fndds)'
  if (type.includes('branded')) return 'branded'
  return null
}

export function foodIdBelongsToShard(foodId, shardCount, shardIndex) {
  if (!/^\d+$/.test(String(foodId))) return false
  return BigInt(foodId) % BigInt(shardCount) === BigInt(shardIndex)
}

export function canSelectFoodId(ids, id, maxFoods, truncateAtLimit) {
  if (ids.has(id) || ids.size < maxFoods) return true
  if (truncateAtLimit) return false
  throw new Error(`Food dataset exceeds the safe ${maxFoods.toLocaleString()}-food in-memory limit.`)
}

export function getFoodDataCentralBasis(product = {}, isBranded = false) {
  if (!isBranded) return { amount: 100, unit: 'g', labelServing: null }

  const rawUnit = String(product.servingUnit || '').trim().toLowerCase()
  const unit = ['g', 'gm', 'gram', 'grams'].includes(rawUnit)
    ? 'g'
    : ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'].includes(rawUnit)
      ? 'ml'
      : null
  const servingSize = Number(product.servingSize)
  if (!unit || !Number.isFinite(servingSize) || servingSize <= 0) {
    throw new Error('Branded product requires an explicit positive serving size in grams or millilitres.')
  }

  return {
    amount: 100,
    unit,
    labelServing: {
      amount: servingSize,
      unit,
      grams: unit === 'g' ? servingSize : null,
      millilitres: unit === 'ml' ? servingSize : null,
    },
  }
}

export async function findUsdaCsvDirectory(root) {
  const pending = [{ directory: root, depth: 0 }]
  const candidates = []
  let scannedDirectories = 0

  while (pending.length) {
    const { directory, depth } = pending.pop()
    scannedDirectories += 1
    if (scannedDirectories > 10_000) {
      throw new Error('USDA input contains too many directories to scan safely.')
    }

    const entries = await readdir(directory, { withFileTypes: true })
    const files = new Set(entries.filter(entry => entry.isFile()).map(entry => entry.name))
    if (['food.csv', 'food_nutrient.csv', 'nutrient.csv'].every(file => files.has(file))) {
      candidates.push(directory)
    }
    if (depth < 4) {
      for (const entry of entries) {
        if (entry.isDirectory()) pending.push({ directory: join(directory, entry.name), depth: depth + 1 })
      }
    }
  }

  if (candidates.length !== 1) {
    throw new Error(candidates.length
      ? 'USDA input has multiple directories containing the required food CSV files.'
      : 'Expected food.csv, food_nutrient.csv, and nutrient.csv in the input directory or one of its subdirectories.')
  }
  return candidates[0]
}

export function validateArchiveListing(listing, {
  maxEntries = 100_000,
  maxExtractedBytes = 32 * 1024 ** 3,
} = {}) {
  let entries = 0
  let totalBytes = 0
  for (const line of listing.split(/\r?\n/)) {
    const match = line.match(/^([bcdlps-][rwxStTs-]{9})\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+\d{2}-\w{3}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/)
    if (!match) continue

    const [, mode, sizeText, rawPath] = match
    const entryPath = rawPath.trim()
    const normalizedPath = entryPath.replaceAll('\\', '/')
    const segments = normalizedPath.split('/')
    if (segments.at(-1) === '') segments.pop()
    if (
      mode[0] === 'l'
      || normalizedPath.startsWith('/')
      || /^[A-Za-z]:/.test(normalizedPath)
      || segments.includes('..')
      || segments.includes('')
    ) {
      throw new Error(`Unsafe path or symlink in USDA archive: ${entryPath.slice(0, 120)}`)
    }

    entries += 1
    totalBytes += Number(sizeText)
    if (entries > maxEntries || totalBytes > maxExtractedBytes) {
      throw new Error('USDA archive exceeds the configured extraction limits.')
    }
  }
  if (!entries) throw new Error('The USDA archive contains no readable files.')
  return { entries, totalBytes }
}

export function calculatePerServing(valuePer100, servingAmount) {
  return Number(valuePer100) * Number(servingAmount) / 100
}
