import { useEffect, useMemo, useRef, useState } from 'react'
import { usePlatformStore, earnedTiers, claimsOf } from '../../state/platformStore'
import { useToastStore } from '../../state/toastStore'
import { useAppStore } from '../../state/appStore'
import { computeDots, seenAchPatch } from '../../state/dots'
import { achStatsOf } from '../../state/achStats'
import Badge from '../components/Badge'
import Modal from '../components/Modal'
import {
  ACHIEVEMENTS,
  ACH_CATEGORIES,
  ACH_MAX_POINTS,
  SHOWCASE_MAX,
  TIER_NAME_ZH,
  maxTier,
  metricValues,
  showcaseIds,
  tierReward,
  type AchCategory,
  type AchFamily,
  type AchTier,
} from '../../game/achievements'
import { sfx } from '../../audio/sfx'
import './AchievementsTab.css'

/**
 * 成就頁(2026-12 改版,docs/ACHIEVEMENTS-SPEC.md §2):
 *  - 上方凍結列:已解鎖分數 x / y、展示中 3 格、全部領取。
 *  - 分類頁籤(沒有成就的分類不顯示)。
 *  - 一列 3 張橫式卡片:徽章(最高階)+ 名字 + 階數小圓點 / 簡易描述 / 進度 + 領取。
 *  - 點卡片 → 詳情彈窗:完整說明、每一階門檻 + 達成日期 + 獎勵、設為展示、領取。
 *  - 展示選「成就」,自動顯示最高階。
 */

/** 階數小圓點的顏色(未達成 = 空心) */
const PIP: Record<number, string> = { 1: '#c67b3e', 2: '#aeb6bf', 3: '#e0ad1f', 4: '#4fb89b', 5: '#3f9fe0' }
const HIDDEN_PIP = '#8a6ad0'

type Cat = 'all' | AchCategory

