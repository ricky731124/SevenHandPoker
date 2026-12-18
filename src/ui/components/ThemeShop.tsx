import { useState } from 'react'
import Modal from './Modal'
import Button from './Button'
import Diamond from './game/Diamond'
import ThemePreview from './ThemePreview'
import { NewRibbon } from './NewBadge'
import { isNewProduct, NEW_DAYS } from '../../state/shopCatalog'
import { todayStr } from '../../platform/profile'
import { usePlatformStore } from '../../state/platformStore'
import { useThemeStore } from '../../state/themeStore'
import { useToastStore } from '../../state/toastStore'
import { useAppStore } from '../../state/appStore'
import { canStartTrial, trialActive, trialEnd, trialLeftText, TRIAL_DAYS } from '../../state/themeTrial'
import { artUrl, getTheme, PAID_THEMES, THEMES, type Theme } from '../theme/themes'
import { sfx } from '../../audio/sfx'

/**
 * 主畫面主題的入口,點卡片一律先進全螢幕預覽(ThemeOffer = ThemePreview + 底部按鈕 + 購買流程),在預覽裡才試用 / 買 / 套用:
 *   ThemeShop   商城「主畫面」頁籤(公告的〔搶先看〕也用同一套 ThemeOffer)
 *   ThemePicker 個人化設定 → 設定 →「主畫面」〔更換〕的彈窗:沒買的蓋暗,預覽裡是〔免費試用〕〔去商城〕
 * 預覽底部按鈕:
 *   買過 → 使用中 /〔套用〕
 *   試用中 →「試用中・剩 N 天」+(沒在用就〔套用〕)+〔💎250 購買〕(個人化那邊是〔去商城〕)
 *   還沒試用過 →〔免費試用 3 天〕+〔💎250 購買〕/〔去商城〕;試用過了 → 只剩購買 / 去商城
 * 卡片樣式跟貼圖格子同一套(奶油底 + 木框)。
 */

const cardBtn = (on: boolean): React.CSSProperties => ({
  position: 'relative',
  overflow: 'hidden', // NEW 緞帶
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'stretch',
  gap: 8,
  padding: 10,
  borderRadius: 14,
  border: on ? '3px solid #d8a21c' : '2px solid var(--wood-600,#8a6a3e)',
  boxShadow: on ? '0 0 0 2px rgba(216,162,28,.35)' : 'none',
  background: 'var(--parch-100,#fbf1d9)',
  cursor: 'pointer',
  textAlign: 'center',
})
const thumb: React.CSSProperties = { width: '100%', aspectRatio: '2.25 / 1', objectFit: 'cover', borderRadius: 9, display: 'block', background: '#2a2238' }
const nameStyle: React.CSSProperties = { fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 16, color: 'var(--wood-800,#4a3418)' }
const subStyle: React.CSSProperties = { fontSize: 13, fontWeight: 700, color: 'var(--wood-600,#8a6a3e)' }
const inUseTag: React.CSSProperties = { position: 'absolute', top: 14, left: 14, padding: '2px 9px', borderRadius: 999, background: '#d8a21c', color: '#fff', fontSize: 12, fontWeight: 800, fontFamily: 'var(--font-display)', boxShadow: '0 1px 3px rgba(0,0,0,.35)' }
/** 橫橢圓小鈕(同「推播通知」那列的〔設定〕) */
export const pillBtn: React.CSSProperties = { padding: '4px 16px', borderRadius: 999, border: '1.5px solid var(--wood-600,#8a6a3e)', background: 'var(--parch-100,#fbf1d9)', color: 'var(--wood-700,#6a4e2c)', fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }

function useOwns(): (t: Theme) => boolean {
  const owned = usePlatformStore((s) => s.profile?.unlocked.themes) ?? {}
  return (t) => t.price === 0 || !!owned[t.id]
}

/** 試用中的主題 → 「剩 N 天」;沒在試用 → null。tick 讓到期那一刻跟著重畫 */
function useTrialLeft(): (t: Theme) => string | null {
  const profile = usePlatformStore((s) => s.profile)
  useThemeStore((s) => s.tick)
  return (t) => (trialActive(profile, t.id) ? trialLeftText(trialEnd(profile, t.id)!) : null)
}

