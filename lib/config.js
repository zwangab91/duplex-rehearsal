export const plan = Object.freeze({
  cents: 14900, credits: 60, seconds: 120, providerSeconds: 150,
  // 150 s x ($0.16 Anam + $0.07 GPT) / 60 = $0.575. Round UP.
  reserve: 60, parallel: 2
})
export class Gate extends Error {
  constructor(status, message){super(message);this.status=status}
}
export function requireAccess(condition, status, message){
  if(!condition) throw new Gate(status,message)
}
export function settings(e=process.env){
  const production=!e.VERCEL || e.VERCEL_ENV==='production'
  const origin=e.APP_ORIGIN || (e.VERCEL_PROJECT_PRODUCTION_URL?'https://'+e.VERCEL_PROJECT_PRODUCTION_URL:'')
  const test=e.STRIPE_SECRET_KEY?.startsWith('sk_test_')
  const live=e.STRIPE_SECRET_KEY?.startsWith('sk_live_')&&e.PAYMENTS_ENABLED==='true'
  const ceiling=Number(e.MAX_MONTH_CENTS)
  const cap=Number.isSafeInteger(ceiling)&&ceiling>0?ceiling:0
  const ready=!!(production&&origin&&e.DATABASE_URL)
  return {
    origin, ready, cap, paidMember:e.PAID_MEMBER_ID, test:!!test, price:e.STRIPE_PRICE_ID,
    billing:!!(ready && (live||test) && e.STRIPE_WEBHOOK_SECRET && e.STRIPE_PRICE_ID),
    calls:!!(ready && cap && e.LIVE_CALLS_ENABLED==='true' && e.PROVIDER_LIMITS_VERIFIED==='true' && e.OPENAI_API_KEY && e.ANAM_API_KEY)
  }
}
