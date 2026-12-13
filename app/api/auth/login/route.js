import { NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/supabase'

const supabase = createServerSupabase()

// Rate limit de força bruta: 10 tentativas falhas por IP a cada 15 min.
// Em memória — por instância serverless, então é melhor esforço; o rate
// limit do próprio Supabase continua sendo a barreira de fundo.
const WINDOW_MS = 15 * 60 * 1000
const MAX_FAILURES = 10
const failures = new Map() // ip -> { count, resetAt }

function pruneExpired(now) {
  for (const [ip, rec] of failures) {
    if (now > rec.resetAt) failures.delete(ip)
  }
}

function isRateLimited(ip) {
  const now = Date.now()
  if (failures.size > 1000) pruneExpired(now)
  const rec = failures.get(ip)
  return rec ? now <= rec.resetAt && rec.count >= MAX_FAILURES : false
}

function registerFailure(ip) {
  const now = Date.now()
  const rec = failures.get(ip)
  if (!rec || now > rec.resetAt) {
    failures.set(ip, { count: 1, resetAt: now + WINDOW_MS })
  } else {
    rec.count++
  }
}

export async function POST(request) {
  const body = await request.json().catch(() => ({}))
  // trim: teclado/autopreenchimento do celular às vezes deixa espaço no fim do email
  const email = String(body.email ?? '').trim()
  const password = String(body.password ?? '')

  if (!email || !password) {
    return NextResponse.json({ error: 'Email e senha são obrigatórios.' }, { status: 400 })
  }

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (isRateLimited(ip)) {
    return NextResponse.json(
      { error: 'Muitas tentativas. Aguarde alguns minutos e tente de novo.' },
      { status: 429 }
    )
  }

  const { data, error } = await supabase.auth.signInWithPassword({ email, password })

  if (error) {
    console.log('Supabase auth error:', error.message, error.status)
    registerFailure(ip)
    return NextResponse.json({ error: 'Email ou senha incorretos.' }, { status: 401 })
  }

  failures.delete(ip)

  return NextResponse.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  })
}
