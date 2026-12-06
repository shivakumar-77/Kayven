import { NextRequest, NextResponse } from 'next/server'
import { FOOD_DATABASE } from '@/lib/foodDatabase'
import { normalizeOpenFoodFactsImageUrl, searchFoodCatalog } from '@/lib/server/food-catalog'
import { enforceFoodApiRateLimit } from '@/lib/server/food-api-security'

type UsdaNutrient = {
  nutrientName?: string
  value?: number
}

type UsdaFood = {
  fdcId?: number
  description?: string
  brandOwner?: string
  brandName?: string
  servingSize?: number
  servingSizeUnit?: string
  foodNutrients?: UsdaNutrient[]
}

function usdaNutrientValue(food: UsdaFood, names: string[]): number | null {
  const nutrient = food.foodNutrients?.find(item => names.includes(String(item.nutrientName || '').toLowerCase()))
  const value = Number(nutrient?.value)
  return nutrient && Number.isFinite(value) ? value : null
}

function offNutrientValue(value: unknown, precision = 1): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  const factor = 10 ** precision
  return Math.round(parsed * factor) / factor
}

function normalizeUsdaFood(food: UsdaFood): Record<string, unknown> | null {
  const sourceFoodId = food.fdcId
  const name = String(food.description || '').trim()
  if (!sourceFoodId || !name) return null

  const servingSize = Number(food.servingSize)
  const servingUnit = String(food.servingSizeUnit || 'g').trim() || 'g'

  return {
    id: `usda_${sourceFoodId}`,
    source: 'usda',
    sourceFoodId: String(sourceFoodId),
    name,
    name_local: null,
    category: 'USDA FoodData Central',
    brand: food.brandOwner || food.brandName || null,
    // FoodData Central search nutrients use a 100 g basis. Keep this base for
    // the existing quantity scaler and retain package servings as source metadata.
    serving_size: 100,
    serving_unit: 'g',
    source_serving_size: Number.isFinite(servingSize) && servingSize > 0 ? servingSize : null,
    source_serving_unit: servingUnit,
    cal: usdaNutrientValue(food, ['energy']),
    protein: usdaNutrientValue(food, ['protein']),
    carb: usdaNutrientValue(food, ['carbohydrate, by difference', 'carbohydrate']),
    fat: usdaNutrientValue(food, ['total lipid (fat)', 'total fat (nlea)']),
    fiber: usdaNutrientValue(food, ['fiber, total dietary', 'dietary fiber']),
    sugar: usdaNutrientValue(food, ['sugars, total including nlea', 'sugars, total']),
    sodium: usdaNutrientValue(food, ['sodium, na']),
    is_indian: null,
  }
}

async function searchUsdaFoods(query: string): Promise<Record<string, unknown>[]> {
  const apiKey = process.env.USDA_API_KEY
  if (!apiKey) return []

  try {
    const url = new URL('https://api.nal.usda.gov/fdc/v1/foods/search')
    url.searchParams.set('api_key', apiKey)
    url.searchParams.set('query', query)
    url.searchParams.set('pageSize', '10')
    const response = await fetch(url, { signal: AbortSignal.timeout(4000), cache: 'no-store' })
    if (!response.ok) {
      console.warn('[Kayven Food Search] USDA search unavailable', { status: response.status })
      return []
    }

    const payload = await response.json() as { foods?: UsdaFood[] }
    const foods = (payload.foods || [])
      .map(normalizeUsdaFood)
      .filter((food): food is Record<string, unknown> => food !== null)
    return foods
  } catch {
    console.warn('[Kayven Food Search] USDA search request failed')
    return []
  }
}

