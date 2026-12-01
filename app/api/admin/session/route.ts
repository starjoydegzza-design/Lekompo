import { NextRequest, NextResponse } from 'next/server'
import {
  clearAdminSession,
  createAdminSession,
  isAdminPasswordValid,
  isAdminRequest,
} from '../../../../lib/admin-session'
import {
  clearAdminLoginFailures,
  getAdminLoginLockoutSeconds,
  recordAdminLoginFailure,
} from '../../../../lib/admin-login-rate-limit'

export const runtime = 'nodejs'

export async function GET(request: NextRequest) {
  const authenticated = isAdminRequest(request)
  let retryAfterSeconds = 0
  if (!authenticated) {
    try {
      retryAfterSeconds = await getAdminLoginLockoutSeconds(request)
    } catch {
      retryAfterSeconds = 0
    }
  }

  return NextResponse.json(
    { authenticated, retryAfterSeconds },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null)
  let lockoutSeconds = 0
  try {
    lockoutSeconds = await getAdminLoginLockoutSeconds(request)
  } catch {
    return NextResponse.json(
      { error: 'login_temporarily_unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  if (lockoutSeconds > 0) {
    return NextResponse.json(
      { error: 'login_temporarily_blocked', retryAfterSeconds: lockoutSeconds },
      { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(lockoutSeconds) } },
    )
  }

  if (!isAdminPasswordValid(body?.password)) {
    try {
      lockoutSeconds = await recordAdminLoginFailure(request)
    } catch {
      return NextResponse.json(
        { error: 'login_temporarily_unavailable' },
        { status: 503, headers: { 'Cache-Control': 'no-store' } },
      )
    }

    if (lockoutSeconds > 0) {
      return NextResponse.json(
        { error: 'login_temporarily_blocked', retryAfterSeconds: lockoutSeconds },
        { status: 429, headers: { 'Cache-Control': 'no-store', 'Retry-After': String(lockoutSeconds) } },
      )
    }
    return NextResponse.json({ error: 'Invalid password.' }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }

  try {
    await clearAdminLoginFailures(request)
  } catch {
    return NextResponse.json(
      { error: 'login_temporarily_unavailable' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    )
  }

  const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
  createAdminSession(response)
  return response
}

export async function DELETE() {
  const response = NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } })
  clearAdminSession(response)
  return response
}
