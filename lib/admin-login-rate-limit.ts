import { createHmac } from 'node:crypto'
import type { NextRequest } from 'next/server'

const STATE_TTL_SECONDS = 30 * 24 * 60 * 60

const CHECK_LOCK_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then return 0 end
local ok, state = pcall(cjson.decode, raw)
if not ok or type(state) ~= 'table' then return 0 end
local blockedUntil = tonumber(state.blockedUntil or 0)
local now = tonumber(ARGV[1])
if blockedUntil > now then return blockedUntil - now end
return 0
`

const RECORD_FAILURE_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
local state = { failures = 0, stage = 0, blockedUntil = 0 }
if raw then
  local ok, saved = pcall(cjson.decode, raw)
  if ok and type(saved) == 'table' then state = saved end
end
local now = tonumber(ARGV[1])
local blockedUntil = tonumber(state.blockedUntil or 0)
if blockedUntil > now then return { 1, blockedUntil - now } end
if blockedUntil > 0 then
  state.blockedUntil = 0
  state.failures = 0
end
state.failures = tonumber(state.failures or 0) + 1
if state.failures >= 3 then
  local duration = tonumber(state.stage or 0) == 0 and 180 or 3600
  state.failures = 0
  state.stage = 1
  state.blockedUntil = now + duration
  redis.call('SET', KEYS[1], cjson.encode(state), 'EX', tonumber(ARGV[2]))
  return { 1, duration }
end
redis.call('SET', KEYS[1], cjson.encode(state), 'EX', tonumber(ARGV[2]))
return { 0, 0 }
`

function clientAddress(request: NextRequest) {
  const realIp = request.headers.get('x-real-ip')?.trim()
  if (realIp) return realIp

  const forwardedFor = request.headers.get('x-forwarded-for')
  const addresses = forwardedFor?.split(',') ?? []
  return addresses[addresses.length - 1]?.trim() || 'unknown'
}

function rateLimitKey(request: NextRequest) {
  const secret = process.env.SUPABASE_JWT_SECRET
  if (!secret) throw new Error('Admin login rate-limit key is not configured.')
  const addressHash = createHmac('sha256', secret).update(clientAddress(request)).digest('hex')
  return `blm:admin-login:${addressHash}`
}

async function redisCommand<T>(command: unknown[]): Promise<T> {
  const url = process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN
  if (!url || !token) throw new Error('Admin login rate limiting is not configured.')

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(command),
    cache: 'no-store',
  })
  const result = await response.json().catch(() => null) as { result?: T; error?: string } | null
  if (!response.ok || !result || result.error) {
    throw new Error('Admin login rate-limit storage is unavailable.')
  }
  return result.result as T
}

export async function getAdminLoginLockoutSeconds(request: NextRequest) {
  const seconds = await redisCommand<number>([
    'EVAL',
    CHECK_LOCK_SCRIPT,
    1,
    rateLimitKey(request),
    Math.floor(Date.now() / 1000),
  ])
  return Math.max(0, Number(seconds) || 0)
}

export async function recordAdminLoginFailure(request: NextRequest) {
  const result = await redisCommand<[number, number]>([
    'EVAL',
    RECORD_FAILURE_SCRIPT,
    1,
    rateLimitKey(request),
    Math.floor(Date.now() / 1000),
    STATE_TTL_SECONDS,
  ])
  return Math.max(0, Number(result?.[1]) || 0)
}

export async function clearAdminLoginFailures(request: NextRequest) {
  await redisCommand<number>(['DEL', rateLimitKey(request)])
}