function applyTheme(t: Theme): void {
  sfx.success()
  void usePlatformStore.getState().equipTheme(t.id)
  useToastStore.getState().show(`主畫面換成「${t.name}」`)
}

/**
 * 主題預覽 + 底部按鈕 + 試用 / 購買流程。
 * mode 'shop':沒買的是〔💎250 購買〕(商城、公告);'picker':沒買的是〔去商城〕(個人化,onGoShop)。
 */
export function ThemeOffer({ theme, onClose, mode = 'shop', onGoShop }: { theme: Theme | null; onClose: () => void; mode?: 'shop' | 'picker'; onGoShop?: () => void }) {
  const profile = usePlatformStore((s) => s.profile)
  const diamonds = profile?.diamonds ?? 0
  const buyTheme = usePlatformStore((s) => s.buyTheme)
  const startTrial = usePlatformStore((s) => s.startThemeTrial)
  const current = useThemeStore((s) => s.id)
  const owns = useOwns()
  const trialLeft = useTrialLeft()
  const [confirm, setConfirm] = useState<Theme | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; theme: Theme; error?: string } | null>(null)

  const buy = async (t: Theme) => {
    if (busy) return
    if (diamonds < t.price) {
      sfx.error()
      setConfirm(null)
      setResult({ ok: false, theme: t, error: '鑽石不足' })
      return
    }
    setBusy(true)
    let res: { ok: boolean; error?: string }
    try {
      res = await buyTheme(t.id)
    } catch {
      res = { ok: false, error: '連線不穩,請再試一次' }
    }
    setBusy(false)
    setConfirm(null)
    if (res.ok) sfx.success()
    else sfx.error()
    setResult({ ok: res.ok, theme: t, error: res.error })
  }

  const trial = async (t: Theme) => {
    if (busy) return
    setBusy(true)
    let ok = false
    try {
      ok = await startTrial(t.id)
    } catch {
      ok = false
    }
    setBusy(false)
    if (ok) {
      sfx.success()
      useToastStore.getState().show(`開始試用「${t.name}」${TRIAL_DAYS} 天`)
      onClose()
    } else {
      sfx.error()
      useToastStore.getState().show('現在無法試用,請稍後再試')
    }
  }

  const buyBtn = (t: Theme) =>
    mode === 'picker' ? (
      <Button onClick={() => onGoShop?.()}>去商城</Button>
    ) : (
      <Button onClick={() => setConfirm(t)}>
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
          <Diamond size={18} /> {t.price} 購買
        </span>
      </Button>
    )

  const actions = (t: Theme) => {
    const inUse = current === t.id
    if (owns(t)) return inUse ? <span className="tprev__inuse">使用中</span> : <Button onClick={() => { applyTheme(t); onClose() }}>套用</Button>
    const left = trialLeft(t)
    if (left) {
      return (
        <>
          <span className="tprev__trial">試用中・{left}</span>
          {!inUse && <Button variant="secondary" onClick={() => { applyTheme(t); onClose() }}>套用</Button>}
          {buyBtn(t)}
        </>
      )
    }
    return (
      <>
        {canStartTrial(profile, t.id) && (
          <Button variant="secondary" disabled={busy} onClick={() => void trial(t)}>
            免費試用 {TRIAL_DAYS} 天
          </Button>
        )}
        {buyBtn(t)}
      </>
    )
  }

  return (
    <>
      <ThemePreview theme={theme} onClose={onClose}>
        {theme && actions(theme)}
      </ThemePreview>

      <Modal open={!!confirm} onClose={() => setConfirm(null)} title={confirm ? `解鎖「${confirm.name}」` : ''} width={420} scrimClass="tprev__scrim">
        {confirm && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}>
            <div style={{ fontSize: 14, color: 'var(--parch-text)', textAlign: 'center', lineHeight: 1.6 }}>
              開場頁和主畫面換成這張圖,附專屬特效
              <br />
              永久擁有,隨時可以在「個人化設定 → 設定」切換
            </div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 16, fontFamily: 'var(--font-display)', color: 'var(--parch-text)' }}>
              付 <Diamond size={17} /> {confirm.price} 解鎖?
            </div>
            <div style={{ display: 'flex', gap: 12 }}>
              <Button variant="secondary" onClick={() => setConfirm(null)}>取消</Button>
              <Button disabled={busy} onClick={() => void buy(confirm)}>{busy ? '請稍候…' : '確定'}</Button>
            </div>
          </div>
        )}
      </Modal>

      <Modal open={!!result} onClose={() => setResult(null)} title={result?.ok ? '購買成功' : '無法購買'} width={420} scrimClass="tprev__scrim">
        {result && (
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 16, padding: '4px 0 6px' }}>
            {result.ok ? (
              <>
                <img src={artUrl(result.theme.art)} alt={result.theme.name} style={{ ...thumb, width: 340, maxWidth: '100%' }} />
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 900, fontSize: 26, color: 'var(--parch-text)', textAlign: 'center' }}>購買成功！</div>
                <div style={{ fontSize: 16, color: 'var(--parch-text)', textAlign: 'center' }}>已解鎖主畫面「{result.theme.name}」</div>
                {current === result.theme.id ? (
                  // 試用中買的:本來就在用,直接接著用
                  <Button onClick={() => { setResult(null); onClose() }}>太好了</Button>
                ) : (
                  <div style={{ display: 'flex', gap: 12 }}>
                    <Button variant="secondary" onClick={() => setResult(null)}>稍後</Button>
                    <Button onClick={() => { applyTheme(result.theme); setResult(null); onClose() }}>立即套用</Button>
                  </div>
                )}
              </>
            ) : (
              <>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 900, fontSize: 30, color: '#c0392b', textAlign: 'center', padding: '18px 0' }}>
                  {result.error ?? '購買失敗'}
                </div>
                <Button onClick={() => setResult(null)}>知道了</Button>
              </>
            )}
          </div>
        )}
      </Modal>
    </>
  )
}

