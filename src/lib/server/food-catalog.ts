export type CatalogFood = {
  id: string
  name: string
  name_local: string | null
  category: string
  subcategory: string | null
  cal: number | null
  protein: number | null
  carb: number | null
  fat: number | null
  fiber: number | null
  sodium: number | null
  sugar: number | null
  serving_size: number | null
  serving_unit: string | null
  barcode: string | null
  brand: string | null
  is_indian: boolean
  source: string | null
  sourceFoodId: string | null
  sourceRecordId: string | null
  image_url: string | null
  image_source_url: string | null
  image_license: string | null
  image_attribution: string | null
}

export function normalizeOpenFoodFactsImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value)
    if (
      url.protocol === 'https:'
      && url.hostname === 'images.openfoodfacts.org'
      && url.pathname.startsWith('/images/products/')
    ) return url.toString()
  } catch {
    return null
  }
  return null
}

function nullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function normalizeCatalogFood(value: unknown): CatalogFood | null {
  if (!value || typeof value !== 'object') return null
  const row = value as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id : ''
  const name = typeof row.name === 'string' ? row.name.trim() : ''
  if (!id || !name) return null

  return {
    id,
    name,
    name_local: typeof row.name_local === 'string' ? row.name_local : null,
    category: typeof row.category === 'string' ? row.category : '',
    subcategory: typeof row.subcategory === 'string' ? row.subcategory : null,
    cal: nullableNumber(row.cal),
    protein: nullableNumber(row.protein),
    carb: nullableNumber(row.carb),
    fat: nullableNumber(row.fat),
    fiber: nullableNumber(row.fiber),
    sodium: nullableNumber(row.sodium),
    sugar: nullableNumber(row.sugar),
    serving_size: nullableNumber(row.serving_size),
    serving_unit: typeof row.serving_unit === 'string' ? row.serving_unit : null,
    barcode: typeof row.barcode === 'string' ? row.barcode : null,
    brand: typeof row.brand === 'string' ? row.brand : null,
    is_indian: row.is_indian === true,
    source: typeof row.source === 'string' ? row.source : null,
    sourceFoodId: typeof row.source_food_id === 'string' ? row.source_food_id : null,
    sourceRecordId: typeof row.source_record_id === 'string' ? row.source_record_id : null,
    image_url: normalizeOpenFoodFactsImageUrl(row.image_url),
    image_source_url: typeof row.image_source_url === 'string' ? row.image_source_url : null,
    image_license: typeof row.image_license === 'string' ? row.image_license : null,
    image_attribution: typeof row.image_attribution === 'string' ? row.image_attribution : null,
  }
}

async function attachFoodImages(foods: CatalogFood[], supabaseUrl: string, anonKey: string): Promise<CatalogFood[]> {
  const ids = [...new Set(foods.map(food => food.id))]
  if (!ids.length) return foods

  const endpoint = new URL('/rest/v1/food_images', supabaseUrl)
  endpoint.searchParams.set('food_id', `in.(${ids.join(',')})`)
  endpoint.searchParams.set('select', 'food_id,image_url,source_url,license,attribution')
  const response = await fetch(endpoint, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(3000),
  })
  if (!response.ok) {
    console.warn('[Kayven Food Catalog] Image lookup unavailable', { status: response.status })
    return foods
  }

  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) {
    console.warn('[Kayven Food Catalog] Image lookup returned an invalid response')
    return foods
  }

  const imagesByFoodId = new Map<string, Record<string, unknown>>()
  for (const value of payload) {
    if (!value || typeof value !== 'object') continue
    const image = value as Record<string, unknown>
    const foodId = typeof image.food_id === 'string' ? image.food_id : ''
    const imageUrl = normalizeOpenFoodFactsImageUrl(image.image_url)
    if (foodId && imageUrl) imagesByFoodId.set(foodId, image)
  }

  return foods.map(food => {
    const image = imagesByFoodId.get(food.id)
    return image ? {
      ...food,
      image_url: normalizeOpenFoodFactsImageUrl(image.image_url),
      image_source_url: typeof image.source_url === 'string' ? image.source_url : null,
      image_license: typeof image.license === 'string' ? image.license : null,
      image_attribution: typeof image.attribution === 'string' ? image.attribution : null,
    } : food
  })
}

export async function searchFoodCatalog(
  query: string,
  category: string,
  limit: number,
  offset: number
): Promise<CatalogFood[] | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) return null

  const endpoint = new URL('/rest/v1/rpc/search_food_catalog', supabaseUrl)
  endpoint.searchParams.set('search_query', query)
  endpoint.searchParams.set('category_filter', category)
  endpoint.searchParams.set('requested_limit', String(limit))
  endpoint.searchParams.set('requested_offset', String(offset))

  const response = await fetch(endpoint, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
  })
  if (!response.ok) {
    console.warn('[Kayven Food Catalog] Search unavailable', { status: response.status })
    return null
  }

  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) {
    console.warn('[Kayven Food Catalog] Search returned an invalid response')
    return null
  }

  const foods = payload
    .map(normalizeCatalogFood)
    .filter((food): food is CatalogFood => food !== null)
  return attachFoodImages(foods, supabaseUrl, anonKey)
}

export async function searchFoodBarcode(barcode: string): Promise<CatalogFood | null> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!supabaseUrl || !anonKey) return null

  const endpoint = new URL('/rest/v1/rpc/search_food_barcode', supabaseUrl)
  endpoint.searchParams.set('search_barcode', barcode)
  const response = await fetch(endpoint, {
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(4000),
  })
  if (!response.ok) {
    console.warn('[Kayven Food Catalog] Barcode search unavailable', { status: response.status })
    return null
  }

  const payload: unknown = await response.json()
  if (!Array.isArray(payload)) {
    console.warn('[Kayven Food Catalog] Barcode search returned an invalid response')
    return null
  }

  const food = payload.map(normalizeCatalogFood).find((item): item is CatalogFood => item !== null) || null
  if (!food) return null
  return (await attachFoodImages([food], supabaseUrl, anonKey))[0]
}
