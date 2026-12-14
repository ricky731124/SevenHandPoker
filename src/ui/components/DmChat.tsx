import { useEffect, useMemo, useRef, useState } from 'react'
import { avatarSrc } from './PlayerAvatar'
import { StickerArt } from './StickerArt'
import { useFriendStore, useFriendRows, useDmUnreadMap } from '../../state/friendStore'
import { useChatStore } from '../../state/chatStore'
import { usePlatformStore } from '../../state/platformStore'
import { useToastStore } from '../../state/toastStore'
import { sendDm, markDmRead } from '../../net/dms'
import { DM_TEXT_MAX, dmPreview, lastDmTs, visibleDms, type DmMsg } from '../../game/dmLogic'
import { getSticker, ownedStickers } from '../../game/stickers'
import { useChatKbFit } from '../hooks/useChatKbFit'
import { sfx } from '../../audio/sfx'
import PlayerInfoCard from './PlayerInfoCard'
import './LobbyChat.css'
import './DmChat.css'

/**
 * 好友私訊(FRIENDS-SPEC §8.4 / §8.6)。聊天室「私訊」頁籤 = 左右雙欄(DmPane):
 * - 左:聊過的人(最近的排上面、最後一句預覽、未讀數字)+ 這次從好友列〔私訊〕開過的人。
 * - 右:一對一對話(DmThread:文字 ≤ 60 字 + 自己擁有的貼圖)。開著的時候對方的新訊息直接算已讀。
 * 泡泡 / 輸入列沿用大廳聊天室的樣式(LobbyChat.css)。
 */

const STATUS_TEXT = { online: '在線', playing: '對戰中', away: '暫離' } as const

/** 舊名字留著(其他地方還在用) */
export const DmSticker = StickerArt

function timeText(ts: number, now: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  const hm = `${p(d.getHours())}:${p(d.getMinutes())}`
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return hm
  return `${d.getMonth() + 1}/${d.getDate()} ${hm}`
}

