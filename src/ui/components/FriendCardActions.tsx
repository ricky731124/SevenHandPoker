import { useState } from 'react'
import Modal from './Modal'
import Button from './Button'
import { useFriendStore } from '../../state/friendStore'
import { usePlatformStore } from '../../state/platformStore'
import { relationOf } from '../../game/friendLogic'
import { addFriend, acceptFriend, unfriend } from '../friendActions'
import { sfx } from '../../audio/sfx'

/**
 * 玩家資訊卡上的好友按鈕(FRIENDS-SPEC §2.3)。看別人時才出現:
 * 加好友 / 已送出(灰)/ 同意好友 / 已是好友 +「⋯」刪除 / 訪客 →〔登入 / 註冊〕。
 */
export default function FriendCardActions({ uid, name, onClose }: { uid: string | null; name: string; onClose: () => void }) {
  const myUid = usePlatformStore((s) => s.uid)
  const isAnon = usePlatformStore((s) => s.isAnonymous)
  const isFriend = useFriendStore((s) => !!uid && !!s.friends[uid])
  const sentAlive = useFriendStore((s) => !!uid && !!s.sent[uid])
  const incomingAlive = useFriendStore((s) => !!uid && !!s.incoming[uid])
  const meta = useFriendStore((s) => s.meta)
  const [menu, setMenu] = useState(false)
  const [confirm, setConfirm] = useState(false)

  if (!uid) return null
  const rel = relationOf({ isSelf: uid === myUid, isGuest: !myUid || isAnon, isFriend, sentAlive, incomingAlive, myMeta: meta })
  if (rel === 'self') return null

  // 訪客:先跳「好友功能要先註冊」說明(FriendsLayer 畫),不直接開登入視窗
  const guestAsk = () => {
    sfx.click()
    onClose()
    useFriendStore.setState({ guestAsk: true })
  }
  // 從加好友連結點進來的資訊卡:加好友鈕淺淺呼吸,按下就停
  const breathe = useFriendStore((s) => !!uid && s.linkCardUid === uid)
  const add = () => {
    sfx.click()
    useFriendStore.setState({ linkCardUid: null })
    void addFriend(uid)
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
          <span className="pic__friend-tag">✓ 已是好友</span>
          <span className="pic__more-wrap">
            <button type="button" className="pic__more" aria-label="更多" onClick={() => { sfx.click(); setMenu((v) => !v) }}>⋯</button>
            {menu && (
              <button type="button" className="pic__more-item" onClick={() => { sfx.click(); setMenu(false); setConfirm(true) }}>刪除好友</button>
            )}
          </span>
        </>
      )}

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
