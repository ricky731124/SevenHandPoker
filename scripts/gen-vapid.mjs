// 產生推播用的 VAPID 金鑰(FRIENDS-SPEC §4.4)。只需要跑一次;重跑會換一組 → 所有人的推播訂閱都要重開。
//   node scripts/gen-vapid.mjs
// 私鑰(JWK)寫到 worker/vapid-private.jwk.local(*.local 不進 git),再用 wrangler secret put 存進 Cloudflare。
// 公鑰印出來,放進 .env / .env.production 的 VITE_VAPID_PUBLIC_KEY 和 worker/wrangler.toml 的 VAPID_PUBLIC_KEY。
import { webcrypto as crypto } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'

const OUT = 'worker/vapid-private.jwk.local'
if (existsSync(OUT) && !process.argv.includes('--force')) {
  console.error(`${OUT} 已經存在;真的要換一組請加 --force(所有人的推播要重開)`)
  process.exit(1)
}
const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const jwk = await crypto.subtle.exportKey('jwk', kp.privateKey)
const raw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))
const pub = Buffer.from(raw).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
writeFileSync(OUT, JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d }))
console.log('VAPID public key:')
console.log(pub)
