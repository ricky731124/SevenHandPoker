import { useEffect, useState } from 'react'
import { fetchCard, fetchIsOnline, type PlayerCard } from '../../platform/cards'
import { isBotId, fetchBotCard } from '../../net/bots'
import { getSpecialCard, type SpecialCardId } from '../../game/specialCards'
import { getAchievement, type AchTier } from '../../game/achievements'
import Modal from './Modal'
import PlayerAvatar from './PlayerAvatar'
import SpecialCard from './SpecialCard'
import Badge from './Badge'
import FriendCardActions from './FriendCardActions'
import { useFriendStore } from '../../state/friendStore'
import { fetchH2h, fetchH2hLog, type H2h, type H2hLogRow } from '../../net/h2h'
import { LIMITED_INFO } from '../../game/limited'
import { sfx } from '../../audio/sfx'
import './PlayerInfoCard.css'
import '../screens/FriendScreen.css'

/** Fallback identity when the player has no public card yet (e.g. a guest foe): we
 *  still show name/avatar/deck from what we already know, just no stats. */
export interface CardFallback {
  name?: string
  avatarId?: string
  loadout?: string[]
}

function fmtLastOnline(ms: number): string {
  if (!ms) return '—'
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

const rate = (games: number, wins: number) => (games > 0 ? `${Math.round((wins / games) * 100)}%` : '—')

/**
 * 玩家資訊卡 (#5) — a read-only popup shown when tapping a player (排行榜點列 /
 * 遊戲中對手頭像 / 未來找好友). Reads the public `cards/{uid}` + presence.
 */
export default function PlayerInfoCard({
  uid,
  fallback,
  onClose,
  inMatch = false,
}: {
  uid: string | null
  fallback?: CardFallback
  onClose: () => void
  /** 對局中點對手頭像開的 → 不顯示邀戰 / 私訊 */
  inMatch?: boolean
}) {
  const [card, setCard] = useState<PlayerCard | null>(null)
  const [online, setOnline] = useState(false)
  const [loading, setLoading] = useState(true)
  // 好友間戰績(§8.3):我(已註冊)看別人的卡 → 「對戰紀錄 3 勝 2 敗 ›」,沒交手過不顯示
  const myUid = useFriendStore((s) => s.uid)
  const isFriend = useFriendStore((s) => !!uid && uid !== s.uid && !!s.friends[uid])
  const [h2h, setH2h] = useState<H2h | null>(null)
  const [logOpen, setLogOpen] = useState(false)
  useEffect(() => {
    setH2h(null)
    if (!uid || !myUid || uid === myUid) return
    let alive = true
    void fetchH2h(myUid, uid).then((v) => { if (alive) setH2h(v) }).catch(() => {})
    return () => { alive = false }
  }, [uid, myUid])

  useEffect(() => {
    if (!uid) {
      setLoading(false)
      return
    }
    let alive = true
    setLoading(true)
    if (isBotId(uid)) {
      // 固定人機:讀 bots/{botId}(戰績+假的牌組/成就展示),永遠顯示線上。
      void fetchBotCard(uid).then((c) => {
        if (!alive) return
        setCard(c as PlayerCard | null)
        setOnline(true)
        setLoading(false)
      })
    } else {
      void Promise.all([fetchCard(uid), fetchIsOnline(uid)]).then(([c, on]) => {
        if (!alive) return
        setCard(c)
        setOnline(on)
        setLoading(false)
      })
    }
    return () => {
      alive = false
    }
  }, [uid])

  // "populated" = the card has its profile fields written (not just presence's
  // lastOnline). Until then, fall back to the caller's known name/avatar/deck.
  const populated = !!card?.displayName
  const name = card?.displayName || fallback?.name || '玩家'
  const avatarId = card?.avatarId || fallback?.avatarId || 'cat'
  const loadout = (populated ? card!.loadout : fallback?.loadout ?? []) as SpecialCardId[]
  const achievements = populated ? card!.achievements ?? [] : []
  const pvp = card?.pvp ?? { games: 0, wins: 0, streak: 0, bestStreak: 0 }
  const solo = card?.solo ?? { games: 0, wins: 0 }
  const hasStats = populated

  return (
    <Modal open onClose={onClose} onBack={onClose} title="玩家資訊" width={480} panelClass="modal__panel--pic">
      {loading ? (
        <p className="pz-hint">載入中…</p>
      ) : (
        <div className="pic">
          <div className="pic__head">
            <PlayerAvatar avatarId={avatarId} size={72} />
            <div className="pic__id">
              <div className="pic__name-row">
                <span className="pic__name">{name}</span>
                {isFriend && <span className="pic__ftag">好友</span>}
              </div>
              <div className={`pic__online${online ? ' pic__online--on' : ''}`}>
                {online ? '● 線上' : `上次上線：${fmtLastOnline(card?.lastOnline ?? 0)}`}
              </div>
              {/* 12-14 定案:同一行改醒目膠囊(不多拉一行),點進去看近 10 場 */}
              {h2h && (
                <button type="button" className="pic__h2h" onClick={() => { sfx.click(); setLogOpen(true) }}>
                  對戰紀錄　<b>{h2h.w}</b> 勝 <b>{h2h.l}</b> 敗 <i>›</i>
                </button>
              )}
            </div>
            {/* 好友按鈕(FRIENDS-SPEC §2.3) */}
            <FriendCardActions uid={uid} name={name} onClose={onClose} inMatch={inMatch} />
          </div>

          <div className="pic__decks">
            <div className="pic__deck">
              <div className="pic__label">預設牌組：</div>
              <div className="pic__cards">
                {loadout.length > 0 ? (
                  loadout.map((id) => {
                    const def = getSpecialCard(id)
                    return def ? <SpecialCard key={id} card={def} w={58} interactive={false} /> : null
                  })
                ) : (
                  <span className="pic__muted">無</span>
                )}
              </div>
            </div>

            <div className="pic__deck">
              <div className="pic__label">成就展示：</div>
              <div className="pic__cards">
                {achievements.length > 0 ? (
                  achievements.map((a, i) => {
                    const fam = getAchievement(a.id)
                    return fam ? <Badge key={`${a.id}:${a.tier}:${i}`} icon={fam.icon} tier={a.tier as AchTier} hidden={!!fam.hidden} size={52} /> : null
                  })
                ) : (
                  <span className="pic__muted">無</span>
                )}
              </div>
            </div>
          </div>

          <div className="pic__stats">
            <div className="pic__stat">
              <div className="pic__stat-title">真人對戰</div>
              {hasStats ? (
                <>
                  <div className="pic__stat-row">
                    <span>場次 {pvp.games}</span>
                    <span>勝 {pvp.wins}</span>
                    <span>勝率 {rate(pvp.games, pvp.wins)}</span>
                  </div>
                  <div className="pic__stat-sub">目前連勝 {pvp.streak}　最高連勝 {pvp.bestStreak}</div>
                </>
              ) : (
                <div className="pic__muted">—</div>
              )}
            </div>
            <div className="pic__stat">
              <div className="pic__stat-title">電腦（含主線）</div>
              {hasStats ? (
                <div className="pic__stat-row">
                  <span>場次 {solo.games}</span>
                  <span>勝 {solo.wins}</span>
                  <span>勝率 {rate(solo.games, solo.wins)}</span>
                </div>
              ) : (
                <div className="pic__muted">—</div>
              )}
            </div>
          </div>
        </div>
      )}
      {logOpen && uid && myUid && <H2hLogModal me={myUid} foe={uid} onClose={() => setLogOpen(false)} />}
    </Modal>
  )
}

const ROOM_TEXT = { quick: '快速配對', friend: '朋友房' } as const

function fmtLogTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 點「對戰紀錄」→ 近 10 場(新的在上):時間、房型(限定房寫玩法)、勝 / 敗、(中離) */
function H2hLogModal({ me, foe, onClose }: { me: string; foe: string; onClose: () => void }) {
  const [rows, setRows] = useState<H2hLogRow[] | null>(null)
  useEffect(() => {
    let alive = true
    void fetchH2hLog(me, foe).then((r) => { if (alive) setRows(r) }).catch(() => { if (alive) setRows([]) })
    return () => { alive = false }
  }, [me, foe])
  return (
    <Modal open onClose={onClose} onBack={onClose} title="近10場" width={380}>
      {rows === null ? (
        <p className="pz-hint">載入中…</p>
      ) : rows.length === 0 ? (
        <p className="pz-hint">這裡會記之後的每一場，打完一場再回來看</p>
      ) : (
        <ol className="pic-log">
          {rows.map((r) => (
            <li key={r.t} className="pic-log__row">
              <span className="pic-log__time">{fmtLogTime(r.t)}</span>
              <span className="pic-log__room">{r.m ? LIMITED_INFO[r.m]?.name ?? '限定房' : ROOM_TEXT[r.k] ?? '對戰'}</span>
              <span className={`pic-log__res${r.w ? ' pic-log__res--w' : ''}`}>
                {r.w ? '勝' : '敗'}
                {r.q ? <small>（中離）</small> : null}
              </span>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  )
}