export function ThemeShop() {
  const current = useThemeStore((s) => s.id)
  const owns = useOwns()
  const trialLeft = useTrialLeft()
  const today = todayStr()
  const [preview, setPreview] = useState<Theme | null>(null)

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))', gap: 12 }}>
        {PAID_THEMES.map((t) => {
          const have = owns(t)
          const inUse = current === t.id
          const left = trialLeft(t)
          return (
            <button key={t.id} type="button" style={cardBtn(inUse)} onClick={() => { sfx.click(); setPreview(t) }}>
              <img src={artUrl(t.art)} alt={t.name} style={thumb} />
              {inUse && <span style={inUseTag}>{left ? '試用中' : '使用中'}</span>}
              {isNewProduct(t.addedAt, today, t.newDays ?? NEW_DAYS) && <NewRibbon />}
              <span style={nameStyle}>{t.name}</span>
              {have ? (
                <span style={subStyle}>{inUse ? '已擁有・使用中' : '已擁有・點擊預覽'}</span>
              ) : (
                <span style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 3, fontSize: 15, fontWeight: 800, color: 'var(--wood-800,#4a3418)' }}>
                  <Diamond size={16} /> {t.price}
                  <span style={{ ...subStyle, marginLeft: 8 }}>{left ? `試用中・${left}` : '點擊預覽'}</span>
                </span>
              )}
            </button>
          )
        })}
      </div>

      <ThemeOffer theme={preview} onClose={() => setPreview(null)} />
    </>
  )
}

/** 個人化設定 → 設定的「主畫面」那一列:〔更換〕(橫橢圓)+ 目前主題名稱(粗體)→ 彈窗選 */
export function ThemeSettingRow({ rowStyle, chip }: { rowStyle: React.CSSProperties; chip: (on: boolean) => React.CSSProperties }) {
  const current = getTheme(useThemeStore((s) => s.id))
  const [open, setOpen] = useState(false)
  return (
    <>
      <div style={rowStyle}>
        <label style={{ fontSize: 16, color: 'var(--wood-800,#4a3418)', fontFamily: 'var(--font-display)' }}>主畫面</label>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
          <button style={pillBtn} onClick={() => { sfx.click(); setOpen(true) }}>更換</button>
          <span style={{ fontSize: 15, fontWeight: 900, color: 'var(--wood-800,#4a3418)', fontFamily: 'var(--font-display)' }}>{current.name}</span>
        </div>
      </div>
      <ThemePicker open={open} onClose={() => setOpen(false)} chip={chip} />
    </>
  )
}

