/** iOS 快捷指令 OCR 自动记账接口：接收原始 OCR 文本，调用已启用的 AI 渠道解析并落库。 */
import type { OcrTransactionResponse } from '../../shared/contracts.ts'
import { transactions } from '../../db/schema.ts'
import { loadActiveAiChannel, loadActiveCatalog } from '../_lib/ai-channels.ts'
import { authenticateExternal } from '../_lib/api-tokens.ts'
import { db } from '../_lib/db.ts'
import {
  buildDuplicateSummary,
  buildOcrSummary,
  extractBillFromOcr,
} from '../_lib/ocr-bill.ts'
import { todayInAppZone } from '../_lib/period.ts'
import { findDuplicateTransaction, loadTransaction } from '../_lib/queries.ts'
import { ApiError, json, parseBody, route, type ApiRequest, type ApiResponse } from '../_lib/route.ts'
import { ocrTransactionCreateSchema } from '../_lib/validators.ts'

/** 支持自动记账令牌、旧的访问密钥（Bearer / X-Api-Key）或已登录会话 Cookie。 */
async function authenticateOcrRequest(req: ApiRequest, res: ApiResponse): Promise<void> {
  await authenticateExternal(req, res, { scope: 'ocr', allowAccessKey: true, allowSession: true })
}

export default route(
  {
    POST: async (req, res) => {
      await authenticateOcrRequest(req, res)

      // 兼容 iOS 快捷指令直接发送 text/plain 纯文本或标准 JSON 对象。
      if (typeof req.body === 'string') {
        req.body = { ocrText: req.body }
      }
      const input = parseBody(req, ocrTransactionCreateSchema)

      const activeChannel = await loadActiveAiChannel()
      if (!activeChannel) {
        throw new ApiError(400, '尚未在设置中配置并启用 AI 渠道。', 'ai_not_configured')
      }

      const { categories: activeCategories, accounts: activeAccounts } = await loadActiveCatalog()
      const today = todayInAppZone()

      const parsed = await extractBillFromOcr(
        {
          ocrText: input.ocrText,
          today,
          categories: activeCategories,
          accounts: activeAccounts,
          overrideOccurredOn: input.occurredOn,
          overrideAccountId: input.accountId,
          defaultAccountId: input.defaultAccountId,
        },
        { channel: activeChannel },
      )

      // 同一截图重复提交或已手动记过时先拦下，force 可跳过检查。
      const duplicateOf = input.force
        ? null
        : await findDuplicateTransaction({
            kind: parsed.kind,
            amountCents: parsed.amountCents,
            occurredOn: parsed.occurredOn,
            note: parsed.note,
            excludeId: input.id,
          })

      if (input.dryRun || duplicateOf) {
        const payload: OcrTransactionResponse = {
          saved: false,
          transaction: null,
          parsed,
          duplicateOf,
          summary: duplicateOf
            ? buildDuplicateSummary(parsed, duplicateOf)
            : buildOcrSummary(parsed, false),
        }
        json(res, 200, payload)
        return
      }

      const [created] = await db()
        .insert(transactions)
        .values({
          id: input.id,
          kind: parsed.kind,
          amountCents: parsed.amountCents,
          occurredOn: parsed.occurredOn,
          categoryId: parsed.kind === 'transfer' ? null : parsed.categoryId,
          accountId: parsed.accountId,
          toAccountId: parsed.kind === 'transfer' ? parsed.toAccountId : null,
          note: parsed.note,
        })
        .onConflictDoNothing({ target: transactions.id })
        .returning({ id: transactions.id })

      if (!created && !input.id) {
        throw new ApiError(500, '账目写入失败', 'insert_failed')
      }

      const dto = await loadTransaction(created?.id ?? input.id!)
      if (!dto) {
        throw new ApiError(500, '账目写入失败', 'insert_failed')
      }

      console.info('[transactions:ocr]', {
        kind: parsed.kind,
        amountCents: parsed.amountCents,
        occurredOn: parsed.occurredOn,
        dateFallback: parsed.dateFallback,
        confidence: parsed.confidence,
        created: Boolean(created),
      })

      const payload: OcrTransactionResponse = {
        saved: true,
        transaction: dto,
        parsed,
        duplicateOf: null,
        summary: buildOcrSummary(parsed, true),
      }
      json(res, created ? 201 : 200, payload)
    },
  },
  { auth: false, errorSummary: (message) => `记账失败：${message}` },
)
