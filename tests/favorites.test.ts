import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { api } from './helpers/client.ts'
import { createTestUser, deleteUser, getTestMediaId, type TestUser } from './helpers/setup.ts'

/** Fetch several distinct media ids of a type so tests don't collide on one shared id. */
async function getMediaIds(token: string, type: 'book' | 'movie' | 'show', count: number): Promise<number[]> {
  const res = await api(`/media?type=${type}&limit=${count}`, { token })
  if (!res.ok) throw new Error(`getMediaIds failed: ${res.status}`)
  const items = (await res.json()) as { id: number }[]
  if (items.length < count) throw new Error(`Need ${count} media of type "${type}", got ${items.length}`)
  return items.slice(0, count).map((m) => m.id)
}

describe('/favorites', () => {
  let user: TestUser
  let other: TestUser
  // A pool of distinct media ids so each scenario can use its own without coupling.
  let movieIds: number[]

  beforeAll(async () => {
    user = await createTestUser('favorites')
    other = await createTestUser('favorites-other')
    movieIds = await getMediaIds(user.accessToken, 'movie', 6)
  })

  afterAll(async () => {
    await deleteUser(user.id)
    await deleteUser(other.id)
  })

  // -------------------------------------------------------------------------
  // POST /favorites
  // -------------------------------------------------------------------------
  describe('POST /favorites', () => {
    it('adds a favorite and returns the full entry with media', async () => {
      const mediaId = movieIds[0]
      const res = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId }),
      })
      expect(res.status).toBe(201)
      const body = await res.json()
      expect(body).toMatchObject({ mediaId, userId: user.id })
      expect(typeof body.createdAt).toBe('string')
      expect(body.media).toBeDefined()
      expect(body.media.id).toBe(mediaId)
    })

    it('returns 409 with DUPLICATE_FAVORITE on duplicate add', async () => {
      const mediaId = movieIds[0]
      const res = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId }),
      })
      expect(res.status).toBe(409)
      const body = await res.json()
      expect(body.code).toBe('DUPLICATE_FAVORITE')
    })

    it('returns 400 MISSING_FIELDS when mediaId is absent', async () => {
      const res = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(400)
      expect((await res.json()).code).toBe('MISSING_FIELDS')
    })

    it('returns 400 INVALID_JSON for a malformed body', async () => {
      const res = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: 'not json',
      })
      expect(res.status).toBe(400)
      expect((await res.json()).code).toBe('INVALID_JSON')
    })

    it('returns 401 without auth', async () => {
      const res = await api('/favorites', {
        method: 'POST',
        body: JSON.stringify({ mediaId: movieIds[0] }),
      })
      expect(res.status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // GET /favorites/{mediaId}  (status check for the Media Detail screen)
  // -------------------------------------------------------------------------
  describe('GET /favorites/{mediaId}', () => {
    it('returns 200 with the favorite when favorited', async () => {
      const res = await api(`/favorites/${movieIds[0]}`, { token: user.accessToken })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toMatchObject({ mediaId: movieIds[0], userId: user.id })
      expect(body.media).toBeDefined()
    })

    it('returns 404 for a media item that is not favorited (normal, not an error)', async () => {
      const res = await api(`/favorites/${movieIds[5]}`, { token: user.accessToken })
      expect(res.status).toBe(404)
    })

    it('returns 404 for a media id that does not exist', async () => {
      const res = await api('/favorites/999999', { token: user.accessToken })
      expect(res.status).toBe(404)
    })

    it('returns 401 without auth', async () => {
      expect((await api(`/favorites/${movieIds[0]}`)).status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // GET /favorites  (list)
  // -------------------------------------------------------------------------
  describe('GET /favorites', () => {
    it('returns a bare array with pagination metadata in headers', async () => {
      const res = await api('/favorites', { token: user.accessToken })
      expect(res.status).toBe(200)
      expect(res.headers.get('x-has-more')).toMatch(/true|false/)
      const items = (await res.json()) as { mediaId: number }[]
      expect(Array.isArray(items)).toBe(true)
      expect(items.some((i) => i.mediaId === movieIds[0])).toBe(true)
    })

    it('orders by createdAt descending (newest favorite first)', async () => {
      // movieIds[1] is favorited after movieIds[0], so it should sort ahead of it.
      await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: movieIds[1] }),
      })

      const res = await api('/favorites', { token: user.accessToken })
      const items = (await res.json()) as { createdAt: string; mediaId: number; }[]

      // Whole list must be non-increasing by createdAt.
      for (let i = 1; i < items.length; i++) {
        expect(items[i - 1].createdAt >= items[i].createdAt).toBe(true)
      }

      const idx0 = items.findIndex((i) => i.mediaId === movieIds[0])
      const idx1 = items.findIndex((i) => i.mediaId === movieIds[1])
      expect(idx1).toBeGreaterThanOrEqual(0)
      expect(idx1).toBeLessThan(idx0)
    })

    it('respects ?limit and signals more via X-Has-More', async () => {
      const res = await api('/favorites?limit=1', { token: user.accessToken })
      expect(res.status).toBe(200)
      const items = (await res.json()) as unknown[]
      expect(items.length).toBe(1)
      // Two items are favorited at this point, so a limit of 1 must page.
      expect(res.headers.get('x-has-more')).toBe('true')
      expect(res.headers.get('x-next-cursor')).toBeTruthy()
    })

    it('pages through with ?after until exhausted without duplicates', async () => {
      const seen = new Set<number>()
      let after: null | string = null
      for (let page = 0; page < 10; page++) {
        const res: Response = await api(`/favorites?limit=1${after ? `&after=${after}` : ''}`, {
          token: user.accessToken,
        })
        expect(res.status).toBe(200)
        const items = (await res.json()) as { mediaId: number }[]
        items.forEach((i) => {
          expect(seen.has(i.mediaId)).toBe(false)
          seen.add(i.mediaId)
        })
        if (res.headers.get('x-has-more') !== 'true') break
        after = res.headers.get('x-next-cursor')
      }
      expect(seen.has(movieIds[0])).toBe(true)
      expect(seen.has(movieIds[1])).toBe(true)
    })

    it('returns 401 without auth', async () => {
      expect((await api('/favorites')).status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // Independence from the library + no activity side-effect
  // -------------------------------------------------------------------------
  describe('independence from library and activity', () => {
    it('can favorite an item that is not in the library, and it does not appear in the library', async () => {
      const mediaId = movieIds[2]
      const favRes = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId }),
      })
      expect(favRes.status).toBe(201)

      // Not added to /library, so a library lookup should 404.
      const libRes = await api(`/library/${mediaId}`, { token: user.accessToken })
      expect(libRes.status).toBe(404)
    })

    it('can favorite an item that IS in the library, independent of its status', async () => {
      const mediaId = movieIds[3]
      const addLib = await api('/library', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId, status: 'finished' }),
      })
      expect(addLib.status).toBe(201)

      const favRes = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId }),
      })
      expect(favRes.status).toBe(201)

      // Both records coexist.
      expect((await api(`/favorites/${mediaId}`, { token: user.accessToken })).status).toBe(200)
      expect((await api(`/library/${mediaId}`, { token: user.accessToken })).status).toBe(200)

      await api(`/library/${mediaId}`, { method: 'DELETE', token: user.accessToken })
    })

    it('does not create an activity record when favoriting', async () => {
      // A dedicated user whose only action is favoriting — activity must stay empty.
      const quiet = await createTestUser('favorites-quiet')
      try {
        const mediaId = await getTestMediaId(quiet.accessToken, 'book')
        await api('/favorites', {
          method: 'POST',
          token: quiet.accessToken,
          body: JSON.stringify({ mediaId }),
        })

        const actRes = await api(`/users/${quiet.id}/activity`, { token: quiet.accessToken })
        expect(actRes.status).toBe(200)
        const activities = (await actRes.json()) as unknown[]
        expect(activities.length).toBe(0)
      } finally {
        await deleteUser(quiet.id)
      }
    })
  })

  // -------------------------------------------------------------------------
  // DELETE /favorites/{mediaId}
  // -------------------------------------------------------------------------
  describe('DELETE /favorites/{mediaId}', () => {
    it('removes the favorite and returns 204', async () => {
      const res = await api(`/favorites/${movieIds[0]}`, {
        method: 'DELETE',
        token: user.accessToken,
      })
      expect(res.status).toBe(204)
    })

    it('404s on the single-item GET after removal', async () => {
      const res = await api(`/favorites/${movieIds[0]}`, { token: user.accessToken })
      expect(res.status).toBe(404)
    })

    it('is idempotent — returns 204 even when the item was not favorited', async () => {
      const res = await api(`/favorites/${movieIds[0]}`, {
        method: 'DELETE',
        token: user.accessToken,
      })
      expect(res.status).toBe(204)
    })

    it('returns 401 without auth', async () => {
      const res = await api(`/favorites/${movieIds[1]}`, { method: 'DELETE' })
      expect(res.status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // Unsupported methods
  // -------------------------------------------------------------------------
  describe('method handling', () => {
    it('returns 405 for PUT /favorites (collection)', async () => {
      const res = await api('/favorites', {
        method: 'PUT',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: movieIds[0] }),
      })
      expect(res.status).toBe(405)
    })

    it('returns 405 for PUT /favorites/{mediaId} — favorites have no status to change', async () => {
      const res = await api(`/favorites/${movieIds[1]}`, {
        method: 'PUT',
        token: user.accessToken,
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(405)
    })
  })

  // -------------------------------------------------------------------------
  // GET /users/{id}/favorites  (viewing another user's favorites)
  // -------------------------------------------------------------------------
  describe('GET /users/{id}/favorites', () => {
    it("returns another user's favorites without requiring a follow relationship", async () => {
      const bookId = await getTestMediaId(other.accessToken, 'book')
      const addRes = await api('/favorites', {
        method: 'POST',
        token: other.accessToken,
        body: JSON.stringify({ mediaId: bookId }),
      })
      expect(addRes.status).toBe(201)

      // `user` does not follow `other`.
      const res = await api(`/users/${other.id}/favorites`, { token: user.accessToken })
      expect(res.status).toBe(200)
      expect(res.headers.get('x-has-more')).toMatch(/true|false/)
      const items = (await res.json()) as { mediaId: number; userId: string }[]
      expect(items.some((i) => i.mediaId === bookId)).toBe(true)
      items.forEach((i) => expect(i.userId).toBe(other.id))
    })

    it('returns an empty array for a user with no favorites', async () => {
      const loner = await createTestUser('favorites-loner')
      try {
        const res = await api(`/users/${loner.id}/favorites`, { token: user.accessToken })
        expect(res.status).toBe(200)
        const items = (await res.json()) as unknown[]
        expect(items).toEqual([])
      } finally {
        await deleteUser(loner.id)
      }
    })

    it('returns 401 without auth', async () => {
      expect((await api(`/users/${other.id}/favorites`)).status).toBe(401)
    })
  })
})