function ThemePicker({ open, onClose, chip }: { open: boolean; onClose: () => void; chip: (on: boolean) => React.CSSProperties }) {
  const current = useThemeStore((s) => s.id)
  const owns = useOwns()
  const trialLeft = useTrialLeft()
  const openShop = useAppStore((s) => s.openShop)
  const themeMusic = useAppStore((s) => s.settings.themeMusic)
  const update = useAppStore((s) => s.updateSettings)
  const hasMusic = !!getTheme(current).music
  const [preview, setPreview] = useState<Theme | null>(null)
  const goShop = () => { setPreview(null); onClose(); openShop('home') }
  // 主題沒有專屬曲:開 / 關都蓋灰、按不了(這一列一直在,彈窗高度才不會跳)
  const musicChip = (on: boolean): React.CSSProperties => (hasMusic ? chip(on) : { ...chip(false), opacity: 0.4, cursor: 'default' })
  return (
    <>
      <Modal open={open} onClose={onClose} onBack={onClose} title="主畫面" width={640}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 14 }}>
          {Object.values(THEMES).map((t) => {
            const left = trialLeft(t)
            const have = owns(t) || !!left // 試用中也能用
            const inUse = current === t.id
            return (
              <button key={t.id} type="button" style={cardBtn(inUse)} onClick={() => { sfx.click(); setPreview(t) }}>
                <span style={{ position: 'relative', display: 'block' }}>
                  <img src={artUrl(t.art)} alt={t.name} style={{ ...thumb, filter: have ? 'none' : 'brightness(.45) saturate(.7)' }} />
                  {!have && (
                    <span style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#fff', fontWeight: 900, fontSize: 17, fontFamily: 'var(--font-display)', textShadow: '0 1px 3px rgba(0,0,0,.6)' }}>
                        🔒 <Diamond size={17} /> {t.price}
                      </span>
                      <span
                        role="button"
                        onClick={(e) => { e.stopPropagation(); sfx.click(); goShop() }}
                        style={{ padding: '4px 14px', borderRadius: 8, background: 'var(--wood-1,#c8a06a)', border: '2px solid var(--wood-edge,#6d3f1c)', color: '#fff8ec', fontWeight: 800, fontSize: 14, fontFamily: 'var(--font-display)', cursor: 'pointer' }}
                      >
                        去商城
                      </span>
                    </span>
                  )}
                </span>
                {inUse && <span style={inUseTag}>{left ? '試用中' : '使用中'}</span>}
                <span style={nameStyle}>{t.name}</span>
                <span style={subStyle}>{left ? `試用中・${left}` : inUse ? '使用中' : have ? '點擊預覽' : '點擊預覽・商城購買後可用'}</span>
              </button>
            )
          })}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 14, padding: '8px 6px 2px', borderTop: '1px solid var(--wood-300,#cdb188)' }}>
          <span style={{ display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 16, color: 'var(--wood-800,#4a3418)', fontFamily: 'var(--font-display)', opacity: hasMusic ? 1 : 0.55 }}>
            主題音樂
            <span style={{ fontSize: 12, color: 'var(--wood-600,#8a6a3e)' }}>{hasMusic ? '主畫面換成這個主題的曲子' : '預設主題音樂'}</span>
          </span>
          <span style={{ display: 'flex', gap: 8 }}>
            <button style={musicChip(themeMusic)} disabled={!hasMusic} onClick={() => { sfx.success(); update({ themeMusic: true }) }}>開</button>
            <button style={musicChip(!themeMusic)} disabled={!hasMusic} onClick={() => { sfx.click(); update({ themeMusic: false }) }}>關</button>
          </span>
        </div>
      </Modal>

      <ThemeOffer theme={preview} onClose={() => setPreview(null)} mode="picker" onGoShop={goShop} />
    </>
  )
}
