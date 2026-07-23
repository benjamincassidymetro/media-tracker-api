import { handleAuthError, requireAuth } from '../_shared/auth.ts'
import { corsResponse } from '../_shared/cors.ts'
import { db } from '../_shared/db.ts'
import { decodeCursor, errorResponse, jsonResponse, paginatedResponse } from '../_shared/response.ts'
import { formatFavorite, type DbFavorite } from '../_shared/types.ts'

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === 'OPTIONS') return corsResponse()

  const url = new URL(req.url)
  const [segment] = url.pathname
    .replace(/^(?:\/functions\/v1)?\/favorites/, '')
    .split('/')
    .filter(Boolean)

  let authUserId: string
  try {
    ;({ userId: authUserId } = await requireAuth(req))
  } catch (err) {
    return handleAuthError(err)
  }

  // /favorites (no segment)
  if (segment === undefined) {
    // GET /favorites
    if (req.method === 'GET') {
      const limit = Math.min(parseInt(url.searchParams.get('limit') ?? '20', 10), 100)
      const after = url.searchParams.get('after')

      let qb = db
        .from('favorites')
        .select('*, media(*)')
        .eq('user_id', authUserId)
        .order('created_at', { ascending: false })
        .order('media_id', { ascending: false })
        .limit(limit + 1)

      if (after) {
        const cursor = decodeCursor(after)
        qb = qb.or(
          `created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},media_id.lt.${cursor.media_id})`,
        )
      }

      const { data, error } = await qb
      if (error) {
        console.error(error)
        return errorResponse(500, 'Something went wrong. Please try again.', 'DATABASE_ERROR')
      }

      const rows = (data ?? []) as DbFavorite[]
      return paginatedResponse(
        rows.slice(0, limit).map(formatFavorite),
        limit,
        (last) => {
          const row = last as ReturnType<typeof formatFavorite>
          return { created_at: row.createdAt, media_id: row.mediaId }
        },
      )
    }

    // POST /favorites
    if (req.method === 'POST') {
      let body: Record<string, unknown>
      try {
        body = await req.json()
      } catch {
        return errorResponse(400, 'Invalid JSON.', 'INVALID_JSON')
      }

      const { mediaId } = body as { mediaId?: number }
      if (!mediaId) return errorResponse(400, 'Missing required field: mediaId.', 'MISSING_FIELDS')

      const { data, error } = await db
        .from('favorites')
        .insert({ user_id: authUserId, media_id: mediaId })
        .select('*, media(*)')
        .single()

      if (error) {
        if (error.code === '23505') {
          return errorResponse(409, 'This item is already in your favorites.', 'DUPLICATE_FAVORITE')
        }
        console.error(error)
        return errorResponse(500, 'Something went wrong. Please try again.', 'DATABASE_ERROR')
      }

      return jsonResponse(formatFavorite(data as DbFavorite), 201)
    }

    return errorResponse(405, 'Method not allowed.', 'METHOD_NOT_ALLOWED')
  }

  // /favorites/{mediaId}
  const mediaId = parseInt(segment, 10)
  if (isNaN(mediaId)) return errorResponse(404, 'Not found.', 'NOT_FOUND')

  // GET /favorites/{mediaId}
  if (req.method === 'GET') {
    const { data, error } = await db
      .from('favorites')
      .select('*, media(*)')
      .eq('user_id', authUserId)
      .eq('media_id', mediaId)
      .single()

    if (error || !data) return errorResponse(404, 'This media item is not in your favorites.', 'NOT_FOUND')
    return jsonResponse(formatFavorite(data as DbFavorite))
  }

  // DELETE /favorites/{mediaId}
  if (req.method === 'DELETE') {
    const { error } = await db
      .from('favorites')
      .delete()
      .eq('user_id', authUserId)
      .eq('media_id', mediaId)

    if (error) {
      console.error(error)
      return errorResponse(500, 'Something went wrong. Please try again.', 'DATABASE_ERROR')
    }

    return new Response(null, { status: 204 })
  }

  return errorResponse(405, 'Method not allowed.', 'METHOD_NOT_ALLOWED')
})
