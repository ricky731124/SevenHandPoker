import { useFriendStore, useFriendRows } from '../../state/friendStore'
import { avatarSrc } from './PlayerAvatar'
import { sfx } from '../../audio/sfx'
import './FriendButton.css'

/** 兩個人的剪影(好友) */
export function IconFriends() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="9" cy="8.5" r="3.4" />
      <path d="M3 19.5c0-3.3 2.7-5.6 6-5.6s6 2.3 6 5.6" />
      <circle cx="16.8" cy="9.6" r="2.7" />
      <path d="M16.4 14.2c2.7 0 4.6 2 4.6 4.8" />
    </svg>
  )
}

/**
 * 主畫面左排第 4 顆「好友」(FRIENDS-SPEC §2.1)。奶油色小卡:上排「好友」,下排疊最多 3 個
 * 在線好友頭像 +「●3 在線」;沒人在線 →「沒有好友在線」;還沒好友 →「加好友」。紅點 = 待處理申請數。
 * 訪客:下排寫「註冊後可用」,點了先跳「好友功能要先註冊」說明(12-08 使用者定案,不直接開登入視窗)。
 */
export default function FriendButton({ guest }: { guest: boolean }) {
  const rows = useFriendRows()
  const reqN = useFriendStore((s) => Object.keys(s.incoming).length)
  const openScreen = useFriendStore((s) => s.openScreen)
  const on = rows.filter((r) => r.status !== 'offline')

  const click = () => {
    sfx.click()
    if (guest) return useFriendStore.setState({ guestAsk: true })
    openScreen(reqN > 0 ? 'requests' : undefined)
  }

  return (
    <button type="button" className="fbtn" onClick={click} aria-label="好友">
      <span className="fbtn__title"><IconFriends />好友</span>
      <span className="fbtn__row">
        {guest ? (
          <span className="fbtn__muted">註冊後可用</span>
        ) : rows.length === 0 ? (
          <span className="fbtn__muted">加好友</span>
        ) : on.length === 0 ? (
          <span className="fbtn__muted">沒有好友在線</span>
        ) : (
          <>
            <span className="fbtn__avs">
              {on.slice(0, 3).map((r) => <img key={r.uid} src={avatarSrc(r.avatarId)} alt="" decoding="async" />)}
            </span>
            <span className="fbtn__n"><i />{on.length} 在線</span>
          </>
        )}
      </span>
      {/* 只算好友申請;私訊未讀看聊天室(FRIENDS-SPEC §8.6) */}
      {!guest && reqN > 0 && <span className="fbtn__dot">{reqN > 99 ? '99+' : reqN}</span>}
    </button>
  )
}
