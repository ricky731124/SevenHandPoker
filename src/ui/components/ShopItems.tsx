import { useState } from 'react'
import Modal from './Modal'
import Button from './Button'
import Diamond from './game/Diamond'
import { usePlatformStore } from '../../state/platformStore'
import { useFriendStore } from '../../state/friendStore'
import { buyFriendSlot } from '../../net/friends'
import { capOf, FRIEND_CAP_MAX, FRIEND_SLOT_PRICE } from '../../game/friendLogic'
import { sfx } from '../../audio/sfx'

/**
 * 商城「道具」頁(FRIENDS-SPEC §8.1)。目前只有「好友名額 +1」:50 鑽一個,最多買到 20 人。
 * 樣式跟貼圖格子同一套(奶油底 + 木框)。
 */
export default function ShopItems() {
  const uid = useFriendStore((s) => s.uid)
  const meta = useFriendStore((s) => s.meta)
  const diamonds = usePlatformStore((s) => s.profile?.diamonds) ?? 0
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null)

  const cap = capOf(meta)
  const atMax = cap >= FRIEND_CAP_MAX
  const guest = !uid

  const buy = async () => {
    if (!uid || busy) return
    setBusy(true)
    let res: 'ok' | 'max' | 'poor' | 'error'
    try {
      res = await buyFriendSlot(uid)
    } catch {
      res = 'error'
    }
    setBusy(false)
    setConfirm(false)
    if (res === 'ok') sfx.success()
    else sfx.error()
    setResult(
      res === 'ok' ? { ok: true, msg: `好友上限變成 ${cap + 1} 人` }
        : res === 'max' ? { ok: false, msg: `已經是上限 ${FRIEND_CAP_MAX} 人` }
          : res === 'poor' ? { ok: false, msg: '鑽石不足' }
            : { ok: false, msg: '連線不穩,請再試一次' },
    )
  }

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: 12 }}>
        <button
          type="button"
          disabled={guest || atMax}
          onClick={() => { sfx.click(); setConfirm(true) }}
          style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8, padding: 14, borderRadius: 14, border: '2px solid var(--wood-600,#8a6a3e)', background: 'var(--parch-100,#fbf1d9)', cursor: guest || atMax ? 'default' : 'pointer', opacity: guest || atMax ? 0.7 : 1 }}
        >
          <FriendSlotIcon />
          <span style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 16, color: 'var(--wood-800,#4a3418)' }}>好友名額 +1</span>
          <span style={{ fontSize: 13, color: 'var(--wood-600,#8a6a3e)' }}>
            {guest ? '註冊後才能加好友' : `目前上限 ${cap} 人`}
          </span>
          {guest ? null : atMax ? (
            <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--wood-600,#8a6a3e)' }}>已達上限 {FRIEND_CAP_MAX} 人</span>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 15, fontWeight: 800, color: 'var(--wood-800,#4a3418)' }}>
              <Diamond size={16} /> {FRIEND_SLOT_PRICE}
            </span>
          )}
        </button>
      </div>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="好友名額 +1" width={340}>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
          <FriendSlotIcon big />
          <div style={{ fontSize: 15, color: 'var(--parch-text)', textAlign: 'center', lineHeight: 1.7 }}>
            好友上限 {cap} 人 → <b>{cap + 1} 人</b>
            <br />
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
              付 <Diamond size={16} /> {FRIEND_SLOT_PRICE} 購買?
            </span>
            {diamonds < FRIEND_SLOT_PRICE && (
              <>
                <br />
                <span style={{ color: '#c0392b', fontSize: 13 }}>鑽石不足(你有 {diamonds})</span>
              </>
            )}
          </div>
          <div style={{ display: 'flex', gap: 12 }}>
            <Button variant="secondary" onClick={() => setConfirm(false)}>取消</Button>
            <Button disabled={busy} onClick={() => void buy()}>{busy ? '請稍候…' : '確定'}</Button>
          </div>
        </div>
      </Modal>

      <Modal open={!!result} onClose={() => setResult(null)} title={result?.ok ? '購買成功' : '無法購買'} width={340}>
        {result && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, padding: '4px 0 6px' }}>
            {result.ok && <FriendSlotIcon big />}
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 900, fontSize: result.ok ? 20 : 26, color: result.ok ? 'var(--parch-text)' : '#c0392b', textAlign: 'center' }}>
              {result.msg}
            </div>
            <Button onClick={() => setResult(null)}>{result.ok ? '太好了' : '知道了'}</Button>
          </div>
        )}
      </Modal>
    </>
  )
}

/** 兩個人頭 + 綠色加號(向量,不用另外做圖) */
function FriendSlotIcon({ big = false }: { big?: boolean }) {
  const s = big ? 110 : 86
  return (
    <svg viewBox="0 0 64 64" width={s} height={s} aria-hidden>
      <circle cx="24" cy="22" r="10" fill="#e9b97a" stroke="#6d3f1c" strokeWidth="2.5" />
      <path d="M7 52c0-10 8-17 17-17s17 7 17 17z" fill="#e9b97a" stroke="#6d3f1c" strokeWidth="2.5" strokeLinejoin="round" />
      <circle cx="41" cy="25" r="8" fill="#f3d29f" stroke="#6d3f1c" strokeWidth="2.5" />
      <path d="M29 52c1-8 6-13 12-13s12 5 12 13z" fill="#f3d29f" stroke="#6d3f1c" strokeWidth="2.5" strokeLinejoin="round" />
      <circle cx="51" cy="45" r="10" fill="#3fbf55" stroke="#fff" strokeWidth="2.5" />
      <path d="M51 40v10M46 45h10" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
    </svg>
  )
}
