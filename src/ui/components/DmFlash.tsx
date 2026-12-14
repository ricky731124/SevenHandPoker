import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { portalRoot } from '../../platform/canvas'
import { useFriendStore, type DmFlash } from '../../state/friendStore'
import { useAppStore } from '../../state/appStore'
import { useNetStore } from '../../state/netStore'
import { DM_FLASH_MS } from '../../game/dmLogic'
import type { DanmakuMsg } from '../../net/spectate'
import { openDm } from '../friendActions'
import { sfx } from '../../audio/sfx'
import './DmChat.css'

/**
 * 看著畫面時收到私訊 → 跳一條黑底白字(FRIENDS-SPEC §8.4)。
 * - 主畫面與其他非對局畫面(好友、個人化、商城、排行榜、等房):聊天室縮合框正上方,一次一條、停 4 秒、
 *   多則依序;點了打開那段對話。
 * - 對局中 / 觀戰 / 看回放:改進右邊彈幕區(useDmGameFeed),只能看、點了沒反應,彈幕關掉也照跳。
 * 兩邊都只顯示「掛上之後」才來的,不會補跳舊的。
 */

/** 新來的小條(掛上之後才來的);用 id 記看過哪些 */
function useNewFlashes(onNew: (f: DmFlash[]) => void): void {
  const seen = useRef<Set<string> | null>(null)
  const cb = useRef(onNew)
  cb.current = onNew
  useEffect(() => {
    seen.current = new Set(useFriendStore.getState().dmFlashes.map((f) => f.id))
    return useFriendStore.subscribe((s) => {
      const fresh = s.dmFlashes.filter((f) => !seen.current!.has(f.id))
      if (!fresh.length) return
      for (const f of fresh) seen.current!.add(f.id)
      cb.current(fresh)
    })
  }, [])
}

/** 主畫面等非對局畫面:聊天框上方的黑底小條 */
export function DmFlashCorner() {
  const [queue, setQueue] = useState<DmFlash[]>([])
  const screen = useAppStore((s) => s.screen)
  const spectate = useAppStore((s) => s.spectateCode)
  const replay = useAppStore((s) => s.replayData)
  const netPhase = useNetStore((s) => s.phase)
  const gameLayers = useFriendStore((s) => s.dmGameLayers)
  // 對局 / 觀戰 / 回放 / 新手教學不在這裡跳(對局改在彈幕區);等房(還沒連上對手)照跳
  const waitRoom = screen === 'game' && (netPhase === 'waiting' || netPhase === 'connecting')
  const allowed = gameLayers === 0 && !spectate && !replay && screen !== 'tutorial' && (screen !== 'game' || waitRoom)
  const allowedRef = useRef(allowed)
  allowedRef.current = allowed

  useNewFlashes((fresh) => {
    if (!allowedRef.current) return // 不在可以跳的畫面:不補跳(紅點還在)
    setQueue((q) => [...q, ...fresh].slice(-10))
  })
  useEffect(() => { if (!allowed) setQueue([]) }, [allowed])

  const cur = queue[0]
  useEffect(() => {
    if (!cur) return
    const t = setTimeout(() => setQueue((q) => q.slice(1)), DM_FLASH_MS)
    return () => clearTimeout(t)
  }, [cur])

  const click = () => {
    if (!cur) return
    sfx.click()
    setQueue([])
    openDm(cur.from)
  }

  // 進場用 CSS 動畫、離場直接拿掉(不用 framer 的 exit:動畫被節流時舊的那條會卡在畫面上,同 Modal 的做法)
  if (!cur || !allowed) return null
  return createPortal(
    <button key={cur.id} type="button" className="dm-flash" onClick={click}>
      <b>{cur.name}:</b>{cur.text}
    </button>,
    portalRoot(),
  )
}

/**
 * 對局畫面:把新來的私訊變成彈幕區的一行(DanmakuLayer 的 dm 樣式,停 4 秒)。
 * 掛著的時候主畫面那條不跳(dmGameLayers 計數)。
 */
export function useDmGameFeed(): DanmakuMsg[] {
  const [feed, setFeed] = useState<DanmakuMsg[]>([])
  useEffect(() => {
    useFriendStore.setState((s) => ({ dmGameLayers: s.dmGameLayers + 1 }))
    return () => useFriendStore.setState((s) => ({ dmGameLayers: Math.max(0, s.dmGameLayers - 1) }))
  }, [])
  useNewFlashes((fresh) => {
    setFeed((f) => [...f, ...fresh.map((x) => ({ id: `dm_${x.id}`, by: x.name, text: x.text, dm: true, ...(x.s ? { sticker: x.s } : null) }))].slice(-20))
  })
  return feed
}

/** 合併彈幕串 + 私訊串(都只往後加,DanmakuLayer 用 id 認新的) */
export function useMergedFeed(a: DanmakuMsg[], b: DanmakuMsg[]): DanmakuMsg[] {
  return useMemo(() => (b.length ? [...a, ...b] : a), [a, b])
}
