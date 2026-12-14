import { create } from 'zustand'

/**
 * 聊天室視窗(大廳 + 私訊)的開關狀態(FRIENDS-SPEC §8.6)。全遊戲只有一套聊天室:
 * - 主畫面:LobbyChat 掛著(lobbyHosts > 0),兩個頁籤都有。
 * - 其他畫面:FriendsLayer 掛同一個 ChatPanel,只有私訊頁籤。
 */
export type ChatTab = 'lobby' | 'dm'

interface ChatState {
  open: boolean
  tab: ChatTab
  /** 私訊右邊正在看的好友 */
  peer: string | null
  /** 這次開過、還沒聊過的好友(從好友列〔私訊〕來的)→ 也放進左邊清單 */
  pinned: string[]
  /** 主畫面的 LobbyChat 掛著幾個(有它才有大廳頁籤) */
  lobbyHosts: number
  openChat: (tab: ChatTab) => void
  openDm: (peer: string) => void
  pick: (peer: string) => void
  setTab: (tab: ChatTab) => void
  close: () => void
}

export const useChatStore = create<ChatState>((set) => ({
  open: false,
  tab: 'lobby',
  peer: null,
  pinned: [],
  lobbyHosts: 0,
  openChat: (tab) => set({ open: true, tab }),
  openDm: (peer) => set((s) => ({ open: true, tab: 'dm', peer, pinned: s.pinned.includes(peer) ? s.pinned : [...s.pinned, peer] })),
  pick: (peer) => set({ peer }),
  setTab: (tab) => set({ tab }),
  close: () => set({ open: false }),
}))

if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __chat: typeof useChatStore }).__chat = useChatStore
