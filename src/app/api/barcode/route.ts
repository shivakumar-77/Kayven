import { NextRequest, NextResponse } from 'next/server'
import { normalizeOpenFoodFactsImageUrl, searchFoodBarcode } from '@/lib/server/food-catalog'
import { enforceFoodApiRateLimit } from '@/lib/server/food-api-security'

function nutrientValue(value: unknown, precision: number): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0) return null
  const factor = 10 ** precision
  return Math.round(parsed * factor) / factor
}

export async function GET(req: NextRequest) {
  const rateLimitResponse = await enforceFoodApiRateLimit(req, 'barcode')
  if (rateLimitResponse) return rateLimitResponse

  const code = new URL(req.url).searchParams.get('code')

  // Input validation
  if (!code) return NextResponse.json({ error: 'No barcode' }, { status: 400 })
  if (!/^\d{6,14}$/.test(code.trim())) {
    return NextResponse.json({ error: 'Invalid barcode format' }, { status: 400 })
  }

  try {
    try {
      const food = await searchFoodBarcode(code.trim())
      if (food) {
        return NextResponse.json({
          result: {
            id: food.id,
            source: food.source,
            sourceFoodId: food.sourceFoodId,
            sourceRecordId: food.sourceRecordId,
            name: food.name,
            qty: food.serving_size || 100,
            unit: food.serving_unit || 'g',
            cal: food.cal,
            protein: food.protein,
            carb: food.carb,
            fat: food.fat,
            fiber: food.fiber,
            image_url: food.image_url,
            image_source_url: food.image_source_url,
            image_license: food.image_license,
            image_attribution: food.image_attribution,
          },
        })
      }
    } catch {
      console.warn('[Kayven Barcode] Catalogue lookup failed')
    }

    const res = await fetch(
      'https://world.openfoodfacts.org/api/v2/product/' + encodeURIComponent(code.trim()) + '.json',
      { headers: { 'User-Agent': 'Kayven/2.0 (contact@Kayven.app)' }, cache: 'no-store' }
    )
    if (!res.ok) return NextResponse.json({ error: 'Product not found' }, { status: 404 })
    const data = await res.json()
    if (data.status !== 1 || !data.product) return NextResponse.json({ error: 'Product not found' }, { status: 404 })

    const p = data.product, n = p.nutriments ?? {}
    const name = (p.product_name || p.generic_name || '').trim()
    if (!name) return NextResponse.json({ error: 'Product name missing' }, { status: 404 })

    return NextResponse.json({
      result: {
        name,
        id: 'off_' + code.trim(),
        source: 'openfoodfacts',
        sourceFoodId: code.trim(),
        sourceRecordId: null,
        qty: 100, unit: 'g',
        cal: nutrientValue(n['energy-kcal_100g'] ?? n['energy-kcal'], 0),
        protein: nutrientValue(n.proteins_100g, 1),
        carb: nutrientValue(n.carbohydrates_100g, 1),
        fat: nutrientValue(n.fat_100g, 1),
        fiber: nutrientValue(n.fiber_100g, 1),
        image_url: normalizeOpenFoodFactsImageUrl(p.image_front_url || p.image_url),
        image_source_url: `https://world.openfoodfacts.org/product/${code.trim()}`,
        image_license: 'CC BY-SA 3.0',
        image_attribution: 'Open Food Facts contributors',
      }
    })
  } catch {
    console.warn('[Kayven Barcode] Lookup failed')
    return NextResponse.json({ error: 'Lookup failed' }, { status: 500 })
  }
}
