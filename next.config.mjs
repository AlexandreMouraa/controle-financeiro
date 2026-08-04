/** @type {import('next').NextConfig} */

// CSP: 'unsafe-inline' em style/script é necessário porque o app usa estilos
// inline (style={{…}}) e um script inline de tema no layout. As diretivas que
// mais protegem aqui são frame-ancestors (anti-clickjacking), connect-src
// (trava pra onde os dados podem sair) e object-src 'none'.
// 'unsafe-eval' só em dev (React Refresh usa eval); produção fica sem.
// Google Fonts (layout.jsx) precisa de fonts.googleapis.com (CSS) e
// fonts.gstatic.com (arquivos de fonte) — sem isso a CSP bloqueia e o site
// cai na fonte de fallback.
const isDev = process.env.NODE_ENV === 'development'

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "img-src 'self' data: blob:",
  "font-src 'self' data: https://fonts.gstatic.com",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join('; ')

const securityHeaders = [
  { key: 'Content-Security-Policy', value: csp },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
  { key: 'X-DNS-Prefetch-Control', value: 'on' },
]

const nextConfig = {
  async headers() {
    return [{ source: '/:path*', headers: securityHeaders }]
  },
}

export default nextConfig
