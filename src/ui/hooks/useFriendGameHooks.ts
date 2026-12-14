import { useEffect, useRef } from 'react'
import { useAppStore } from '../../state/appStore'
import { useGameStore } from '../../state/gameStore'
import { useNetStore } from '../../state/netStore'
import { useFriendStore } from '../../state/friendStore'
import { setPresenceBusy } from '../../net/presence'
import { recordRecentFoe } from '../../net/friends'
import { setH2hFoe } from '../../net/h2h'

/**
 * 好友系統接遊戲流程(FRIENDS-SPEC §2.2 / Q4 / E9),Game 畫面掛一次:
 * - 跟電腦練習、主線 boss(沒有觀戰的對局)→ presence 標 busy,好友看到「對戰中」、邀請鈕變灰。
 *   (真人對戰、快速配對碰到人機本來就在 liveIndex,好友看到「對戰中」+〔觀戰〕。)
 * - 發牌那一刻記最近對手:真人、快速配對的人機都記;主線 boss、跟電腦練習(沒有身分)不記。
 */
export function useFriendGameHooks(): void {
  const screen = useAppStore((s) => s.screen)
  const pending = useAppStore((s) => s.pendingGame)
  const busy = screen === 'game' && pending?.mode === 'ai' && !pending.casualBot

  useEffect(() => {
    setPresenceBusy(busy)
  }, [busy])
  useEffect(() => () => setPresenceBusy(false), [])

  const myUid = useFriendStore((s) => s.uid)
  const status = useGameStore((s) => s.status)
  const spectating = useGameStore((s) => !!s.spectate || s.replay)
  const online = useGameStore((s) => s.online)
  const casualFoe = useGameStore((s) => s.casualFoe)
  const localMatchId = useGameStore((s) => s.localMatchId)
  const room = useNetStore((s) => s.room)
  const recorded = useRef('')

  useEffect(() => {
    if (!myUid || spectating || status !== 'playing') return
    let foe: { id: string; name: string; avatarId: string } | null = null
    let matchKey = ''
    if (online) {
      const p = room?.players?.[online.role === 'host' ? 'guest' : 'host']
      if (p?.uid) foe = { id: p.uid, name: p.name || '玩家', avatarId: p.avatarId || 'cat' }
      matchKey = online.code
    } else if (casualFoe?.botId) {
      foe = { id: casualFoe.botId, name: casualFoe.name, avatarId: casualFoe.avatarId }
      matchKey = localMatchId ?? ''
    }
    if (!foe) return
    const key = `${foe.id}:${matchKey}`
    if (recorded.current === key) return
    recorded.current = key
    // 好友間戰績:這場結算時記到這個人頭上(§8.3);順便記房型 / 限定房玩法給「近10場」
    const mode = useGameStore.getState().engine?.mode
    setH2hFoe({ id: foe.id, k: online && room?.origin !== 'match' ? 'friend' : 'quick', ...(mode ? { m: mode } : {}) })
    void recordRecentFoe(myUid, foe.id, { name: foe.name, avatarId: foe.avatarId }).catch(() => {})
  }, [myUid, spectating, status, online, casualFoe, localMatchId, room])
}
