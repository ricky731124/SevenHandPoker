import { useState } from 'react'
import Modal from './Modal'
import Button from './Button'
import { useFriendStore, useFriendRows } from '../../state/friendStore'
import { usePlatformStore } from '../../state/platformStore'
import { useAppStore } from '../../state/appStore'
import { useToastStore } from '../../state/toastStore'
import { useChatStore } from '../../state/chatStore'
import { relationOf, type FriendStatus } from '../../game/friendLogic'
import { addFriend, acceptFriend, unfriend, inviteCheck, beginInvite, openDm } from '../friendActions'
import { sfx } from '../../audio/sfx'

/**
 * 玩家資訊卡上的好友按鈕(FRIENDS-SPEC §2.3)。看別人時才出現:
 * 加好友 / 已送出(灰)/ 同意好友 / 已是好友 →〔邀戰〕〔私訊〕〔⋯ 刪除〕/ 訪客 →〔登入 / 註冊〕。
 * inMatch = 對局中點對手頭像開的卡 → 不顯示邀戰 / 私訊。
 */
export default function FriendCardActions({ uid, name, onClose, inMatch = false }: { uid: string | null; name: string; onClose: () => void; inMatch?: boolean }) {
  const myUid = usePlatformStore((s) => s.uid)
  const isAnon = usePlatformStore((s) => s.isAnonymous)
  const isFriend = useFriendStore((s) => !!uid && !!s.friends[uid])
  const sentAlive = useFriendStore((s) => !!uid && !!s.sent[uid])
  const incomingAlive = useFriendStore((s) => !!uid && !!s.incoming[uid])
  const meta = useFriendStore((s) => s.meta)
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [warn, setWarn] = useState(false)
  // 從加好友連結點進來的資訊卡:加好友鈕淺淺呼吸,按下就停
  const breathe = useFriendStore((s) => !!uid && s.linkCardUid === uid)
  // 好友列同一份狀態(在線 / 對戰中 / 能不能邀)
  const row = useFriendRows().find((r) => r.uid === uid)

  if (!uid) return null
  const rel = relationOf({ isSelf: uid === myUid, isGuest: !myUid || isAnon, isFriend, sentAlive, incomingAlive, myMeta: meta })
  if (rel === 'self') return null

  // 訪客:先跳「好友功能要先註冊」說明(FriendsLayer 畫),不直接開登入視窗
  const guestAsk = () => {
    sfx.click()
    onClose()
    useFriendStore.setState({ guestAsk: true })
  }
  const add = () => {
    sfx.click()
    useFriendStore.setState({ linkCardUid: null })
    void addFriend(uid)
  }
  // 邀戰:規則同好友列(對戰中變灰;暫離 / 離線收不到通知先提醒)。建房選單在主畫面 → 不在主畫面就先回去。
  const status: FriendStatus = row?.status ?? 'offline'
  const canInvite = row ? row.canInvite : true
  const goInvite = () => {
    onClose()
    useChatStore.getState().close() // 從聊天室裡開的卡(私訊頂條 / 大廳頭像)→ 聊天室也關掉,露出建房選單
    if (useAppStore.getState().screen !== 'menu') useAppStore.getState().go('menu')
    beginInvite({ uid, name: row?.name || name, avatarId: row?.avatarId || 'cat' })
  }
  const invite = async () => {
    sfx.click()
    if (!canInvite) return useToastStore.getState().show(`${name} 正在對戰中`)
    if ((await inviteCheck(uid, status)) === 'warn') return setWarn(true)
    goInvite()
  }

  return (
    <div className="pic__friend">
      {rel === 'guest' && <Button size="sm" onClick={guestAsk}>加好友</Button>}
      {(rel === 'add' || rel === 'self-full') && (
        <span className={breathe ? 'pic__breathe' : undefined}>
          <Button size="sm" onClick={add}>加好友</Button>
        </span>
      )}
      {rel === 'sent' && <Button size="sm" variant="secondary" disabled>已送出</Button>}
      {rel === 'incoming' && <Button size="sm" onClick={() => { sfx.click(); void acceptFriend(uid) }}>同意好友</Button>}
      {rel === 'friend' && (
        <>
          {/* 12-14 使用者定案:已是好友 → 〔邀戰〕〔私訊〕〔⋯〕;「好友」改成名字旁的綠色小標(PlayerInfoCard)。
              對局中點對手頭像打開的卡不顯示(打牌中不能邀戰、聊天室也關著)。 */}
          {!inMatch && (
            <>
              <button type="button" className={`fr-btn${canInvite ? ' fr-btn--go' : ' fr-btn--off'}`} onClick={() => void invite()}>
                {canInvite ? '邀戰' : '對戰中'}
              </button>
              <button type="button" className="fr-btn fr-btn--dm" onClick={() => { sfx.click(); onClose(); openDm(uid) }}>私訊</button>
            </>
          )}
          <span className="pic__more-wrap">
            <button type="button" className="pic__more" aria-label="更多" onClick={() => { sfx.click(); setMenu((v) => !v) }}>⋯</button>
            {menu && (
              <button type="button" className="pic__more-item" onClick={() => { sfx.click(); setMenu(false); setConfirm(true) }}>刪除好友</button>
            )}
          </span>
        </>
      )}

      {/* E5:對方暫離 / 離線又收不到手機通知(同好友列) */}
      <Modal open={warn} onClose={() => setWarn(false)} title="提醒" width={360}>
        <p className="fr-modal-msg">{name} 現在收不到手機通知(沒開通知或勿擾中),可能看不到邀請。<br />他 2 分鐘內打開遊戲,還是看得到邀請。</p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => setWarn(false)}>取消</Button>
          <Button onClick={() => { setWarn(false); goInvite() }}>邀請</Button>
        </div>
      </Modal>

      <Modal open={confirm} onClose={() => setConfirm(false)} title="刪除好友" width={340}>
        <p className="fr-modal-msg">確定要把 {name} 從好友刪除嗎?</p>
        <div className="fr-modal-btns">
          <Button variant="secondary" onClick={() => setConfirm(false)}>取消</Button>
          <Button onClick={() => { setConfirm(false); void unfriend(uid) }}>刪除</Button>
        </div>
      </Modal>
    </div>
  )
}
