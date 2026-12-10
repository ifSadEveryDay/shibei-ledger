/** POST /api/ai/review：基于月度汇总生成 AI 点评。 */
import { loadActiveAiChannel } from '../_lib/ai-channels.ts'
import { assertReviewAllowed, generateReview } from '../_lib/ai-review.ts'
import { addMonths, monthRange, todayInAppZone } from '../_lib/period.ts'
import { ApiError, json, parseBody, route } from '../_lib/route.ts'
import { buildStats } from '../_lib/stats.ts'
import { aiReviewSchema } from '../_lib/validators.ts'
import { loadGroups } from '../stats.ts'

const TREND_MONTHS = 3

export default route(
  {
    POST: async (req, res) => {
      const input = parseBody(req, aiReviewSchema)
      const today = todayInAppZone()
      const month = input.month ?? today.slice(0, 7)

      const channel = await loadActiveAiChannel()
      if (!channel) {
        throw new ApiError(400, '尚未在设置中配置并启用 AI 渠道。', 'ai_not_configured')
      }
      assertReviewAllowed(req)

      const trendStart = addMonths(month, -(TREND_MONTHS - 1))
      const groups = await loadGroups(monthRange(trendStart).from, monthRange(month).to)
      const stats = buildStats(groups, month, TREND_MONTHS, today)

      json(res, 200, await generateReview(stats, channel))
    },
  },
  { errorSummary: (message) => `点评生成失败：${message}` },
)
