/** 外部访问令牌：明文只在创建时返回一次，数据库只保存摘要；每个令牌只有一种权限。 */
import { createHash, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { apiTokens, type ApiToken } from '../../db/schema.ts'
import type { ApiTokenDto } from '../../shared/contracts.ts'
import type { ApiTokenScope } from '../../shared/domain.ts'
import { readSession, verifyAccessKey } from './auth.ts'
import { db } from './db.ts'
import { ApiError, type ApiRequest, type ApiResponse } from './http.ts'
import { assertLoginAllowed, recordLoginFailure, recordLoginSuccess } from './rate-limit.ts'

/** 令牌前缀，用于区分令牌与旧的访问密钥。 */
export const TOKEN_PREFIX = 'sbk_'

/** 列表里展示的明文长度（含前缀）。 */
const VISIBLE_LENGTH = TOKEN_PREFIX.length + 4

export function hashToken(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex')
}

export function generateTokenSecret(): string {
  return `${TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`
}

export function isTokenSecret(value: string): boolean {
  return value.startsWith(TOKEN_PREFIX)
}

export function tokenPrefixOf(secret: string): string {
  return secret.slice(0, VISIBLE_LENGTH)
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null
  return value instanceof Date ? value.toISOString() : String(value)
}

export function toApiTokenDto(row: ApiToken): ApiTokenDto {
  return {
    id: row.id,
    name: row.name,
    scope: row.scope,
    tokenPrefix: row.tokenPrefix,
    lastUsedAt: iso(row.lastUsedAt),
    createdAt: iso(row.createdAt) ?? '',
  }
}

/** 从 Authorization: Bearer 或 X-Api-Key 读取凭据。 */
export function extractHeaderCredential(req: ApiRequest): string | null {
  const authorization = req.headers.authorization
  if (typeof authorization === 'string') {
    const match = authorization.match(/^Bearer\s+(.+)$/i)
    if (match?.[1]?.trim()) return match[1].trim()
  }

  const headerKey = req.headers['x-api-key']
  const single = Array.isArray(headerKey) ? headerKey[0] : headerKey
  if (typeof single === 'string' && single.trim()) return single.trim()

  return null
}

/** 按摘要查找令牌，权限不符视为无效，不提示令牌存在。 */
async function findToken(secret: string, scope: ApiTokenScope): Promise<ApiToken | null> {
  const [row] = await db()
    .select()
    .from(apiTokens)
    .where(eq(apiTokens.tokenHash, hashToken(secret)))
    .limit(1)
  if (!row || row.scope !== scope) return null
  return row
}

export interface ExternalAuthOptions {
  scope: ApiTokenScope
  /** 兼容旧快捷指令：允许直接使用访问密钥。 */
  allowAccessKey?: boolean
  /** 允许已登录的浏览器会话。 */
  allowSession?: boolean
}

export type ExternalAuthResult = 'token' | 'access_key' | 'session'

/** 外部接口鉴权：令牌、访问密钥与会话按配置依次尝试，凭据错误计入登录限流。 */
export async function authenticateExternal(
  req: ApiRequest,
  res: ApiResponse,
  options: ExternalAuthOptions,
): Promise<ExternalAuthResult> {
  const credential = extractHeaderCredential(req)

  if (credential !== null) {
    assertLoginAllowed(req)

    if (isTokenSecret(credential)) {
      const token = await findToken(credential, options.scope)
      if (!token) {
        recordLoginFailure(req)
        throw new ApiError(401, '令牌无效或权限不符', 'unauthorized')
      }
      recordLoginSuccess(req)
      await db()
        .update(apiTokens)
        .set({ lastUsedAt: new Date() })
        .where(eq(apiTokens.id, token.id))
      return 'token'
    }

    if (options.allowAccessKey && (await verifyAccessKey(credential))) {
      recordLoginSuccess(req)
      return 'access_key'
    }

    recordLoginFailure(req)
    throw new ApiError(401, '访问密钥无效', 'unauthorized')
  }

  if (options.allowSession) {
    const session = await readSession(req, res)
    if (session) return 'session'
  }

  throw new ApiError(401, '需要先登录或携带有效的令牌', 'unauthorized')
}
