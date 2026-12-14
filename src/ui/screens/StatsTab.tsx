import { useEffect, useState } from 'react'
import { usePlatformStore } from '../../state/platformStore'
import { useFriendStore } from '../../state/friendStore'
import { fetchRivals, type H2h } from '../../net/h2h'
import { fetchCard } from '../../platform/cards'
import { isBotId, fetchBotCard } from '../../net/bots'
import { LIMITED_INFO, LIMITED_MODES, limStatKey } from '../../game/limited'
import { avatarSrc } from '../components/PlayerAvatar'
import { sfx } from '../../audio/sfx'
import './StatsTab.css'

/**
 * 個人化 → 戰績頁(12-14 使用者定案):2×2 四格一樣大。
 *   左上 真人對戰、右上 電腦(兩格排法照舊:標題列右邊目前 / 最高連勝,下面三個大格子;整格等比縮)
 *   左下 限定房(四種玩法 場次 / 勝 / 勝率)、右下 你的宿敵(交手最多前 3 位,含快速配對碰到的對手;點了開資訊卡)
 * 限定房、宿敵從這版上線才開始記。字級用格子寬度(cqw)等比縮,格子大小由 grid 決定。
 */

const pct = (games: number, wins: number) => (games > 0 ? `${Math.round((100 * wins) / games)}%` : '—')

export default function StatsTab({ stats }: { stats: Record<string, number> }) {
  return (
    <>
      <p className="pz-hint pz-hint--left">真人對戰與電腦對戰分開統計（打電腦不計入部份排行榜相關成就）。</p>
      <div className="st-grid">
        <StatBlock title="真人對戰" games={stats.pvpGames ?? 0} wins={stats.pvpWins ?? 0} cur={stats.pvpStreak ?? 0} best={stats.pvpBestStreak ?? 0} />
        <StatBlock title="電腦(含主線)"games={stats.soloGames ?? 0} wins={stats.soloWins ?? 0} cur={stats.soloStreak ?? 0} best={stats.soloBestStreak ?? 0} />
        <LimitedBlock stats={stats} />
        <RivalBlock />
      </div>
    </>
  )
}

function StatBlock({ title, games, wins, cur, best }: { title: string; games: number; wins: number; cur: number; best: number }) {
  return (
    <div className="st-box">
      <div className="st-in">
        <div className="st-titlerow">
          <div className="st-title">{title}</div>
          <div className="st-streaks">
            <span className="st-mini"><span>目前連勝：</span><b>{cur}</b></span>
            <span className="st-mini"><span>最高連勝：</span><b>{best}</b></span>
          </div>
        </div>
        <div className="st-cells">
          <Cell label="場次" value={games} />
          <Cell label="勝" value={wins} />
          <Cell label="勝率" value={games > 0 ? pct(games, wins) : '0%'} />
        </div>
      </div>
    </div>
  )
}

function Cell({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="st-cell">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  )
}

function LimitedBlock({ stats }: { stats: Record<string, number> }) {
  return (
    <div className="st-box">
      <div className="st-in">
        <div className="st-table">
          <div className="st-tr st-tr--head">
            <span className="st-title">限定房</span>
            <span>場次</span>
            <span>勝</span>
            <span>勝率</span>
          </div>
          {LIMITED_MODES.map((m) => {
            const g = stats[limStatKey(m, 'Games')] ?? 0
            const w = stats[limStatKey(m, 'Wins')] ?? 0
            return (
              <div key={m} className="st-tr">
                <span className="st-tname">{LIMITED_INFO[m].name}</span>
                <span>{g}</span>
                <span>{w}</span>
                <span>{pct(g, w)}</span>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )
}

interface RivalRow {
  id: string
  h: H2h
  name: string
  avatarId: string
}

function RivalBlock() {
  const uid = usePlatformStore((s) => s.uid)
  const foes = useFriendStore((s) => s.foes)
  const openInfo = useFriendStore((s) => s.openInfo)
  const [rows, setRows] = useState<RivalRow[] | null>(null)

  useEffect(() => {
    if (!uid) return setRows([])
    let alive = true
    void (async () => {
      const top = await fetchRivals(uid, 3) // 12/14 使用者:前 3 位就好,列放大一點
      const named = await Promise.all(
        top.map(async (r) => {
          const c = isBotId(r.id) ? await fetchBotCard(r.id).catch(() => null) : await fetchCard(r.id).catch(() => null)
          const f = foes[r.id]
          return {
            ...r,
            name: c?.displayName || f?.name || '玩家',
            avatarId: c?.avatarId || f?.avatarId || 'cat',
          }
        }),
      )
      if (alive) setRows(named)
    })().catch(() => { if (alive) setRows([]) })
    return () => { alive = false }
    // foes 只拿來補名字,不需要因為它變動重抓
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid])

  return (
    <div className="st-box">
      <div className="st-in">
        {rows === null || rows.length === 0 ? (
          <>
            <div className="st-titlerow">
              <div className="st-title">你的宿敵</div>
            </div>
            <div className="st-empty">{rows === null ? '載入中…' : '跟真人對戰後，最常遇到的對手會列在這裡'}</div>
          </>
        ) : (
          <div className="st-table">
            <div className="st-tr st-tr--head st-tr--rival">
              <span className="st-title">你的宿敵</span>
              <span>場次</span>
              <span>勝</span>
              <span>勝率</span>
            </div>
            {rows.map((r) => {
              const g = r.h.w + r.h.l
              return (
                <button
                  key={r.id}
                  type="button"
                  className="st-tr st-tr--rival st-tr--btn"
                  onClick={() => { sfx.click(); openInfo({ uid: r.id, name: r.name, avatarId: r.avatarId }) }}
                >
                  <span className="st-tname st-rival">
                    <img src={avatarSrc(r.avatarId)} alt="" decoding="async" loading="lazy" />
                    <span>{r.name}</span>
                  </span>
                  <span>{g}</span>
                  <span>{r.h.w}</span>
                  <span>{pct(g, r.h.w)}</span>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
