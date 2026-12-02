import type { PlayerId } from '../../game/state'
import { useGameStore } from '../../state/gameStore'
import { useNetStore } from '../../state/netStore'
import { usePlatformStore, showcaseOf } from '../../state/platformStore'
import { useCampaignStore } from '../../state/campaignStore'
import { BOT_BY_ID } from '../../game/bots'
import { AVATARS } from '../components/PlayerAvatar'

/**
 * Resolve the display identity (name + avatar) of both seats. See
 * docs/PLATFORM-SPEC.md §4 and the in-game avatar rules:
 * - registered player → their username + equipped avatar
 * - guest → "guest" + role default (host=cat / guest=bird)
 * - AI opponent → 電腦 + bird
 * Opponent identity in online play comes from the synced room player metadata.
 */
export interface Seat {
  name: string
  avatarId: string
  /** 展示中的成就(最多 3 個,對戰開場顯示在名字下面)。沒有就不顯示。 */
  ach?: { id: string; tier: number }[]
}

const roleDefaultAvatar = (pid: PlayerId) => (pid === 'p1' ? 'cat' : 'bird')

export default function useSeats(): { p1: Seat; p2: Seat } {
  const spectate = useGameStore((s) => s.spectate)
  const me = useGameStore((s) => s.me)
  const online = useGameStore((s) => s.online)
  const casualFoe = useGameStore((s) => s.casualFoe)
  const displayName = usePlatformStore((s) => s.displayName)
  const profile = usePlatformStore((s) => s.profile)
  const room = useNetStore((s) => s.room)
  const campStage = useCampaignStore((s) => s.stage)

  // 觀戰(§4.3):雙方身分由 spectate 直接給(上=p1 廣播端 / 下=p2 對手)。
  if (spectate) return { p1: spectate.p1, p2: spectate.p2 }

  const foePid: PlayerId = me === 'p1' ? 'p2' : 'p1'

  const selfAch = showcaseOf(profile)
  const selfSeat: Seat = displayName
    ? { name: displayName, avatarId: profile?.equipped?.avatar || 'cat', ach: selfAch }
    : { name: 'guest', avatarId: roleDefaultAvatar(me), ach: selfAch }

  let foeSeat: Seat
  if (!online) {
    // campaign boss: the CHARACTER name (= avatar name, e.g. 鳥鳥 / 英短貓 /
    // 北極熊), NOT the stage name (哪裡來的鎹鴉? …). Portrait = the stage's bossAvatar.
    if (campStage) {
      const av = AVATARS.find((a) => a.id === campStage.bossAvatar)
      foeSeat = { name: av?.name ?? campStage.name, avatarId: campStage.bossAvatar }
    } else if (casualFoe) {
      // 自由匹配 bot dressed as a matched player (fake name + a boss portrait).
      // 展示徽章用 persona 的門面資料(跟名片一致)。
      const persona = casualFoe.botId ? BOT_BY_ID[casualFoe.botId] : undefined
      foeSeat = { name: casualFoe.name, avatarId: casualFoe.avatarId, ach: persona?.achievements }
    } else {
      foeSeat = { name: '電腦', avatarId: 'bird' } // single-player AI
    }
  } else {
    const foeRole = online.role === 'host' ? 'guest' : 'host'
    const meta = room?.players?.[foeRole]
    foeSeat = {
      name: meta?.name || 'guest',
      avatarId: meta?.avatarId || roleDefaultAvatar(foePid),
      ach: Array.isArray(meta?.ach) ? meta.ach : undefined, // 舊版 client 不寫這欄 → 不顯示
    }
  }

  return me === 'p1' ? { p1: selfSeat, p2: foeSeat } : { p1: foeSeat, p2: selfSeat }
}
