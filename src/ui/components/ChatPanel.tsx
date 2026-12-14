import { useEffect, useState, type ReactNode } from 'react'
import Modal from './Modal'
import { DmPane } from './DmChat'
import { useChatStore, type ChatTab } from '../../state/chatStore'
import { useFriendStore, useDmUnreadTotal } from '../../state/friendStore'
import { sfx } from '../../audio/sfx'
import './LobbyChat.css'
import './DmChat.css'

/**
 * 全遊戲共用的聊天室視窗(FRIENDS-SPEC §8.6)。
 * - 主畫面:LobbyChat 掛它並傳入大廳那一頁(lobby)→〔大廳〕〔私訊〕兩個頁籤。
 * - 其他畫面(排行榜、等房…):FriendsLayer 掛它、不傳 lobby → 只有〔私訊〕頁籤。
 * 開關 / 頁籤 / 私訊正在看誰都在 chatStore,哪一邊掛著都接得上。
 */
export default function ChatPanel({ lobby, lobbyKb }: { lobby?: ReactNode; lobbyKb?: boolean }) {
  const open = useChatStore((s) => s.open)
  const storeTab = useChatStore((s) => s.tab)
  const dmOn = useFriendStore((s) => !!s.uid)
  const dmUnread = useDmUnreadTotal()
  const [dmKb, setDmKb] = useState(false)
  const hasLobby = lobby !== undefined
  const tab: ChatTab = !dmOn ? 'lobby' : !hasLobby ? 'dm' : storeTab

  // 對局開打(彈幕區接手私訊)→ 收掉;登出 → 清掉私訊狀態
  const gameLayers = useFriendStore((s) => s.dmGameLayers)
  useEffect(() => {
    if (gameLayers > 0 && useChatStore.getState().open) useChatStore.getState().close()
  }, [gameLayers])
  useEffect(() => {
    if (!dmOn) useChatStore.setState({ peer: null, pinned: [] })
  }, [dmOn])
  useEffect(() => { if (!open) setDmKb(false) }, [open])

  if (!hasLobby && !dmOn) return null

  const switchTab = (t: ChatTab) => {
    if (t === tab) return
    sfx.click()
    useChatStore.getState().setTab(t)
  }
  const close = () => useChatStore.getState().close()
  const badge = dmUnread > 0 ? <span className="dm-badge">{dmUnread > 99 ? '99+' : dmUnread}</span> : null
  const title = !dmOn ? '聊天室' : (
    <span className="lchat-tabs">
      {hasLobby && (
        <button type="button" className={`lchat-tab${tab === 'lobby' ? ' lchat-tab--on' : ''}`} onClick={() => switchTab('lobby')}>大廳</button>
      )}
      <button type="button" className={`lchat-tab${tab === 'dm' ? ' lchat-tab--on' : ''}`} onClick={() => switchTab('dm')}>
        私訊{badge}
      </button>
    </span>
  )
  const kb = tab === 'lobby' ? !!lobbyKb : dmKb

  return (
    <Modal
      open={open}
      onClose={close}
      onBack={close}
      title={title}
      width={720}
      panelClass={`lchat-modal${kb ? ' lchat-modal--kb' : ''}`}
    >
      {tab === 'dm' ? <DmPane onKb={setDmKb} /> : lobby}
    </Modal>
  )
}
