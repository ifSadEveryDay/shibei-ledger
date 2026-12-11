/** 发送一条测试通知，用于确认订阅可用。仅限已登录会话。 */
import { sendToAll } from '../_lib/push.ts'
import { ApiError, json, route } from '../_lib/route.ts'

export default route({
  POST: async (_req, res) => {
    const result = await sendToAll({ title: '拾贝记账', body: '推送已开启，每晚 9 点未记账时会提醒你。', url: '/' })
    if (!result.configured) throw new ApiError(400, '服务端尚未配置推送密钥。', 'push_not_configured')
    json(res, 200, result)
  },
})