export async function GET(req: NextRequest) {
  const rateLimitResponse = await enforceFoodApiRateLimit(req, 'search')
  if (rateLimitResponse) return rateLimitResponse

  const q = (req.nextUrl.searchParams.get('q') || '').trim()
  const cat = (req.nextUrl.searchParams.get('cat') || '').trim()
  const pageValue = req.nextUrl.searchParams.get('page') || '0'
  if (q.length > 100 || cat.length > 80 || !/^\d+$/.test(pageValue)) {
    return NextResponse.json({ error: 'Invalid search parameters' }, { status: 400 })
  }
  const page = Number(pageValue)
  if (!Number.isSafeInteger(page) || page > 5000) {
    return NextResponse.json({ error: 'Invalid search page' }, { status: 400 })
  }
  const limit = 20

  if (!q && !cat) return NextResponse.json({ results: [] })

  try {
    const needle = q.trim().toLowerCase()
    const localMatches = Object.entries(FOOD_DATABASE)
      .flatMap(([categoryKey, foods]) => foods.map((food, index) => {
        const category = categoryKey.replace(/([A-Z])/g, ' $1').replace(/^./, first => first.toUpperCase())
        return {
          id: `local_${categoryKey}_${index}`,
          source: 'local',
          name: food.name,
          name_local: null,
          category,
          brand: null,
          cal: food.cal,
          protein: food.protein,
          carb: food.carb,
          fat: food.fat,
          fiber: food.fiber,
          serving_size: food.baseQty,
          serving_unit: food.unit,
          is_indian: categoryKey.toLowerCase().includes('indian'),
        }
      }))
      .filter(food => (!needle || food.name.toLowerCase().includes(needle))
        && (!cat || cat.toLowerCase() === 'all' || food.category.toLowerCase() === cat.toLowerCase()))
      .sort((a, b) => Number(b.is_indian) - Number(a.is_indian) || a.name.localeCompare(b.name))
    const localResults = localMatches.slice(page * limit, (page + 1) * limit)
    let catalogResults: Record<string, unknown>[] = []
    let catalogHasMore = false
    try {
      const catalogFoods = await searchFoodCatalog(q, cat, limit + 1, page * limit)
      if (catalogFoods) {
        catalogHasMore = catalogFoods.length > limit
        catalogResults = catalogFoods.slice(0, limit)
      }
    } catch {
      console.warn('[Kayven Food Catalog] Search request failed')
    }

    const combined: Record<string, unknown>[] = []
    const seenNames = new Set<string>()
    for (const food of [...catalogResults, ...localResults]) {
      const nameKey = String(food.name || '').trim().toLowerCase()
      if (!nameKey || seenNames.has(nameKey)) continue
      seenNames.add(nameKey)
      combined.push(food)
    }

    // Keep external sources as a fallback after the persistent and bundled catalogues.
    if (q && page === 0 && combined.length < 10) {
      try {
        const offRes = await fetch(
          `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=10&fields=code,product_name,nutriments,serving_size,brands,image_front_url,image_url`,
          { headers: { 'User-Agent': 'Kayven/2.0 (contact@Kayven.app)' }, signal: AbortSignal.timeout(3000), cache: 'no-store' }
        )
        if (offRes.ok) {
          const offData = await offRes.json()
          const offFoods = (offData.products || [])
            .filter((p: any) => p.code && p.product_name && p.nutriments?.['energy-kcal_100g'])
            .slice(0, 10)
            .map((p: any) => ({
              id: 'off_' + p.code,
              sourceFoodId: String(p.code),
              name: p.product_name,
              name_local: null,
              category: 'Packaged Foods',
              brand: p.brands || null,
              cal: offNutrientValue(p.nutriments['energy-kcal_100g'], 0),
              protein: offNutrientValue(p.nutriments['proteins_100g']),
              carb: offNutrientValue(p.nutriments['carbohydrates_100g']),
              fat: offNutrientValue(p.nutriments['fat_100g']),
              fiber: offNutrientValue(p.nutriments['fiber_100g']),
              serving_size: 100,
              serving_unit: 'g',
              is_indian: null,
              source: 'openfoodfacts',
              image_url: normalizeOpenFoodFactsImageUrl(p.image_front_url || p.image_url),
              image_source_url: /^\d{8,14}$/.test(String(p.code)) ? `https://world.openfoodfacts.org/product/${p.code}` : null,
              image_license: 'CC BY-SA 3.0',
              image_attribution: 'Open Food Facts contributors',
            }))
          for (const food of offFoods) {
            const nameKey = String(food.name || '').trim().toLowerCase()
            if (nameKey && !seenNames.has(nameKey)) {
              seenNames.add(nameKey)
              combined.push(food)
            }
          }
        }
      } catch {
        console.warn('[Kayven Food Search] Open Food Facts search failed')
      }
    }

    if (q && page === 0 && combined.length < 10) {
      const usdaFoods = await searchUsdaFoods(q)
      for (const food of usdaFoods) {
        const nameKey = String(food.name || '').trim().toLowerCase()
        if (nameKey && !seenNames.has(nameKey)) {
          seenNames.add(nameKey)
          combined.push(food)
        }
      }
    }

    return NextResponse.json({
      results: combined.slice(0, limit),
      page,
      hasMore: catalogHasMore || localMatches.length > (page + 1) * limit,
    })
  } catch (err) {
    console.error('[Kayven Food Search] Search failed', err)
    return NextResponse.json({ results: [], error: 'Search failed' }, { status: 500 })
  }
}
