import { useEffect, useRef, useState } from 'react'
import PlayerInfoCard from './PlayerInfoCard'
import Modal from './Modal'
import Button from './Button'
import { usePlatformStore } from '../../state/platformStore'
import { useAppStore } from '../../state/appStore'
import { useFriendStore, useFriendRows } from '../../state/friendStore'
import { useNetStore } from '../../state/netStore'
import { useToastStore } from '../../state/toastStore'
import { lookupFriendCode, serverNow } from '../../net/friends'
import { whenArrived } from '../../net/presence'
import { callPush, isPushOn, pushBlock, refreshPushSub } from '../../platform/push'
import { isInviteLive, onlineNoticeDue, friendArrivals, capOf, FRIEND_CAP_MAX, type ArrivalWatch } from '../../game/friendLogic'
import { isFirebaseConfigured } from '../../firebaseApp'
import { beginInvite } from '../friendActions'
import { sfx } from '../../audio/sfx'
import InviteBanner from './InviteBanner'
import ChatPanel from './ChatPanel'
import { useChatStore } from '../../state/chatStore'
import { DmFlashCorner } from './DmFlash'

/**
 * 好友系統的全域部分(App 掛一次):
 * - 註冊玩家登入 → friendStore 開始訂閱;登出 / 訪客 → 停。
 * - ?addfriend=代碼 連結:訪客先開登入視窗;登入後查代碼 → 彈對方資訊卡(按鈕是「加好友」)。
 * - 收到對戰邀請的橫幅(§2.4)。
 * - 推播(§2.5):開 App 時更新這台的訂閱、「我上線了」通知好友、點邀戰通知進來的處理、第一次有好友時引導開通知。
 */
