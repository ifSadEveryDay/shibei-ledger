/** 推送订阅：GET 返回公钥与是否已配置，POST 保存订阅，DELETE 取消订阅。仅限已登录会话。 */
import { eq } from 'drizzle-orm'
import { pushSubscriptions } from '../../db/schema.ts'
import { db } from '../_lib/db.ts'
import { vapidConfig } from '../_lib/env.ts'
import { ApiError, json, parseBody, route } from '../_lib/route.ts'
import { pushSubscribeSchema, pushUnsubscribeSchema } from '../_lib/validators.ts'

export default route({
  GET: async (_req, res) => {
    json(res, 200, { publicKey: vapidConfig()?.publicKey ?? null })
  },

  POST: async (req, res) => {
    if (!vapidConfig()) throw new ApiError(400, '服务端尚未配置推送密钥。', 'push_not_configured')
    const input = parseBody(req, pushSubscribeSchema)
    // 同一设备重复订阅时按 endpoint 覆盖密钥。
    await db()
      .insert(pushSubscriptions)
      .values({ endpoint: input.endpoint, p256dh: input.keys.p256dh, auth: input.keys.auth })
      .onConflictDoUpdate({
        target: pushSubscriptions.endpoint,
        set: { p256dh: input.keys.p256dh, auth: input.keys.auth },
      })
    json(res, 201, { ok: true })
  },

  DELETE: async (req, res) => {
    const input = parseBody(req, pushUnsubscribeSchema)
    await db().delete(pushSubscriptions).where(eq(pushSubscriptions.endpoint, input.endpoint))
    json(res, 200, { ok: true })
  },
})
