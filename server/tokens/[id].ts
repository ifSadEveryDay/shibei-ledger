/** 吊销外部访问令牌：直接删除，之后使用该令牌的请求一律 401。 */
import { eq } from 'drizzle-orm'
import { apiTokens } from '../../db/schema.ts'
import { db } from '../_lib/db.ts'
import { ApiError, json, route } from '../_lib/route.ts'
import { pathId } from '../_lib/validators.ts'

export default route({
  DELETE: async (req, res) => {
    const id = pathId(req)
    const deleted = await db()
      .delete(apiTokens)
      .where(eq(apiTokens.id, id))
      .returning({ id: apiTokens.id })

    if (deleted.length === 0) throw new ApiError(404, '令牌不存在或已吊销', 'api_token_not_found')
    json(res, 200, { ok: true })
  },
})
