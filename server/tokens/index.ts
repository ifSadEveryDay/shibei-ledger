/** 外部访问令牌列表与新建，仅限已登录会话管理。 */
import { desc } from 'drizzle-orm'
import { apiTokens } from '../../db/schema.ts'
import type { ApiTokenCreateResponse, ApiTokensResponse } from '../../shared/contracts.ts'
import { generateTokenSecret, hashToken, toApiTokenDto, tokenPrefixOf } from '../_lib/api-tokens.ts'
import { db } from '../_lib/db.ts'
import { ApiError, json, parseBody, route } from '../_lib/route.ts'
import { apiTokenCreateSchema } from '../_lib/validators.ts'

export default route({
  GET: async (_req, res) => {
    const rows = await db().select().from(apiTokens).orderBy(desc(apiTokens.createdAt))
    const payload: ApiTokensResponse = { tokens: rows.map(toApiTokenDto) }
    json(res, 200, payload)
  },

  POST: async (req, res) => {
    const input = parseBody(req, apiTokenCreateSchema)
    const secret = generateTokenSecret()

    const [created] = await db()
      .insert(apiTokens)
      .values({
        name: input.name,
        scope: input.scope,
        tokenHash: hashToken(secret),
        tokenPrefix: tokenPrefixOf(secret),
      })
      .returning()

    if (!created) throw new ApiError(500, '令牌创建失败', 'insert_failed')
    const payload: ApiTokenCreateResponse = { token: toApiTokenDto(created), secret }
    json(res, 201, payload)
  },
})
