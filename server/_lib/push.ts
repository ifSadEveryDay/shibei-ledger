/** Web Push 发送：未配置 VAPID 时不发送；推送服务返回 404/410 时删除失效订阅。 */
import { eq } from 'drizzle-orm'
import webpush from 'web-push'
import { pushSubscriptions } from '../../db/schema.ts'
import { db } from './db.ts'
import { vapidConfig } from './env.ts'

export interface PushPayload {
  title: string
  body: string
  /** 点击通知后打开的地址 */
  url?: string
}

/** 向全部订阅发送一条通知，返回成功、失败与清理的数量。 */
export async function sendToAll(payload: PushPayload): Promise<{ sent: number; failed: number; removed: number; configured: boolean }> {
  const config = vapidConfig()
  if (!config) return { sent: 0, failed: 0, removed: 0, configured: false }
  webpush.setVapidDetails(config.subject, config.publicKey, config.privateKey)

  const rows = await db().select().from(pushSubscriptions)
  let sent = 0
  let failed = 0
  let removed = 0
  const body = JSON.stringify(payload)

  for (const row of rows) {
    try {
      await webpush.sendNotification({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } }, body, { TTL: 3600 })
      await db().update(pushSubscriptions).set({ lastSentAt: new Date() }).where(eq(pushSubscriptions.id, row.id))
      sent += 1
    } catch (err) {
      const status = (err as { statusCode?: number }).statusCode
      // 订阅已过期或被用户撤销，保留只会让每次发送都失败。
      if (status === 404 || status === 410) {
        await db().delete(pushSubscriptions).where(eq(pushSubscriptions.id, row.id))
        removed += 1
      } else {
        failed += 1
      }
    }
  }
  return { sent, failed, removed, configured: true }
}