// ---- 私訊頁籤:左清單 + 右對話 ----------------------------------------------------------------
export function DmPane({ onKb }: { onKb?: (kb: boolean) => void }) {
  const rows = useFriendRows()
  const dms = useFriendStore((s) => s.dms)
  const unread = useDmUnreadMap()
  const peer = useChatStore((s) => s.peer)
  const pinned = useChatStore((s) => s.pinned)
  const now = Date.now()
  // 左邊放:有聊過的 + 這次開過的 + 正在看的;最近聊的排上面,剛開、還沒聊的放最上面(才看得到)
  const list = useMemo(() => {
    const keyOf = (uid: string) => {
      const ts = lastDmTs(visibleDms(dms[uid] ?? []))
      if (ts) return ts
      const i = pinned.indexOf(uid)
      return Number.MAX_SAFE_INTEGER - (i < 0 ? pinned.length : pinned.length - i)
    }
    return rows
      .filter((r) => (dms[r.uid]?.length ?? 0) > 0 || pinned.includes(r.uid) || r.uid === peer)
      .sort((a, b) => keyOf(b.uid) - keyOf(a.uid))
  }, [rows, dms, pinned, peer])

  // 一進來沒選人 → 自動選最上面那位
  const first = list[0]?.uid ?? null
  useEffect(() => {
    if (!peer && first) useChatStore.getState().pick(first)
  }, [peer, first])

  if (!peer && list.length === 0) {
    return <p className="lchat-empty dm-empty">還沒有私訊。<br />到好友頁,在好友那一列點〔私訊〕就能開始聊。</p>
  }

  return (
    <div className="dm-pane">
      <div className="dm-side">
        <div className="dm-side__scroll">
          {list.map((r) => {
            const msgs = visibleDms(dms[r.uid] ?? [])
            const last: DmMsg | undefined = msgs[msgs.length - 1]
            const n = r.uid === peer ? 0 : (unread[r.uid] ?? 0)
            return (
              <button
                key={r.uid}
                type="button"
                className={`dm-row${r.uid === peer ? ' dm-row--on' : ''}`}
                onClick={() => { if (r.uid !== peer) { sfx.click(); useChatStore.getState().pick(r.uid) } }}
              >
                <span className="dm-row__av">
                  <img src={avatarSrc(r.avatarId)} alt="" decoding="async" />
                  {r.status !== 'offline' && <i className={`dm-row__st dm-row__st--${r.status}`} />}
                </span>
                <span className="dm-row__mid">
                  <span className="dm-row__top">
                    <span className="dm-row__name">{r.name}</span>
                    {last && <span className="dm-row__time">{timeText(last.ts, now)}</span>}
                  </span>
                  <span className="dm-row__bot">
                    <span className="dm-row__prev">
                      {last ? `${last.f === r.uid ? '' : '我:'}${dmPreview(last, last.s ? getSticker(last.s)?.name : undefined)}` : '還沒有訊息'}
                    </span>
                    {n > 0 && <span className="dm-badge">{n > 99 ? '99+' : n}</span>}
                  </span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="dm-main">
        {peer ? <DmThread key={peer} peer={peer} onKb={onKb} /> : null}
      </div>
    </div>
  )
}
// ---- 一對一對話 -----------------------------------------------------------------------------
export function DmThread({ peer, onKb }: { peer: string; onKb?: (kb: boolean) => void }) {
  const myUid = usePlatformStore((s) => s.uid)
  const myAvatar = usePlatformStore((s) => s.profile?.equipped.avatar ?? 'cat')
  const emojis = usePlatformStore((s) => s.profile?.unlocked.emojis) ?? {}
  const raw = useFriendStore((s) => s.dms[peer])
  const msgs = useMemo(() => visibleDms(raw ?? []), [raw])
  const card = useFriendStore((s) => s.cards[peer])
  const isFriend = useFriendStore((s) => !!s.friends[peer])
  const readTs = useFriendStore((s) => s.dmRead[peer] ?? 0)
  const peerRow = useFriendRows().find((r) => r.uid === peer)

  const [text, setText] = useState('')
  const [tray, setTray] = useState(false)
  const [hasNew, setHasNew] = useState(false)
  const [sending, setSending] = useState(false)
  const [cardOpen, setCardOpen] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const atBottomRef = useRef(true)
  const [typing, setTyping] = useState(false)
  const blurTimer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(blurTimer.current), [])
  const coarse = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches
  const kb = typing && coarse
  useEffect(() => { onKb?.(kb) }, [kb, onKb])
  useEffect(() => () => onKb?.(false), [onKb])
  useChatKbFit(listRef, kb, atBottomRef)

  // 正開著這段:新訊息不跳小條、直接算已讀
  useEffect(() => {
    useFriendStore.setState({ dmViewing: peer })
    return () => {
      if (useFriendStore.getState().dmViewing === peer) useFriendStore.setState({ dmViewing: null })
    }
  }, [peer])
  const lastTs = lastDmTs(msgs)
  const lastFromPeer = msgs.length > 0 && msgs[msgs.length - 1].f === peer
  useEffect(() => {
    if (!myUid) return
    const mark = () => {
      if (document.visibilityState !== 'visible') return
      const st = useFriendStore.getState()
      const cur = visibleDms(st.dms[peer] ?? [])
      const ts = lastDmTs(cur)
      if (ts > (st.dmRead[peer] ?? 0)) void markDmRead(myUid, peer, ts).catch(() => {})
    }
    mark()
    document.addEventListener('visibilitychange', mark)
    return () => document.removeEventListener('visibilitychange', mark)
  }, [myUid, peer, lastTs, readTs])

  const scrollToBottom = () => {
    const el = listRef.current
    if (el) el.scrollTop = el.scrollHeight
    atBottomRef.current = true
    setHasNew(false)
  }
  const onScroll = () => {
    const el = listRef.current
    if (!el) return
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    atBottomRef.current = near
    if (near) setHasNew(false)
  }
  useEffect(() => { requestAnimationFrame(scrollToBottom) }, [peer])
  const lastId = msgs.length ? msgs[msgs.length - 1].id : null
  const seenLast = useRef<string | null>(null)
  useEffect(() => {
    const first = seenLast.current === null
    seenLast.current = lastId
    if (first || !lastId) return
    if (!lastFromPeer || atBottomRef.current) requestAnimationFrame(scrollToBottom)
    else setHasNew(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastId])
  useEffect(() => {
    const el = listRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => { if (atBottomRef.current) el.scrollTop = el.scrollHeight })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const send = async (body: { t?: string; s?: string }) => {
    if (!myUid || !isFriend || sending) return
    setSending(true)
    try {
      await sendDm(myUid, peer, body, raw ?? [])
    } catch {
      useToastStore.getState().show('沒送出去,請再試一次')
    } finally {
      setSending(false)
    }
  }
  const submitText = () => {
    const t = text.trim().slice(0, DM_TEXT_MAX)
    if (!t) return
    setText('')
    scrollToBottom()
    void send({ t })
  }
  const sendSticker = (id: string) => {
    sfx.click()
    setTray(false)
    scrollToBottom()
    void send({ s: id })
  }

  const now = Date.now()
  const peerAvatar = peerRow?.avatarId ?? card?.avatarId ?? 'cat'
  const peerName = peerRow?.name ?? card?.name ?? '好友'
  const openCard = () => { sfx.click(); setCardOpen(true) }
  const owned = ownedStickers(emojis)

  return (
    <div className="lchat-wrap">
      {/* 12/14 使用者選 B:凹進去的木盒 + 頂條(對方頭像、名字、狀態) */}
      <div className="dm-box">
      <div className="dm-head">
        {/* 12/14:頂條的頭像 + 名字點了開他的資訊卡(看資料、邀戰) */}
        <button type="button" className="dm-head__who" onClick={openCard}>
          <img src={avatarSrc(peerAvatar)} alt="" decoding="async" />
          <span className="dm-head__name">{peerName}</span>
        </button>
        {peerRow && (
          <span className={`dm-head__st dm-head__st--${peerRow.status}`}>
            <i />
            {peerRow.status === 'offline' ? '離線' : STATUS_TEXT[peerRow.status]}
          </span>
        )}
      </div>
      <div className="lchat-list dm-thread" ref={listRef} onScroll={onScroll}>
        {msgs.length === 0 ? (
          <p className="lchat-empty">跟 {card?.name ?? '好友'} 打聲招呼吧!</p>
        ) : (
          msgs.map((m) => {
            const mine = m.f === myUid
            return (
              <div key={m.id} className={`lchat-row${mine ? ' lchat-row--me' : ''}`}>
                {mine ? (
                  <img className="lchat-av" src={avatarSrc(myAvatar)} alt="" decoding="async" loading="lazy" />
                ) : (
                  <img className="lchat-av dm-av--tap" src={avatarSrc(peerAvatar)} alt="" decoding="async" loading="lazy" onClick={openCard} />
                )}
                <div className="lchat-col">
                  <div className="lchat-bubrow">
                    {m.s ? (
                      <div className="lchat-bubble lchat-bubble--sticker"><DmSticker id={m.s} size={64} /></div>
                    ) : (
                      <div className="lchat-bubble">{m.t}</div>
                    )}
                    <span className="lchat-time">{timeText(m.ts, now)}</span>
                  </div>
                </div>
              </div>
            )
          })
        )}
      </div>
      </div>

      {hasNew &&<button type="button" className="lchat-newpill" onClick={scrollToBottom}>有新訊息 ↓</button>}

      {tray && (
        <div className="lchat-tray">
          {owned.map((s) => (
            <button key={s.id} type="button" className="lchat-tray__btn" title={s.name} onClick={() => sendSticker(s.id)}>
              <DmSticker id={s.id} size={34} />
            </button>
          ))}
        </div>
      )}

      {isFriend ? (
        <div className="lchat-input-row">
          <button type="button" className="lchat-emoji" onMouseDown={(e) => e.preventDefault()} onClick={() => { sfx.click(); inputRef.current?.blur(); setTray((v) => !v) }} aria-label="貼圖">😀</button>
          <input
            ref={inputRef}
            className="lchat-input"
            value={text}
            maxLength={DM_TEXT_MAX}
            placeholder="私訊…"
            onFocus={() => { setTray(false); clearTimeout(blurTimer.current); setTyping(true) }}
            onBlur={() => { blurTimer.current = setTimeout(() => setTyping(false), 200) }}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submitText() } }}
          />
          <button type="button" className="lchat-send" onMouseDown={(e) => e.preventDefault()} onClick={submitText} disabled={!text.trim() || sending}>發送</button>
        </div>
      ) : (
        <p className="dm-gone">你們已經不是好友,不能再私訊。</p>
      )}

      {cardOpen && <PlayerInfoCard uid={peer} fallback={{ name: peerName, avatarId: peerAvatar }} onClose={() => setCardOpen(false)} />}
    </div>
  )
}
