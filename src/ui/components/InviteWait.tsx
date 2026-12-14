import { useEffect, useRef, useState } from 'react'
import { useFriendStore, currentMe } from '../../state/friendStore'
import { useNetStore } from '../../state/netStore'
import { useToastStore } from '../../state/toastStore'
import { sendInvite, subscribeSentInvite, expireInvite, serverNow } from '../../net/friends'
import { fmtCountdown, inviteMsLeft, INVITE_TTL_MS, type Invite } from '../../game/friendLogic'
import { callPush } from '../../platform/push'

/**
 * 等房畫面的邀請狀態(FRIENDS-SPEC §2.4 發邀請的人)。房號一出來就送邀請,接著盯著那筆邀請。
 * 只有文字,沒有自己的按鈕(12-08 使用者定案):要取消 / 離開一律用等房畫面原本的〔取消〕,
 * 按了會一起收掉邀請(Lobby.back)。房號和邀請連結一直留著。
 * - 等待中:「已邀請 小明,等待回應 1:52」
 * - 對方拒絕:「小明 婉拒了對戰」
 * - 倒數到 0:「小明 沒有回應」
 * - 對方接受 → 照朋友房流程開打(等房畫面自己會換成牌桌)
 * 底下一行小字是手機通知的結果(已通知他的手機 / 他正在看遊戲 / 他沒開通知)。
 */

/** 推播伺服器的回應 → 給發邀請的人看的一行小字 */
function pushNoteText(r: Record<string, unknown> | null): string | null {
  if (!r) return '手機通知送不出去'
  if (r.skipped === 'watching') return '他正在看遊戲,會直接看到邀請'
  if (r.skipped === 'kind-off') return '他關了邀戰通知,要等他打開遊戲'
  if (r.skipped === 'dnd') return '他在勿擾時段,要等他打開遊戲'
  if (r.skipped === 'dup' || r.skipped === 'no-fresh-invite') return null
  const sent = typeof r.sent === 'number' ? r.sent : 0
  const devices = typeof r.devices === 'number' ? r.devices : 0
  if (sent > 0) return '已通知他的手機'
  if (devices === 0) return '他沒開通知,要等他打開遊戲'
  const codes = Array.isArray(r.statuses) ? ` (${(r.statuses as number[]).join('/')})` : ''
  return `手機通知送不出去${codes}`
}

export default function InviteWait() {
  const out = useFriendStore((s) => s.outInvite)
  const code = useNetStore((s) => s.code)
  const room = useNetStore((s) => s.room)
  const [inv, setInv] = useState<Invite | null>(null)
  const [sent, setSent] = useState(false)
  const [pushNote, setPushNote] = useState<string | null>(null)
  const [now, setNow] = useState(() => serverNow())
  const expiring = useRef(false)

  // 房號出來 → 送邀請(一次;ref 防開發模式重跑送兩次)
  const sending = useRef(false)
  const send = async () => {
    const me = currentMe()
    if (!me || !out || !code || sending.current) return
    sending.current = true
    setTimeout(() => { sending.current = false }, 1000)
    setSent(true)
    try {
      const res = await sendInvite(me, out.uid, { code, roomType: room?.roomType ?? 'normal', timeLimit: room?.timeLimit ?? 50 })
      if (res === 'not-friend') {
        useToastStore.getState().show(`${out.name} 已經不是你的好友`)
        useFriendStore.setState({ outInvite: null })
      } else {
        // 對方不在看遊戲畫面 → 伺服器幫忙彈手機通知(在看的話伺服器自己會跳過);結果顯示一行小字(除錯也靠它)
        setPushNote(null)
        void callPush('/invite', { to: out.uid }).then((r) => setPushNote(pushNoteText(r)))
      }
    } catch {
      useToastStore.getState().show('邀請送不出去,請按取消再試一次')
      setSent(false)
    }
  }
  useEffect(() => {
    if (out && code && room && !sent) void send()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [out, code, room, sent])

  // 盯著那筆邀請
  useEffect(() => {
    const me = currentMe()
    if (!me || !out || !sent) return
    return subscribeSentInvite(me.uid, out.uid, setInv)
  }, [out, sent])

  // 倒數(伺服器時間,跟對方同步)
  const pending = inv?.status === 'pending'
  useEffect(() => {
    if (!pending) return
    const id = setInterval(() => setNow(serverNow()), 250)
    return () => clearInterval(id)
  }, [pending])
  useEffect(() => {
    const me = currentMe()
    if (!me || !out || !inv || inv.status !== 'pending' || expiring.current) return
    if (inviteMsLeft(inv, now) > 0) return
    expiring.current = true
    void expireInvite(me.uid, out.uid).finally(() => { expiring.current = false })
  }, [now, inv, out])

  // 開打後收掉「要盯的邀請」由 FriendsLayer 做(這裡卸下時清會被開發模式的重掛誤觸)

  if (!out) return null
  const name = out.name

  let line: React.ReactNode
  if (inv?.status === 'declined') line = `${name} 婉拒了對戰`
  else if (inv?.status === 'expired') line = `${name} 沒有回應`
  else if (inv?.status === 'accepted') line = `${name} 接受了,連線中…`
  else
    line = (
      <>
        已邀請 {name},等待回應{' '}
        <b className="lobby__invite-cd">{inv && pending ? fmtCountdown(inviteMsLeft(inv, now)) : '…'}</b>
      </>
    )
  const ended = inv?.status === 'declined' || inv?.status === 'expired'

  return (
    <div className="lobby__invite">
      <p className={`lobby__msg${inv?.status === 'accepted' ? ' lobby__msg--ok' : ''}${ended ? ' lobby__msg--end' : ''}`}>{line}</p>
      {inv && pending && (
        // 手機通知結果放在倒數條左邊、同一行(12-08 使用者:疊兩行會把〔取消〕擠出螢幕)
        <div className="lobby__invite-row">
          {pushNote && <span className="lobby__invite-note">{pushNote}</span>}
          <div className="lobby__invite-bar" aria-hidden>
            <i style={{ width: `${Math.max(0, Math.min(100, (inviteMsLeft(inv, now) / INVITE_TTL_MS) * 100))}%` }} />
          </div>
        </div>
      )}
    </div>
  )
}
