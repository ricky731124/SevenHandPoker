import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import { avatarSrc } from '../components/PlayerAvatar'
import Modal from '../components/Modal'
import Button from '../components/Button'
import { useFriendStore, useFriendRows, type FriendRow } from '../../state/friendStore'
import { useAppStore } from '../../state/appStore'
import { useToastStore } from '../../state/toastStore'
import { usePlatformStore } from '../../state/platformStore'
import { lookupFriendCode, serverNow } from '../../net/friends'
import { agoText, capOf, reqDaysLeft, sortRecentFoes, normalizeFriendCode, FRIEND_CODE_LEN } from '../../game/friendLogic'
import { addFriend, acceptFriend, declineFriend, inviteCheck, beginInvite, shareCodeToLine, openDm } from '../friendActions'
import { sfx } from '../../audio/sfx'
import './Panel.css'
import './Personalize.css'
import './Leaderboard.css'
import './HighlightList.css'
import './FriendScreen.css'
import '../components/DmChat.css'

/**
 * 好友畫面(FRIENDS-SPEC §2.2)。骨架同賽事回放清單(.pz-screen + .panel--wide + 頁籤在返回鍵右邊 + 木紋列)。
 * 三頁籤:好友 n/5、申請(紅點 + 數字)、找朋友(我的代碼 / 搜尋 / 最近對手)。
 * 資料全部來自 friendStore(即時訂閱),開著的時候狀態會自己更新。
 */

const STATUS_TEXT = { online: '在線', playing: '對戰中', away: '暫離' } as const
const toast = (msg: string) => useToastStore.getState().show(msg)

