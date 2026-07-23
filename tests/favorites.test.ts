import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { api } from './helpers/client.ts'
import { createTestUser, deleteUser, getTestMediaId, type TestUser } from './helpers/setup.ts'

// supabase/seed.sql provides exactly one media item per type, so these three ids
// are the full catalog available to tests. Scenarios below are sequenced so each
// describe block leaves a known favorites state for the next one.
describe('/favorites', () => {
  let user: TestUser
  let other: TestUser
  let movieId: number
  let showId: number
  let bookId: number

  beforeAll(async () => {
    user = await createTestUser('favorites')
    other = await createTestUser('favorites-other')
    movieId = await getTestMediaId(user.accessToken, 'movie')
    showId = await getTestMediaId(user.accessToken, 'show')
    bookId = await getTestMediaId(user.accessToken, 'book')
  })

  afterAll(async () => {
    await deleteUser(user.id)
    await deleteUser(other.id)
  })

  // -------------------------------------------------------------------------
  // POST /favorites                                     state after: {movie}
  // -------------------------------------------------------------------------
  describe('POST /favorites', () => {
    it('adds a favorite and returns the full entry with media', async () => {
      const res = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: movieId }),
      })
      expect(res.status).toBe(201)
      const body = await res.json()
      expect(body).toMatchObject({ mediaId: movieId, userId: user.id })
      expect(typeof body.createdAt).toBe('string')
      expect(body.media).toBeDefined()
      expect(body.media.id).toBe(movieId)
    })

    it('returns 409 with DUPLICATE_FAVORITE on duplicate add', async () => {
      const res = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: movieId }),
      })
      expect(res.status).toBe(409)
      expect((await res.json()).code).toBe('DUPLICATE_FAVORITE')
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
        body: JSON.stringify({ mediaId: movieId }),
      })
      expect(res.status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // GET /favorites/{mediaId}                            state: {movie}
  // -------------------------------------------------------------------------
  describe('GET /favorites/{mediaId}', () => {
    it('returns 200 with the favorite when favorited', async () => {
      const res = await api(`/favorites/${movieId}`, { token: user.accessToken })
      expect(res.status).toBe(200)
      const body = await res.json()
      expect(body).toMatchObject({ mediaId: movieId, userId: user.id })
      expect(body.media).toBeDefined()
    })

    it('returns 404 for a media item that is not favorited (normal, not an error)', async () => {
      // showId is not favorited until the next block.
      const res = await api(`/favorites/${showId}`, { token: user.accessToken })
      expect(res.status).toBe(404)
    })

    it('returns 404 for a media id that does not exist', async () => {
      const res = await api('/favorites/999999', { token: user.accessToken })
      expect(res.status).toBe(404)
    })

    it('returns 401 without auth', async () => {
      expect((await api(`/favorites/${movieId}`)).status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // GET /favorites                                      state after: {movie, show}
  // -------------------------------------------------------------------------
  describe('GET /favorites', () => {
    it('returns a bare array with pagination metadata in headers', async () => {
      const res = await api('/favorites', { token: user.accessToken })
      expect(res.status).toBe(200)
      expect(res.headers.get('x-has-more')).toMatch(/true|false/)
      const items = (await res.json()) as { mediaId: number }[]
      expect(Array.isArray(items)).toBe(true)
      expect(items.some((i) => i.mediaId === movieId)).toBe(true)
    })

    it('orders by createdAt descending (newest favorite first)', async () => {
      // showId is favorited after movieId, so it must sort ahead of it.
      const add = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: showId }),
      })
      expect(add.status).toBe(201)

      const res = await api('/favorites', { token: user.accessToken })
      const items = (await res.json()) as { createdAt: string; mediaId: number }[]

      for (let i = 1; i < items.length; i++) {
        expect(items[i - 1].createdAt >= items[i].createdAt).toBe(true)
      }

      const idxMovie = items.findIndex((i) => i.mediaId === movieId)
      const idxShow = items.findIndex((i) => i.mediaId === showId)
      expect(idxShow).toBeGreaterThanOrEqual(0)
      expect(idxShow).toBeLessThan(idxMovie)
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
      expect(seen.has(movieId)).toBe(true)
      expect(seen.has(showId)).toBe(true)
    })

    it('returns 401 without auth', async () => {
      expect((await api('/favorites')).status).toBe(401)
    })
  })

  // -------------------------------------------------------------------------
  // Independence from library + no activity  state after: {movie, show, book}
  // -------------------------------------------------------------------------
  describe('independence from library and activity', () => {
    it('can favorite an item that is not in the library, and it stays out of the library', async () => {
      const favRes = await api('/favorites', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: bookId }),
      })
      expect(favRes.status).toBe(201)

      // Never added to /library, so a library lookup must 404.
      expect((await api(`/library/${bookId}`, { token: user.accessToken })).status).toBe(404)
    })

    it('can favorite an item that IS in the library, independent of its status', async () => {
      // showId is already favorited; add it to the library too and assert coexistence.
      const addLib = await api('/library', {
        method: 'POST',
        token: user.accessToken,
        body: JSON.stringify({ mediaId: showId, status: 'finished' }),
      })
      expect(addLib.status).toBe(201)

      expect((await api(`/favorites/${showId}`, { token: user.accessToken })).status).toBe(200)
      expect((await api(`/library/${showId}`, { token: user.accessToken })).status).toBe(200)

      // Removing the library entry must not remove the favorite.
      await api(`/library/${showId}`, { method: 'DELETE', token: user.accessToken })
      expect((await api(`/favorites/${showId}`, { token: user.accessToken })).status).toBe(200)
    })

    it('does not create an activity record when favoriting', async () => {
      // A dedicated user whose only action is favoriting — activity must stay empty.
      const quiet = await createTestUser('favorites-quiet')
      try {
        await api('/favorites', {
          method: 'POST',
          token: quiet.accessToken,
          body: JSON.stringify({ mediaId: bookId }),
        })

        const actRes = await api(`/users/${quiet.id}/activity`, { token: quiet.accessToken })
        expect(actRes.status).toBe(200)
        expect((await actRes.json()) as unknown[]).toEqual([])
      } finally {
        await deleteUser(quiet.id)
      }
    })
  })

  // -------------------------------------------------------------------------
  // DELETE /favorites/{mediaId}                         state after: {show, book}
  // -------------------------------------------------------------------------
  describe('DELETE /favorites/{mediaId}', () => {
    it('removes the favorite and returns 204', async () => {
      const res = await api(`/favorites/${movieId}`, {
        method: 'DELETE',
        token: user.accessToken,
      })
      expect(res.status).toBe(204)
    })

    it('404s on the single-item GET after removal', async () => {
      expect((await api(`/favorites/${movieId}`, { token: user.accessToken })).status).toBe(404)
    })

    it('is idempotent — returns 204 even when the item was not favorited', async () => {
      const res = await api(`/favorites/${movieId}`, {
        method: 'DELETE',
        token: user.accessToken,
      })
      expect(res.status).toBe(204)
    })

    it('leaves other favorites untouched', async () => {
      expect((await api(`/favorites/${showId}`, { token: user.accessToken })).status).toBe(200)
    })

    it('returns 401 without auth', async () => {
      expect((await api(`/favorites/${showId}`, { method: 'DELETE' })).status).toBe(401)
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
        body: JSON.stringify({ mediaId: movieId }),
      })
      expect(res.status).toBe(405)
    })

    it('returns 405 for PUT /favorites/{mediaId} — favorites have no status to change', async () => {
      const res = await api(`/favorites/${showId}`, {
        method: 'PUT',
        token: user.accessToken,
        body: JSON.stringify({}),
      })
      expect(res.status).toBe(405)
    })
  })

  // -------------------------------------------------------------------------
  // GET /users/{id}/favorites
  // -------------------------------------------------------------------------
  describe('GET /users/{id}/favorites', () => {
    it("returns another user's favorites without requiring a follow relationship", async () => {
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
        expect((await res.json()) as unknown[]).toEqual([])
      } finally {
        await deleteUser(loner.id)
      }
    })

    it('returns 401 without auth', async () => {
      expect((await api(`/users/${other.id}/favorites`)).status).toBe(401)
    })
  })
})
