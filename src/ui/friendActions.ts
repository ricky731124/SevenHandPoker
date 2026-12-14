import {
  sendFriendRequest,
  acceptFriendRequest,
  declineFriendRequest,
  removeFriend,
  fetchPushReachable,
} from '../net/friends'
import { inviteNeedsWarn, type FriendStatus } from '../game/friendLogic'
import { useFriendStore, currentMe, type InviteTarget } from '../state/friendStore'
import { useToastStore } from '../state/toastStore'
import { useAppStore } from '../state/appStore'
import { useChatStore } from '../state/chatStore'
import { sfx } from '../audio/sfx'
import { isIOS, isStandalone } from '../platform/pwa'

/**
 * 好友動作 + 結果提示(FRIENDS-SPEC §2.2 / §2.3)。好友畫面、玩家資訊卡共用,文字只寫在這裡。
 */

const toast = (msg: string) => useToastStore.getState().show(msg)
/** 自己滿了 → 跳「好友已滿」視窗(FriendsLayer 畫,有〔去購買〕) */
const showFull = () => {
  useFriendStore.setState({ fullAsk: true })
}

/**
 * 打開跟某個好友的私訊(§8.6):聊天室打開、停在私訊頁籤、右邊就是他(沒聊過的也會出現在左邊)。
 * 全遊戲只有一套聊天室(ChatPanel):主畫面由 LobbyChat 掛(有大廳頁籤),其他畫面由 FriendsLayer 掛(只有私訊)。
 */
export function openDm(peer: string): void {
  useChatStore.getState().openDm(peer)
}

let _busy = false
async function guard<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (_busy) return undefined
  _busy = true
  try {
    return await fn()
  } catch {
    toast('連線不穩,請再試一次')
    return undefined
  } finally {
    _busy = false
  }
}

/** 加好友(資訊卡、最近對手)。 */
export async function addFriend(to: string): Promise<void> {
  const me = currentMe()
  if (!me) return void useAppStore.getState().requestLogin()
  await guard(async () => {
    const res = await sendFriendRequest(me, to)
    if (res === 'sent' || res === 'became-friends') sfx.success()
    // iPhone 在 Safari 加好友(LINE 連結開出來的):提醒之後用主畫面的 App 玩,不用一直用 Safari
    const iosTab = isIOS() && !isStandalone() ? ',之後從主畫面的七手撲克開就看得到' : ''
    if (res === 'self-full') return showFull()
    toast(
      res === 'sent' ? `已送出好友申請${iosTab}`
        : res === 'became-friends' ? `你們成為好友了!${iosTab.replace(/^,/, '')}`
          : res === 'already-friend' ? '你們已經是好友了'
            : res === 'already-sent' ? '已經送出過了,等對方回覆'
              : res === 'peer-full' ? '對方好友已滿'
                : '找不到這個玩家',
    )
  })
}

/** 同意申請(N1:這一刻檢核雙方名額)。 */
export async function acceptFriend(from: string): Promise<void> {
  const me = currentMe()
  if (!me) return
  await guard(async () => {
    const res = await acceptFriendRequest(me, from)
    if (res === 'ok') sfx.success()
    if (res === 'self-full') return showFull()
    toast(
      res === 'ok' ? '你們成為好友了!'
        : res === 'peer-full' ? '對方好友已滿'
          : '這筆申請已經過期了',
    )
  })
}

/** 拒絕申請(對方不會收到通知)。 */
export async function declineFriend(from: string): Promise<void> {
  const me = currentMe()
  if (!me) return
  await guard(() => declineFriendRequest(me.uid, from))
}

/** 刪除好友(呼叫前畫面已經跳過確認視窗)。 */
export async function unfriend(other: string): Promise<void> {
  const me = currentMe()
  if (!me) return
  await guard(async () => {
    await removeFriend(me.uid, other)
    toast('已刪除好友')
  })
}

/**
 * 好友列按「邀請對戰」前的檢查(E5):對方暫離 / 離線又收不到手機通知 → 回 'warn',
 * 畫面先跳「可能收不到」確認;不用提醒回 'go'。
 */
export async function inviteCheck(to: string, status: FriendStatus): Promise<'go' | 'warn'> {
  if (status !== 'away' && status !== 'offline') return 'go'
  const reachable = await fetchPushReachable(to, 'invite')
  return inviteNeedsWarn(status, reachable) ? 'warn' : 'go'
}

/** 確定要邀 → 關好友畫面,主畫面打開「邀請 X 對戰」的建房選單(D5)。 */
export function beginInvite(t: InviteTarget): void {
  const fs = useFriendStore.getState()
  fs.closeScreen()
  useFriendStore.setState({ inviteTarget: t })
}

/** 分享連結:?addfriend=代碼 */
export function addFriendLink(code: string): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}?addfriend=${code}`
}

/** 用 LINE 分享好友代碼(手機開 LINE App;電腦開 LINE 網頁分享)。 */
export function shareCodeToLine(code: string): void {
  const text = `來七手撲克加我好友!好友代碼:${code}\n${addFriendLink(code)}`
  window.open(`https://line.me/R/msg/text/?${encodeURIComponent(text)}`, '_blank', 'noopener')
}