function fmtDate(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`
}

/** 卡片上的進度字:259/300 → 白金;滿階 = 全數達成;隱藏未解 = ？？？ */
function progressText(fam: AchFamily, tier: number, value: number): string {
  if (fam.hidden && tier < 1) return '？？？'
  if (tier >= maxTier(fam)) return '全數達成'
  const next = fam.thresholds[tier]
  return `${Math.min(value, next)}/${next} → ${fam.hidden ? '達成' : TIER_NAME_ZH[tier + 1]}`
}

function Pips({ fam, tier }: { fam: AchFamily; tier: number }) {
  if (fam.hidden) return <span className="ach-pip" style={{ background: tier >= 1 ? HIDDEN_PIP : undefined }} />
  return (
    <span className="ach-pips" aria-label={`${tier} / ${maxTier(fam)} 階`}>
      {fam.thresholds.map((_, i) => (
        <span key={i} className="ach-pip" style={{ background: tier > i ? PIP[i + 1] : undefined }} />
      ))}
    </span>
  )
}

export default function AchievementsTab() {
  const profile = usePlatformStore((s) => s.profile)
  const uid = usePlatformStore((s) => s.uid)
  const saveAchievements = usePlatformStore((s) => s.saveAchievements)
  const claimAchievements = usePlatformStore((s) => s.claimAchievements)
  const registered = !!uid && !!profile && !profile.isAnonymous

  // stats + 主線大關數 / 付費貼圖 / 累計鑽石(由 profile 現況算)
  const values = useMemo(() => metricValues(profile ? achStatsOf(profile) : {}), [profile])
  const tiers = useMemo(() => (profile ? earnedTiers(profile) : {}), [profile])
  const claims = useMemo(() => claimsOf(profile), [profile])
  const claimById = useMemo(() => new Map(claims.map((c) => [c.id, c])), [claims])
  const claimTotal = claims.reduce((n, c) => n + c.amount, 0)
  const points = ACHIEVEMENTS.reduce((n, f) => n + Math.min(maxTier(f), tiers[f.id] ?? 0), 0)

  const cats = ACH_CATEGORIES.filter((c) => ACHIEVEMENTS.some((f) => f.category === c.id))
  const [cat, setCat] = useState<Cat>('all')

  // 訪客紅點 = 有新成就沒看過。一進成就頁就記為看過(主畫面 / 頁籤紅點消失),
  // 但這次停留中分類頁籤的紅點照樣顯示,點進該分類才消失。
  const [guestNew, setGuestNew] = useState<string[]>(() => (registered ? [] : computeDots(profile).achNew))
  useEffect(() => {
    const p = usePlatformStore.getState().profile
    if (p && p.isAnonymous && computeDots(p).achNew.length) usePlatformStore.getState().markSeen(seenAchPatch(p))
  }, [profile])
  // 排序:原本順序,但「已完成」(滿階且沒有可領的)移到後面 → 還沒解完的永遠在前面。
  const done = (f: AchFamily) => (tiers[f.id] ?? 0) >= maxTier(f) && !claimById.has(f.id)
  const inCat = cat === 'all' ? ACHIEVEMENTS : ACHIEVEMENTS.filter((f) => f.category === cat)
  const list = [...inCat.filter((f) => !done(f)), ...inCat.filter(done)]

  // 訪客:按「註冊領」→ 註冊提示(Google / 遊戲帳號);註冊成功或取消都回到成就頁。
  const askRegister = () => {
    sfx.click()
    setOpenId(null)
    useAppStore.getState().askUpgrade({
      msg: `註冊後就能領取成就獎勵 ${claimTotal} 💎，目前的成就與戰績都會保留。建議用 Google 登入，免記帳密。`,
      returnTab: 'achievements',
    })
  }

  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // 展示中(成就 id)。舊資料的 `${famId}:${tier}` 自動轉成 famId、去重。
  const equipped = profile?.equipped.achievements ?? []
  const [sel, setSel] = useState<string[]>(() => showcaseIds(equipped))
  const inited = useRef(equipped.length > 0)
  useEffect(() => {
    if (!inited.current && equipped.length) {
      setSel(showcaseIds(equipped))
      inited.current = true
    }
  }, [equipped])

  const toggleShow = (id: string) => {
    if ((tiers[id] ?? 0) < 1) return
    let next: string[]
    if (sel.includes(id)) next = sel.filter((x) => x !== id)
    else if (sel.length >= SHOWCASE_MAX) {
      useToastStore.getState().show(`最多展示 ${SHOWCASE_MAX} 個成就，先取消一個`)
      return
    } else next = [...sel, id]
    sfx.click()
    setSel(next)
    void saveAchievements(next)
    useToastStore.getState().show(sel.includes(id) ? '已取消展示' : '已設為展示')
    setOpenId(null)
  }

  const claim = async (ids?: string[]) => {
    if (busy) return
    setBusy(true)
    try {
      await claimAchievements(ids)
    } finally {
      setBusy(false)
    }
  }

  const openFam = openId ? ACHIEVEMENTS.find((f) => f.id === openId) : undefined

  return (
    <div className="ach-page">
      {/* 凍結列:左 = 已解鎖分數;右 = 全部領取 + 展示中(展示中固定在最右,領取鈕出現/消失不會推動它) */}
      <div className="ach-head">
        <span className="ach-head__score">
          已解鎖：{points} / {ACH_MAX_POINTS}
        </span>
        {claimTotal > 0 &&
          (registered ? (
            <button className="ach-claimall" disabled={busy} onClick={() => void claim()}>
              全部領取 +{claimTotal} 💎
            </button>
          ) : (
            <button className="ach-claimall ach-claimall--guest" onClick={askRegister}>
              註冊領取 +{claimTotal} 💎
            </button>
          ))}
        <span className="ach-head__show">
          <span className="ach-head__label">
            展示中（{sel.length}/{SHOWCASE_MAX}）：
          </span>
          {Array.from({ length: SHOWCASE_MAX }, (_, i) => {
            const id = sel[i]
            const fam = id ? ACHIEVEMENTS.find((f) => f.id === id) : undefined
            if (!fam) return <span key={i} className="ach-head__slot" />
            return (
              <button key={i} className="ach-head__badge" title={fam.name} onClick={() => { sfx.click(); setOpenId(fam.id) }}>
                <Badge icon={fam.icon} tier={(tiers[fam.id] ?? 1) as AchTier} hidden={!!fam.hidden} size={32} />
              </button>
            )
          })}
        </span>
      </div>

      {/* 分類頁籤 */}
      <div className="ach-cats">
        {[{ id: 'all' as Cat, label: '全部' }, ...cats].map((c) => {
          const catOf = (id: string) => ACHIEVEMENTS.find((f) => f.id === id)?.category
          const dot =
            c.id === 'all'
              ? false
              : registered
                ? claims.some((x) => catOf(x.id) === c.id)
                : guestNew.some((id) => catOf(id) === c.id)
          return (
            <button
              key={c.id}
              className={`ach-cat${cat === c.id ? ' ach-cat--on' : ''}`}
              onClick={() => {
                sfx.click()
                setCat(c.id)
                if (!registered) setGuestNew((g) => g.filter((id) => catOf(id) !== c.id))
              }}
            >
              {c.label}
              {dot && <span className="ach-cat__dot" aria-label={registered ? '有獎勵可領' : '有新成就'} />}
            </button>
          )
        })}
      </div>

      {/* 卡片 */}
      <div className="ach-grid">
        {list.map((fam) => {
          const tier = tiers[fam.id] ?? 0
          const value = values[fam.metric] ?? 0
          const pending = claimById.get(fam.id)
          const secret = !!fam.hidden && tier < 1
          return (
            <div
              key={fam.id}
              className={`ach-card${tier < 1 ? ' ach-card--locked' : ''}${sel.includes(fam.id) ? ' ach-card--shown' : ''}`}
              role="button"
              tabIndex={0}
              onClick={() => {
                sfx.click()
                setOpenId(fam.id)
              }}
            >
              <Badge icon={fam.icon} tier={(tier || 1) as AchTier} locked={tier < 1} hidden={!!fam.hidden} size={46} />
              <div className="ach-card__body">
                <div className="ach-card__top">
                  <span className="ach-card__name">{secret ? '？？？' : fam.name}</span>
                  <Pips fam={fam} tier={tier} />
                </div>
                <div className="ach-card__short">{secret ? fam.hidden!.hint : fam.short}</div>
                <div className="ach-card__foot">
                  <span className="ach-card__prog">{progressText(fam, tier, value)}</span>
                  {pending &&
                    (registered ? (
                      <button
                        className="ach-card__claim"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation()
                          void claim([fam.id])
                        }}
                      >
                        領取 +{pending.amount}💎
                      </button>
                    ) : (
                      <button
                        className="ach-card__claim ach-card__claim--guest"
                        onClick={(e) => {
                          e.stopPropagation()
                          askRegister()
                        }}
                      >
                        註冊領 +{pending.amount}💎
                      </button>
                    ))}
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {openFam && (
        <AchDetail
          fam={openFam}
          tier={tiers[openFam.id] ?? 0}
          value={values[openFam.metric] ?? 0}
          dates={profile?.achAt?.[openFam.id] ?? {}}
          claimed={profile?.achClaimed?.[openFam.id] ?? 0}
          pending={claimById.get(openFam.id)?.amount ?? 0}
          registered={registered}
          shown={sel.includes(openFam.id)}
          busy={busy}
          onToggleShow={() => toggleShow(openFam.id)}
          onClaim={() => void claim([openFam.id])}
          onRegister={askRegister}
          onClose={() => setOpenId(null)}
        />
      )}
    </div>
  )
}

/** 目前數值的說法(依算法) */
function valueLabel(fam: AchFamily, value: number): string {
  switch (fam.kind) {
    case 'best':
      return `單場最高：${value}`
    case 'streak':
      return `最高紀錄：${value}`
    default:
      return `目前：${value}`
  }
}

function AchDetail({
  fam,
  tier,
  value,
  dates,
  claimed,
  pending,
  registered,
  shown,
  busy,
  onToggleShow,
  onClaim,
  onRegister,
  onClose,
}: {
  fam: AchFamily
  tier: number
  value: number
  dates: Record<string, number>
  claimed: number
  pending: number
  registered: boolean
  shown: boolean
  busy: boolean
  onToggleShow: () => void
  onClaim: () => void
  onRegister: () => void
  onClose: () => void
}) {
  const secret = !!fam.hidden && tier < 1
  const catLabel = ACH_CATEGORIES.find((c) => c.id === fam.category)?.label ?? ''
  return (
    <Modal open onClose={onClose} onBack={onClose} title={secret ? '？？？' : fam.name} width={520} panelClass="ach-detail">
      <div className="ach-detail__head">
        <Badge icon={fam.icon} tier={(tier || 1) as AchTier} locked={tier < 1} hidden={!!fam.hidden} size={76} />
        <div className="ach-detail__intro">
          <div className="ach-detail__cat">
            {catLabel}
            {fam.hidden ? ' · 隱藏成就' : ''}
          </div>
          <div className="ach-detail__text">{secret ? `達成條件保密。提示：${fam.hidden!.hint}` : fam.detail}</div>
          {!secret && <div className="ach-detail__value">{valueLabel(fam, value)}</div>}
        </div>
      </div>

      <div className="ach-detail__tiers">
        {fam.thresholds.slice(0, maxTier(fam)).map((th, i) => {
          const t = i + 1
          const got = tier >= t
          const at = dates[String(t)]
          return (
            <div key={t} className={`ach-tier${got ? ' ach-tier--got' : ''}`}>
              <span className="ach-pip" style={{ background: got ? (fam.hidden ? HIDDEN_PIP : PIP[t]) : undefined }} />
              <span className="ach-tier__name">{fam.hidden ? '達成' : TIER_NAME_ZH[t]}</span>
              <span className="ach-tier__desc">{secret ? '？？？' : fam.desc(th)}</span>
              <span className="ach-tier__state">{got ? (at ? `${fmtDate(at)} 達成` : '早期達成') : secret ? '' : `${Math.min(value, th)} / ${th}`}</span>
              <span className={`ach-tier__reward${claimed >= t ? ' ach-tier__reward--done' : ''}`}>
                {claimed >= t ? '已領' : `+${tierReward(fam, t)}💎`}
              </span>
            </div>
          )
        })}
      </div>

      <div className="ach-detail__actions">
        <button className="ach-btn" disabled={tier < 1} onClick={onToggleShow}>
          {shown ? '取消展示' : tier < 1 ? '達成後可展示' : '設為展示'}
        </button>
        {pending > 0 &&
          (registered ? (
            <button className="ach-btn ach-btn--gold" disabled={busy} onClick={onClaim}>
              領取 +{pending} 💎
            </button>
          ) : (
            <button className="ach-btn ach-btn--guest" onClick={onRegister}>
              註冊領取 +{pending} 💎
            </button>
          ))}
      </div>
    </Modal>
  )
}
