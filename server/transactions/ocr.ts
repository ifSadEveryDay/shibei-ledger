/** iOS 快捷指令 OCR 自动记账接口：接收原始 OCR 文本，调用已启用的 AI 渠道解析并落库。 */
import { randomUUID } from 'node:crypto'
import type { OcrBatchItemDto, OcrBatchResponse, OcrTransactionResponse } from '../../shared/contracts.ts'
import type { AiChannelConfig } from '../_lib/ai.ts'
import { transactions } from '../../db/schema.ts'
import { loadActiveAiChannel, loadActiveCatalog } from '../_lib/ai-channels.ts'
import { authenticateExternal } from '../_lib/api-tokens.ts'
import { db } from '../_lib/db.ts'
import {
  buildBatchSummary,
  buildDuplicateSummary,
  buildOcrSummary,
  extractBillFromOcr,
  extractBillsFromOcr,
  type OcrExtractionContext,
} from '../_lib/ocr-bill.ts'
import { todayInAppZone } from '../_lib/period.ts'
import { findDuplicateTransaction, loadTransaction } from '../_lib/queries.ts'
import { ApiError, json, parseBody, route, type ApiRequest, type ApiResponse } from '../_lib/route.ts'
import { ocrTransactionCreateSchema } from '../_lib/validators.ts'

/** 列表截图：逐笔查重后一次写入，单笔失败不影响其余各笔。 */
async function handleBatch(
  res: ApiResponse,
  ctx: OcrExtractionContext,
  channel: AiChannelConfig,
  input: { dryRun: boolean; force: boolean },
): Promise<void> {
  const { bills, failed } = await extractBillsFromOcr(ctx, { channel })
  if (bills.length === 0) {
    throw new ApiError(422, '未在截图中识别到账单，请确认是账单列表页。', 'ocr_parse_failed')
  }

  const items: OcrBatchItemDto[] = []
  // 同一张截图里的两笔相同记录不互相判重，只与库内已有记录比较。
  for (const parsed of bills) {
    const duplicateOf = input.force
      ? null
      : await findDuplicateTransaction({
          kind: parsed.kind,
          amountCents: parsed.amountCents,
          occurredOn: parsed.occurredOn,
          note: parsed.note,
        })
    items.push({ parsed, duplicateOf, transaction: null })
  }

  const toSave = items.filter((item) => item.duplicateOf === null)
  if (!input.dryRun && toSave.length > 0) {
    // 预先生成 ID，回读时按 ID 对应，不依赖 RETURNING 的行顺序。
    const ids = toSave.map(() => randomUUID())
    await db()
      .insert(transactions)
      .values(toSave.map(({ parsed }, index) => ({
        id: ids[index],
        kind: parsed.kind,
        amountCents: parsed.amountCents,
        occurredOn: parsed.occurredOn,
        categoryId: parsed.kind === 'transfer' ? null : parsed.categoryId,
        accountId: parsed.accountId,
        toAccountId: parsed.kind === 'transfer' ? parsed.toAccountId : null,
        note: parsed.note,
      })))
    for (const [index, item] of toSave.entries()) {
      item.transaction = await loadTransaction(ids[index]!)
    }
  }

  const duplicates = items.length - toSave.length
  console.info('[transactions:ocr:batch]', { bills: bills.length, failed, duplicates, dryRun: input.dryRun })

  const payload: OcrBatchResponse = {
    saved: input.dryRun ? 0 : toSave.length,
    duplicates,
    failed,
    items,
    summary: buildBatchSummary(toSave.map((item) => item.parsed), duplicates, failed, input.dryRun),
  }
  json(res, input.dryRun || toSave.length === 0 ? 200 : 201, payload)
}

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
      const ctx = {
        ocrText: input.ocrText,
        today,
        categories: activeCategories,
        accounts: activeAccounts,
        overrideOccurredOn: input.occurredOn,
        overrideAccountId: input.accountId,
        defaultAccountId: input.defaultAccountId,
      }

      if (input.multi) {
        await handleBatch(res, ctx, activeChannel, input)
        return
      }

      const parsed = await extractBillFromOcr(ctx, { channel: activeChannel })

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