export default function FriendsLayer() {
  const ready = usePlatformStore((s) => s.ready)
  const uid = usePlatformStore((s) => s.uid)
  const isAnon = usePlatformStore((s) => s.isAnonymous)
  const registered = ready && !!uid && !isAnon
  const pendingCode = useAppStore((s) => s.pendingAddFriend)
  const screen = useAppStore((s) => s.screen)

  useEffect(() => {
    if (!registered || !uid || !isFirebaseConfigured()) {
      useFriendStore.getState().stop()
      return
    }
    useFriendStore.getState().start(uid)
  }, [registered, uid])

  // ?addfriend=:要先登入。訪客 → 開登入視窗一次(登入完 registered 變 true 再跑一次)
  const asked = useRef(false)
  useEffect(() => {
    if (!ready || !pendingCode || screen !== 'menu') return // 打牌中先不彈,回主畫面再說
    if (!registered) {
      if (!asked.current) {
        asked.current = true
        useAppStore.getState().requestLogin()
      }
      return
    }
    useAppStore.getState().setPendingAddFriend(null)
    void lookupFriendCode(pendingCode)
      .then((found) => {
        const toast = useToastStore.getState().show
        if (!found) return toast('找不到這組好友代碼')
        if (found === uid) return toast('這是你自己的好友代碼')
        useFriendStore.setState({ linkCardUid: found }) // 加好友鈕淺淺呼吸
        useFriendStore.getState().openInfo({ uid: found })
      })
      .catch(() => useToastStore.getState().show('連線不穩,請再試一次'))
  }, [ready, registered, pendingCode, uid, screen])

  // 發出的邀請:對方進房開打 → 不用再盯了(那筆 accepted 由對方之後清)
  const netPhase = useNetStore((s) => s.phase)
  useEffect(() => {
    if (netPhase === 'connected' && useFriendStore.getState().outInvite) useFriendStore.setState({ outInvite: null })
  }, [netPhase])

  // ---- 推播 ----------------------------------------------------------------------------
  const friendsLoaded = useFriendStore((s) => s.friendsLoaded)
  const friendCount = useFriendStore((s) => Object.keys(s.friends).length)

  // 開 App:這台開著推播的話,把最新的訂閱寫回去(瀏覽器可能換過)
  useEffect(() => {
    if (registered && uid) void refreshPushSub(uid)
  }, [registered, uid])

  // 「我上線了」(E7):離線 30 分鐘以上才算、別的分頁 / 裝置已在線不算;3 小時冷卻由伺服器管
  const onlineSent = useRef<string | null>(null)
  useEffect(() => {
    if (!registered || !uid || !friendsLoaded || friendCount === 0 || onlineSent.current === uid) return
    onlineSent.current = uid
    void whenArrived().then((a) => {
      if (a.uid !== uid || a.otherLive) return
      if (!onlineNoticeDue(a.prevLastOnline, null, Date.now())) return
      void callPush('/online')
    })
  }, [registered, uid, friendsLoaded, friendCount])

  // 點手機通知:App 本來就開著 → sw.js 傳訊息過來(沒開的話是用 ?invite= 開,App.tsx 記下)
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return
    const onMsg = (e: MessageEvent) => {
      const d = e.data as { type?: string; kind?: string; from?: string } | null
      if (d?.type === 'shp-push-click' && d.kind === 'invite' && typeof d.from === 'string') useFriendStore.setState({ pushInviteFrom: d.from })
    }
    navigator.serviceWorker.addEventListener('message', onMsg)
    return () => navigator.serviceWorker.removeEventListener('message', onMsg)
  }, [])

  // 邀請還在 → 橫幅自己會出來;已經過期 → 「邀請已過期」+〔回邀〕
  const pushFrom = useFriendStore((s) => s.pushInviteFrom)
  const invitesLoaded = useFriendStore((s) => s.invitesLoaded)
  const [expiredFrom, setExpiredFrom] = useState<string | null>(null)
  useEffect(() => {
    if (!pushFrom || !registered || !invitesLoaded || !friendsLoaded) return
    if (screen === 'game' || screen === 'tutorial') return // 打牌中先不處理
    const inv = useFriendStore.getState().invites[pushFrom]
    useFriendStore.setState({ pushInviteFrom: null })
    if (isInviteLive(inv, serverNow())) return
    if (inv && (inv.status === 'accepted' || inv.status === 'declined')) return // 已經回過了(別台裝置)
    setExpiredFrom(pushFrom)
  }, [pushFrom, registered, invitesLoaded, friendsLoaded, screen])
  const expiredCard = useFriendStore((s) => (expiredFrom ? s.cards[expiredFrom] : undefined))
  const expiredIsFriend = useFriendStore((s) => !!expiredFrom && !!s.friends[expiredFrom])
  const expiredName = expiredCard?.name ?? '好友'

  // A6:第一次有好友時,這台沒開推播 → 問一次要不要開(每個帳號每台裝置問一次)
  const screenOpen = useFriendStore((s) => s.screenOpen)
  const info = useFriendStore((s) => s.infoTarget)
  const [askPush, setAskPush] = useState(false)
  const pushAskKey = uid ? `shp.pushAsk.${uid}` : ''
  useEffect(() => {
    if (!registered || !uid || !friendsLoaded || friendCount === 0) return
    if (screen !== 'menu' || screenOpen || info) return // 等好友畫面 / 資訊卡關掉再問
    try {
      if (localStorage.getItem(pushAskKey)) return
    } catch {
      return
    }
    const block = pushBlock()
    if (block === 'unsupported' || block === 'no-config') return
    let alive = true
    void isPushOn(uid).then((on) => {
      if (!alive) return
      if (on) {
        try { localStorage.setItem(pushAskKey, '1') } catch { /* ignore */ }
      } else setAskPush(true)
    })
    return () => { alive = false }
  }, [registered, uid, friendsLoaded, friendCount, screen, screenOpen, info, pushAskKey])
  // 玩家按了才算問過;沒按就離開主畫面(去開房、打牌)→ 先收起來,下次回主畫面再問
  useEffect(() => {
    if (screen !== 'menu') setAskPush(false)
  }, [screen])
  const answerPushAsk = () => {
    try { localStorage.setItem(pushAskKey, '1') } catch { /* ignore */ }
    setAskPush(false)
  }

  // 遊戲內「X 上線了」小提示(規則同上線推播:離線 ≥ 30 分鐘才算、同一個好友 3 小時一次;打牌中不跳也不補)
  const rows = useFriendRows()
  const presenceLoaded = useFriendStore((s) => s.presenceLoaded)
  const arrivalWatch = useRef<ArrivalWatch | null>(null)
  useEffect(() => {
    if (!registered || !uid || !friendsLoaded || !presenceLoaded) {
      arrivalWatch.current = null
      return
    }
    const now = Date.now()
    const { next, arrived } = friendArrivals(arrivalWatch.current ?? { prev: {}, offlineSince: {} }, rows, now)
    const first = arrivalWatch.current === null
    arrivalWatch.current = next
    if (first || !arrived.length) return
    const app = useAppStore.getState()
    if (app.screen === 'game' || app.screen === 'tutorial' || app.spectateCode || app.replayData) return
    for (const a of arrived) {
      const key = `shp.onlineToast.${uid}.${a.uid}`
      let last: number | null = null
      try { last = Number(localStorage.getItem(key)) || null } catch { /* ignore */ }
      if (!onlineNoticeDue(a.offlineSince, last, now)) continue
      try { localStorage.setItem(key, String(now)) } catch { /* ignore */ }
      const name = rows.find((r) => r.uid === a.uid)?.name ?? '好友'
      useToastStore.getState().show(`${name} 上線了`, 3000) // 預設 1.9 秒太快,一不注意就錯過
    }
  }, [rows, registered, uid, friendsLoaded, presenceLoaded])

  const guestAsk = useFriendStore((s) => s.guestAsk)
  const closeGuestAsk = () => useFriendStore.setState({ guestAsk: false })

  // 好友已滿(§8.1):〔去購買〕開商城道具頁。打牌 / 觀戰 / 回放中不跳走,改提示回主畫面再買。
  const fullAsk = useFriendStore((s) => s.fullAsk)
  const meta = useFriendStore((s) => s.meta)
  const closeFullAsk = () => useFriendStore.setState({ fullAsk: false })
  const canBuyMore = capOf(meta) < FRIEND_CAP_MAX
  const goBuy = () => {
    sfx.click()
    closeFullAsk()
    const app = useAppStore.getState()
    if (app.screen !== 'menu' || app.spectateCode || app.replayData) {
      useToastStore.getState().show('回主畫面後,到商城 → 道具購買好友名額')
      return
    }
    const fs = useFriendStore.getState()
    useFriendStore.setState({ linkCardUid: null })
    fs.closeInfo()
    fs.closeScreen()
    app.openShop('item')
  }

  const closeInfoRaw = useFriendStore((s) => s.closeInfo)
  const closeInfo = () => {
    useFriendStore.setState({ linkCardUid: null })
    closeInfoRaw()
  }

  // 私訊(§8.6):主畫面以外(排行榜、等房…)也開同一個聊天室,但只有私訊頁籤;主畫面由 LobbyChat 掛
  const lobbyHosts = useChatStore((s) => s.lobbyHosts)

  return (
    <>
      <InviteBanner />
      {registered && <DmFlashCorner />}
      {registered && lobbyHosts === 0 && <ChatPanel />}
      {/* 好友畫面點列、找朋友搜尋、?addfriend= 連結共用的資訊卡 */}
      {info && <PlayerInfoCard uid={info.uid} fallback={{ name: info.name, avatarId: info.avatarId }} onClose={closeInfo} />}

      <Modal open={!!expiredFrom} onClose={() => setExpiredFrom(null)} title="邀請已過期" width={380}>
        <p className="fr-modal-msg">{expiredName} 的邀請已經過了 2 分鐘。{expiredIsFriend ? <><br />要換你邀他嗎?</> : null}</p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => { sfx.click(); setExpiredFrom(null) }}>{expiredIsFriend ? '不用了' : '知道了'}</Button>
          {expiredIsFriend && (
            <Button
              onClick={() => {
                const id = expiredFrom!
                setExpiredFrom(null)
                beginInvite({ uid: id, name: expiredName, avatarId: expiredCard?.avatarId ?? 'cat' })
              }}
            >
              回邀
            </Button>
          )}
        </div>
      </Modal>

      <Modal open={askPush} onClose={answerPushAsk} title="開啟通知?" width={380}>
        <p className="fr-modal-msg">要不要在好友邀你對戰時,<br />手機也收到通知?</p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => { sfx.click(); answerPushAsk() }}>之後再說</Button>
          <Button onClick={() => { sfx.click(); answerPushAsk(); useAppStore.getState().openPersonalize('settings') }}>去設定</Button>
        </div>
      </Modal>

      <Modal open={fullAsk} onClose={closeFullAsk} title="你的好友已滿" width={380}>
        <p className="fr-modal-msg">
          好友 {meta.n}/{capOf(meta)} 人。
          <br />
          {canBuyMore ? <>刪除好友,或到商城買「好友名額 +1」<br />就能再加。</> : <>已經是最多 {FRIEND_CAP_MAX} 人,刪除好友後才能再加。</>}
        </p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => { sfx.click(); closeFullAsk() }}>知道了</Button>
          {canBuyMore && <Button onClick={goBuy}>去購買</Button>}
        </div>
      </Modal>

      {/* 訪客點了好友功能(主畫面好友卡、資訊卡的加好友) */}
      <Modal open={guestAsk} onClose={closeGuestAsk} title="好友功能要先註冊" width={400}>
        <p className="fr-modal-msg">註冊免費,註冊後可以<br />加好友、邀好友對戰、收對戰通知。</p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => { sfx.click(); closeGuestAsk() }}>先不要</Button>
          <Button
            onClick={() => {
              sfx.click()
              closeGuestAsk()
              const app = useAppStore.getState()
              if (app.screen === 'menu' && !app.spectateCode) app.requestLogin()
              else useToastStore.getState().show('回主畫面登入 / 註冊後,就能加好友')
            }}
          >
            登入 / 註冊
          </Button>
        </div>
      </Modal>
    </>
  )
}
