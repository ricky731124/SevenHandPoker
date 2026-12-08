import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { createPortal } from 'react-dom'
import { portalRoot } from '../../platform/canvas'
import { useFriendStore } from '../../state/friendStore'
import { useAppStore } from '../../state/appStore'
import { useNetStore } from '../../state/netStore'
import { usePlatformStore } from '../../state/platformStore'
import { useToastStore } from '../../state/toastStore'
import { respondInvite, serverNow } from '../../net/friends'
import { fmtCountdown, inviteMsLeft, isInviteLive, INVITE_TTL_MS, type Invite } from '../../game/friendLogic'
import { avatarSrc } from './PlayerAvatar'
import { sfx } from '../../audio/sfx'
import './InviteBanner.css'

/**
 * 收到對戰邀請的橫幅(FRIENDS-SPEC §2.4)。畫面上方滑下:頭像、「小明 邀請你對戰 · 一般房 · 剩 1:45」、〔接受〕〔拒絕〕。
 * - 正在打牌 / 看教學 / 觀戰 / 回放 / 配對中 → 先不跳,回來再跳(過期就不跳)。
 * - 倒數用伺服器時間,跟發邀請的人同步;歸零自動收起。
 * - 同時多個 → 只顯示最新一個。
 */
const ROOM_LABEL: Record<string, string> = { normal: '一般房', special: '特殊房', limited: '限定房' }

export default function InviteBanner() {
  const uid = useFriendStore((s) => s.uid)
  const invites = useFriendStore((s) => s.invites)
  const screen = useAppStore((s) => s.screen)
  const matchType = useAppStore((s) => s.matchType)
  const spectateCode = useAppStore((s) => s.spectateCode)
  const replayData = useAppStore((s) => s.replayData)
  const [now, setNow] = useState(() => serverNow())
  const [busy, setBusy] = useState(false)

  const live = Object.entries(invites)
    .filter(([, inv]) => isInviteLive(inv, now))
    .sort((a, b) => (b[1].ts ?? 0) - (a[1].ts ?? 0))
  const top: [string, Invite] | undefined = live[0]
  const allowed = screen !== 'game' && screen !== 'tutorial' && !matchType && !spectateCode && !replayData

  // 有邀請時每 250ms 更新倒數(沒有就不跑)
  const hasAny = Object.keys(invites).length > 0
  useEffect(() => {
    if (!hasAny) return
    setNow(serverNow())
    const id = setInterval(() => setNow(serverNow()), 250)
    return () => clearInterval(id)
  }, [hasAny])

  const show = !!uid && !!top && allowed

  // 橫幅跳出來時響一聲(使用者指定:解成就的音效),同一筆邀請只響一次
  const showKey = show && top ? `${top[0]}:${top[1].ts}` : ''
  const rang = useRef('')
  useEffect(() => {
    if (!showKey || rang.current === showKey) return
    rang.current = showKey
    sfx.achievement()
  }, [showKey])

  const answer = async (from: string, inv: Invite, a: 'accepted' | 'declined') => {
    if (busy || !uid) return
    sfx.click()
    setBusy(true)
    try {
      const res = await respondInvite(uid, from, a)
      if (res !== 'ok') {
        useToastStore.getState().show(res === 'gone' ? '對方已取消邀請' : '邀請已過期')
        return
      }
      if (a === 'accepted') {
        // 照現有朋友房流程加入(同 ?room= 深連結)
        useFriendStore.getState().closeScreen()
        void usePlatformStore.getState().ensureAccount()
        void useNetStore.getState().join(inv.code)
        useAppStore.getState().launchGame({ mode: 'guest', roomId: inv.code })
      }
    } catch {
      useToastStore.getState().show('連線不穩,請再試一次')
    } finally {
      setBusy(false)
    }
  }

  // 掛在畫布裡(跟 Toast / Modal 同一層),手機假橫向時跟著轉、跟著縮
  return createPortal(
    <AnimatePresence>
      {show && top && (
        <motion.div
          key={`${top[0]}:${top[1].ts}`}
          className="ivb"
          initial={{ y: -90, opacity: 0, x: '-50%' }}
          animate={{ y: 0, opacity: 1, x: '-50%' }}
          exit={{ y: -90, opacity: 0, x: '-50%' }}
          transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          role="alert"
        >
          <img className="ivb__ava" src={avatarSrc(top[1].avatarId || 'cat')} alt="" />
          <div className="ivb__text">
            <div className="ivb__title"><b>{top[1].name || '好友'}</b> 邀請你對戰</div>
            <div className="ivb__sub">
              {ROOM_LABEL[top[1].roomType] ?? '一般房'} · 限時 {top[1].timeLimit ?? 50} 秒 · 剩 <span className="ivb__cd">{fmtCountdown(inviteMsLeft(top[1], now))}</span>
            </div>
          </div>
          <div className="ivb__btns">
            <button type="button" className="ivb__btn ivb__btn--ok" disabled={busy} onClick={() => void answer(top[0], top[1], 'accepted')}>接受</button>
            <button type="button" className="ivb__btn" disabled={busy} onClick={() => void answer(top[0], top[1], 'declined')}>拒絕</button>
          </div>
          {/* 底部倒數條:剩多少時間一眼看得到 */}
          <div className="ivb__bar" aria-hidden>
            <i style={{ width: `${Math.max(0, Math.min(100, (inviteMsLeft(top[1], now) / INVITE_TTL_MS) * 100))}%` }} />
          </div>
        </motion.div>
      )}
    </AnimatePresence>,
    portalRoot(),
  )
}