export default function FriendScreen() {
  const open = useFriendStore((s) => s.screenOpen)
  const tab = useFriendStore((s) => s.screenTab)
  const close = useFriendStore((s) => s.closeScreen)
  const meta = useFriendStore((s) => s.meta)
  const reqN = useFriendStore((s) => Object.keys(s.incoming).length)

  if (!open) return null
  const setTab = (t: typeof tab) => { sfx.click(); useFriendStore.setState({ screenTab: t }) }
  // 12-08 使用者定案:好友 (1/5) → 加好友 → 好友申請
  const tabs = [
    { id: 'friends' as const, label: `好友 (${meta.n}/${capOf(meta)})`, dot: 0 }, // 私訊未讀只看聊天室(§8.6)
    { id: 'find' as const, label: '加好友', dot: 0 },
    { id: 'requests' as const, label: '好友申請', dot: reqN },
  ]

  return (
    <div className="pz-screen rp-overlay" onClick={close}>
      <motion.div
        className="panel panel--wide panel--rp panel--fr"
        initial={{ opacity: 0, y: 16 }}
        animate={{ opacity: 1, y: 0 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="pz__topbar">
          <button className="pz-back" onClick={() => { sfx.click(); close() }} aria-label="返回" title="返回">
            <svg viewBox="0 0 24 24" width="26" height="26">
              <path d="M15 5 L8 12 L15 19" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <div className="pz__tabs">
            {tabs.map((t) => (
              <button key={t.id} className={`pz__tab${tab === t.id ? ' pz__tab--on' : ''}`} onClick={() => setTab(t.id)}>
                {t.label}
                {t.dot > 0 && <span className="fr-tabn">{t.dot}</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="panel__scroll">
          {tab === 'friends' && <FriendsTab />}
          {tab === 'requests' && <RequestsTab />}
          {tab === 'find' && <FindTab />}
        </div>
      </motion.div>
    </div>
  )
}

/** 每 30 秒重畫一次(「3 分鐘前」之類的文字) */
function useTick(ms = 30_000): number {
  const [t, setT] = useState(() => Date.now())
  useEffect(() => {
    const id = setInterval(() => setT(Date.now()), ms)
    return () => clearInterval(id)
  }, [ms])
  return t
}

// ---- 頁籤一:好友 ---------------------------------------------------------------------------
function FriendsTab() {
  const rows = useFriendRows()
  const openInfo = useFriendStore((s) => s.openInfo)
  const now = useTick()
  const [warn, setWarn] = useState<FriendRow | null>(null)

  if (rows.length === 0) {
    return (
      <div className="fr-empty">
        <p className="pz-hint">還沒有好友,用好友代碼或最近對手加一個吧!</p>
        <Button size="sm" onClick={() => { sfx.click(); useFriendStore.setState({ screenTab: 'find' }) }}>去加好友</Button>
      </div>
    )
  }

  const invite = async (r: FriendRow) => {
    sfx.click()
    if (!r.canInvite) return toast(`${r.name} 正在對戰中`)
    const target = { uid: r.uid, name: r.name, avatarId: r.avatarId }
    if ((await inviteCheck(r.uid, r.status)) === 'warn') return setWarn(r)
    beginInvite(target)
  }
  const watch = (r: FriendRow) => {
    sfx.click()
    if (!r.liveCode) return
    useFriendStore.getState().closeScreen()
    useAppStore.getState().openSpectate(r.liveCode)
  }

  return (
    <>
      <ol className="fr-list">
        {rows.map((r) => (
          <li key={r.uid} className="lb-row fr-row" onClick={() => { sfx.click(); openInfo({ uid: r.uid, name: r.name, avatarId: r.avatarId }) }}>
            <img className="fr-ava" src={avatarSrc(r.avatarId)} alt="" decoding="async" />
            {/* 頭像 → 名字 → 狀態點 + 狀態(比名字小),三樣底部對齊(12-08 使用者定案) */}
            <div className="fr-id fr-id--inline">
              <span className="fr-name">{r.name}</span>
              <span className={`fr-st fr-st--${r.status}`}>
                <i />
                {r.status === 'offline' ? agoText(r.lastOnline, now) : STATUS_TEXT[r.status]}
              </span>
            </div>
            <div className="fr-btns" onClick={(e) => e.stopPropagation()}>
              {r.canWatch ? (
                <button type="button" className="fr-btn fr-btn--go" onClick={() => watch(r)}>觀戰</button>
              ) : (
                <button type="button" className={`fr-btn${r.canInvite ? ' fr-btn--go' : ' fr-btn--off'}`} onClick={() => void invite(r)}>邀請對戰</button>
              )}
              {/* 開始聊天的入口:打開聊天室、右邊就是他(不掛紅點,私訊未讀看聊天室,§8.6) */}
              <button type="button" className="fr-btn fr-btn--dm" onClick={() => { sfx.click(); openDm(r.uid) }}>私訊</button>
            </div>
          </li>
        ))}
      </ol>

      {/* E5:對方暫離 / 離線又收不到手機通知 */}
      <Modal open={!!warn} onClose={() => setWarn(null)} title="提醒" width={360}>
        <p className="fr-modal-msg">{warn?.name} 現在收不到手機通知(沒開通知或勿擾中),可能看不到邀請。<br />他 2 分鐘內打開遊戲,還是看得到邀請。</p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => setWarn(null)}>取消</Button>
          <Button onClick={() => { const w = warn!; setWarn(null); beginInvite({ uid: w.uid, name: w.name, avatarId: w.avatarId }) }}>邀請</Button>
        </div>
      </Modal>
    </>
  )
}

// ---- 頁籤二:申請 ---------------------------------------------------------------------------
function RequestsTab() {
  const incoming = useFriendStore((s) => s.incoming)
  const openInfo = useFriendStore((s) => s.openInfo)
  useTick(60_000)
  const list = Object.entries(incoming).sort((a, b) => (b[1].ts ?? 0) - (a[1].ts ?? 0))
  if (list.length === 0) return <p className="pz-hint">目前沒有加好友申請</p>
  const now = serverNow()
  return (
    <ol className="fr-list">
      {list.map(([from, q]) => (
        <li key={from} className="lb-row fr-row" onClick={() => { sfx.click(); openInfo({ uid: from, name: q.name, avatarId: q.avatarId }) }}>
          <img className="fr-ava" src={avatarSrc(q.avatarId || 'cat')} alt="" decoding="async" />
          <div className="fr-id">
            <span className="fr-name">{q.name || '玩家'}</span>
            <span className="fr-sub">想加你好友 · 剩 {reqDaysLeft(q.ts, now)} 天</span>
          </div>
          <div className="fr-btns" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="fr-btn fr-btn--go" onClick={() => { sfx.click(); void acceptFriend(from) }}>同意</button>
            <button type="button" className="fr-btn" onClick={() => { sfx.click(); void declineFriend(from) }}>拒絕</button>
          </div>
        </li>
      ))}
    </ol>
  )
}

// ---- 頁籤三:找朋友 -------------------------------------------------------------------------
function FindTab() {
  const code = useFriendStore((s) => s.code)
  const foes = useFriendStore((s) => s.foes)
  const friends = useFriendStore((s) => s.friends)
  const sent = useFriendStore((s) => s.sent)
  const incoming = useFriendStore((s) => s.incoming)
  const openInfo = useFriendStore((s) => s.openInfo)
  const myUid = usePlatformStore((s) => s.uid)
  const now = useTick()
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const [copied, setCopied] = useState(false)

  const copy = async () => {
    if (!code) return
    sfx.click()
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast(`你的好友代碼:${code}`)
    }
  }
  const norm = normalizeFriendCode(q)
  const canSearch = !!norm && norm.length === FRIEND_CODE_LEN && !searching
  const search = async () => {
    if (!canSearch) return
    sfx.click()
    setSearching(true)
    try {
      const uid = await lookupFriendCode(q)
      if (!uid) toast('找不到這組代碼')
      else if (uid === myUid) toast('這是你自己的代碼')
      else openInfo({ uid })
    } catch {
      toast('連線不穩,請再試一次')
    } finally {
      setSearching(false)
    }
  }

  const list = sortRecentFoes(foes)
  return (
    <div className="fr-find">
      <div className="fr-mycode">
        <div className="fr-mycode__main">
          <span className="fr-mycode__label">我的好友代碼</span>
          <b className="fr-mycode__code">{code ?? '……'}</b>
          <span className="fr-mycode__hint">把代碼或連結給朋友,他就能送申請給你</span>
        </div>
        <div className="fr-mycode__btns">
          <button type="button" className="fr-btn" disabled={!code} onClick={() => void copy()}>{copied ? '已複製!' : '複製'}</button>
          <button type="button" className="fr-btn fr-btn--line" disabled={!code} onClick={() => { sfx.click(); if (code) shareCodeToLine(code) }}>分享到 LINE</button>
        </div>
      </div>

      <form className="fr-search" onSubmit={(e) => { e.preventDefault(); void search() }}>
        <svg className="fr-search__icon" viewBox="0 0 24 24" aria-hidden>
          <circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" strokeWidth="2.6" />
          <path d="M15.5 15.5 L20.5 20.5" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" />
        </svg>
        <input
          className="fr-input"
          value={q}
          onChange={(e) => setQ(e.target.value.toUpperCase().slice(0, 7))}
          placeholder="輸入朋友的好友代碼"
          inputMode="text"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="search"
        />
        <button type="submit" className="fr-btn fr-btn--go" disabled={!canSearch}>{searching ? '搜尋中…' : '搜尋'}</button>
      </form>

      <div className="fr-section"><span>最近對手</span></div>
      {list.length === 0 ? (
        <p className="pz-hint">還沒有對手紀錄,去打一場吧!</p>
      ) : (
        <ol className="fr-list">
          {list.map((f) => {
            const isFriend = !!friends[f.id]
            const isSent = !!sent[f.id]
            const isIncoming = !!incoming[f.id]
            return (
              <li key={f.id} className="lb-row fr-row" onClick={() => { sfx.click(); openInfo({ uid: f.id, name: f.name, avatarId: f.avatarId }) }}>
                <img className="fr-ava" src={avatarSrc(f.avatarId || 'cat')} alt="" decoding="async" loading="lazy" />
                <div className="fr-id">
                  <span className="fr-name">{f.name || '玩家'}</span>
                  <span className="fr-sub">{agoText(f.ts, now)}對戰</span>
                </div>
                <div className="fr-btns" onClick={(e) => e.stopPropagation()}>
                  {isFriend ? (
                    <span className="fr-tag">已是好友</span>
                  ) : isIncoming ? (
                    <button type="button" className="fr-btn fr-btn--go" onClick={() => { sfx.click(); void acceptFriend(f.id) }}>同意好友</button>
                  ) : isSent ? (
                    <span className="fr-tag">已送出</span>
                  ) : (
                    <button type="button" className="fr-btn fr-btn--go" onClick={() => { sfx.click(); void addFriend(f.id) }}>加好友</button>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      )}
    </div>
  )
}
