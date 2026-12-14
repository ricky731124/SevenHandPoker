import { useEffect, useState } from 'react'
import Modal from './Modal'
import Button from './Button'
import { usePlatformStore } from '../../state/platformStore'
import { useToastStore } from '../../state/toastStore'
import { usePwaStore, promptInstall, isAndroid, isStandalone } from '../../platform/pwa'
import { callPush, disablePush, enablePush, isPushOn, pushBlock } from '../../platform/push'
import { savePushPrefs, subscribePushPrefs } from '../../net/friends'
import { NOTIFY_KINDS, DND_DEFAULT, hhmmToMin, kindOn, type DndPrefs, type NotifyKindId, type PushPrefs } from '../../game/notifyKinds'
import { A2hsGuide, InstallGuide } from '../splash/guides'
import { sfx } from '../../audio/sfx'

/**
 * 個人化 → 設定:「推播通知」那一行 + 引導 + 細項視窗(FRIENDS-SPEC §2.5、E1、E2)。
 * 開關是這台裝置自己的;細項套用到所有裝置。
 */

type Guide = null | 'a2hs' | 'install' | 'inapp' | 'denied'

const toast = (t: string) => useToastStore.getState().show(t)

const row: React.CSSProperties = { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 38, padding: '1px 4px', borderBottom: '1px solid var(--wood-300,#cdb188)' }
const labelStyle: React.CSSProperties = { fontSize: 16, color: 'var(--wood-800,#4a3418)', fontFamily: 'var(--font-display)', flex: '0 0 auto' }
const chip = (on: boolean, dim = false): React.CSSProperties => ({
  padding: '6px 16px',
  borderRadius: 8,
  border: '2px solid var(--wood-600,#8a6a3e)',
  background: on ? 'var(--wood-1,#c8a06a)' : 'transparent',
  color: on ? '#fff8ec' : 'var(--wood-700,#6a4e2c)',
  fontFamily: 'var(--font-display)',
  fontWeight: 700,
  cursor: 'pointer',
  opacity: dim ? 0.6 : 1,
})
const msg: React.CSSProperties = { margin: '4px 0 12px', fontSize: 15, lineHeight: 1.6, color: 'var(--wood-800,#4a3418)', textAlign: 'center' }
const btns: React.CSSProperties = { display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }
const timeInput: React.CSSProperties = { font: 'inherit', fontSize: 16, padding: '4px 8px', borderRadius: 10, border: '2px solid var(--wood-600,#8a6a3e)', background: 'var(--parch-100,#fbf1d9)', color: 'var(--wood-800,#4a3418)' }

export function PushSettingsRow() {
  const uid = usePlatformStore((s) => s.uid)
  const isAnonymous = usePlatformStore((s) => s.isAnonymous)
  const registered = !!uid && !isAnonymous
  const [on, setOn] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [guide, setGuide] = useState<Guide>(null)
  const [detail, setDetail] = useState(false)

  useEffect(() => {
    if (!registered || !uid) return
    let alive = true
    void isPushOn(uid).then((v) => alive && setOn(v))
    return () => { alive = false }
  }, [uid, registered])

  if (!registered || !uid) return null

  // 真的去開(一定要在玩家點按鈕的當下呼叫,瀏覽器才肯跳權限視窗)
  const doEnable = async () => {
    setGuide(null)
    setBusy(true)
    const res = await enablePush(uid)
    setBusy(false)
    if (res === 'ok') {
      sfx.success()
      setOn(true)
      setDetail(true)
    } else if (res === 'denied') setGuide('denied')
    else if (res === 'dismissed') toast('沒有開啟通知')
    else if (res === 'inapp') setGuide('inapp')
    else if (res === 'ios-home') setGuide('a2hs')
    else if (res === 'unsupported' || res === 'no-config') toast('這個瀏覽器收不到通知')
    else toast('開啟失敗,請稍後再試')
  }

  const turnOn = () => {
    if (busy || on) return
    sfx.click()
    const block = pushBlock()
    if (block === 'ios-home') return setGuide('a2hs')
    if (block === 'inapp') return setGuide('inapp')
    if (block === 'denied') return setGuide('denied')
    if (block) return toast('這個瀏覽器收不到通知')
    // 安卓還沒裝 App:先引導安裝(Chrome 分頁其實也收得到,所以也給「直接開」)
    if (isAndroid() && !isStandalone()) return setGuide('install')
    void doEnable()
  }

  const turnOff = async () => {
    if (busy || !on) return
    sfx.click()
    setBusy(true)
    await disablePush(uid)
    setBusy(false)
    setOn(false)
    toast('這台裝置不會再收到通知')
  }

  return (
    <>
      <div style={row}>
        <label style={labelStyle}>
          推播通知
          <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--wood-600,#8a6a3e)', marginLeft: 3 }}>(這台裝置)</span>
        </label>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {/* 橫橢圓,跟旁邊方形的開 / 關分得出來 */}
          {on && (
            <button
              style={{ padding: '4px 16px', borderRadius: 999, border: '1.5px solid var(--wood-600,#8a6a3e)', background: 'var(--parch-100,#fbf1d9)', color: 'var(--wood-700,#6a4e2c)', fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 700, cursor: 'pointer', marginRight: 6 }}
              onClick={() => { sfx.click(); setDetail(true) }}
            >
              設定
            </button>
          )}
          <button style={chip(!!on, busy)} disabled={busy} onClick={turnOn}>開</button>
          <button style={chip(on === false, busy)} disabled={busy} onClick={() => void turnOff()}>關</button>
        </div>
      </div>

      <Modal open={guide === 'a2hs'} onClose={() => setGuide(null)} title="先加入主畫面" width={420}>
        <p style={msg}>iPhone 要從主畫面的圖示開遊戲,才收得到通知。</p>
        <A2hsGuide room={null} />
        <p style={{ ...msg, fontSize: 13, marginTop: 8 }}>從主畫面開了之後,再回這裡按「開」。</p>
      </Modal>

      <AndroidInstallModal open={guide === 'install'} onClose={() => setGuide(null)} onDirect={() => void doEnable()} />

      <Modal open={guide === 'inapp'} onClose={() => setGuide(null)} title="這裡收不到通知" width={380}>
        <p style={msg}>LINE / FB 裡開的網頁收不到通知,<br />請用 Chrome 或 Safari 開遊戲。</p>
        <div style={btns}><Button onClick={() => setGuide(null)}>知道了</Button></div>
      </Modal>

      <Modal open={guide === 'denied'} onClose={() => setGuide(null)} title="通知被擋了" width={380}>
        <p style={msg}>之前按過「封鎖」,<br />請到瀏覽器或手機的設定,把七手撲克的通知打開,<br />再回這裡按「開」。</p>
        <div style={btns}><Button onClick={() => setGuide(null)}>知道了</Button></div>
      </Modal>

      <PushDetailModal open={detail} uid={uid} onClose={() => setDetail(false)} />
    </>
  )
}

function AndroidInstallModal({ open, onClose, onDirect }: { open: boolean; onClose: () => void; onDirect: () => void }) {
  const canInstall = usePwaStore((s) => s.canInstall)
  const install = async () => {
    sfx.click()
    const ok = await promptInstall()
    if (ok) {
      onClose()
      toast('安裝好了!從桌面的遊戲圖示開,再來開通知')
    }
  }
  return (
    <Modal open={open} onClose={onClose} title="建議先安裝 App" width={420}>
      <p style={msg}>安裝後通知比較穩,也能全螢幕玩。</p>
      {canInstall ? (
        <div style={{ ...btns, marginBottom: 10 }}><Button onClick={() => void install()}>一鍵安裝</Button></div>
      ) : (
        <InstallGuide room={null} />
      )}
      <div style={{ ...btns, marginTop: 10 }}>
        <Button variant="secondary" onClick={onDirect}>不安裝,直接開</Button>
      </div>
    </Modal>
  )
}

export function PushDetailModal({ open, uid, onClose }: { open: boolean; uid: string; onClose: () => void }) {
  const [prefs, setPrefs] = useState<PushPrefs | null>(null)
  const [testing, setTesting] = useState(false)
  useEffect(() => (open ? subscribePushPrefs(uid, setPrefs) : undefined), [open, uid])

  const toggle = (id: NotifyKindId, v: boolean) => {
    sfx.click()
    const kinds = Object.fromEntries(NOTIFY_KINDS.map((k) => [k.id, kindOn(prefs, k.id)])) as Record<NotifyKindId, boolean>
    kinds[id] = v
    const next: PushPrefs = { ...(prefs ?? {}), kinds }
    setPrefs(next)
    void savePushPrefs(uid, next).catch(() => toast('儲存失敗,請稍後再試'))
  }

  // 勿擾(§8.2):時區用這台手機現在的,存檔時一起寫,伺服器照它換算
  const dnd: DndPrefs = { ...DND_DEFAULT, ...(prefs?.dnd ?? {}) }
  const saveDnd = (patch: Partial<DndPrefs>) => {
    const nextDnd: DndPrefs = { ...dnd, ...patch, tz: -new Date().getTimezoneOffset() }
    if (hhmmToMin(nextDnd.from) === null || hhmmToMin(nextDnd.to) === null) return
    const next: PushPrefs = { ...(prefs ?? {}), dnd: nextDnd }
    setPrefs(next)
    void savePushPrefs(uid, next).catch(() => toast('儲存失敗,請稍後再試'))
  }

  const test = async () => {
    if (testing) return
    sfx.click()
    setTesting(true)
    const res = await callPush('/test')
    setTesting(false)
    const sent = typeof res?.sent === 'number' ? res.sent : 0
    if (sent > 0) toast(sent > 1 ? `已送到你的 ${sent} 台裝置,看一下通知` : '已送出,看一下通知')
    else if (res && typeof res.devices === 'number' && res.devices === 0) toast('這個帳號還沒有裝置開推播')
    else toast('送不出去,請稍後再試')
  }

  return (
    <Modal open={open} onClose={onClose} title="推播設定" width={440}>
      <p style={{ ...msg, fontSize: 13, margin: '0 0 8px' }}>這些設定套用到你所有開了推播的裝置。</p>
      {NOTIFY_KINDS.map((k) => {
        const v = kindOn(prefs, k.id)
        return (
          <div key={k.id} style={{ ...row, alignItems: 'center', padding: '6px 4px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
              <span style={labelStyle}>{k.label}</span>
              <span style={{ fontSize: 12, color: 'var(--wood-600,#8a6a3e)', lineHeight: 1.4 }}>{k.desc}</span>
            </div>
            <div style={{ display: 'flex', gap: 8, flex: '0 0 auto' }}>
              <button style={chip(v)} onClick={() => toggle(k.id, true)}>開</button>
              <button style={chip(!v)} onClick={() => toggle(k.id, false)}>關</button>
            </div>
          </div>
        )
      })}
      <div style={{ ...row, alignItems: 'center', padding: '6px 4px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
          <span style={labelStyle}>勿擾</span>
          <span style={{ fontSize: 12, color: 'var(--wood-600,#8a6a3e)', lineHeight: 1.4 }}>這段時間手機不彈通知,遊戲裡照常</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flex: '0 0 auto' }}>
          <button style={chip(dnd.on)} onClick={() => { sfx.click(); saveDnd({ on: true }) }}>開</button>
          <button style={chip(!dnd.on)} onClick={() => { sfx.click(); saveDnd({ on: false }) }}>關</button>
        </div>
      </div>
      {dnd.on && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '2px 4px 6px', fontSize: 14, color: 'var(--parch-text)', fontWeight: 700 }}>
          <input type="time" value={dnd.from} onChange={(e) => saveDnd({ from: e.target.value })} style={timeInput} aria-label="勿擾開始時間" />
          <span>到</span>
          <input type="time" value={dnd.to} onChange={(e) => saveDnd({ to: e.target.value })} style={timeInput} aria-label="勿擾結束時間" />
          {dnd.from === dnd.to && <span style={{ fontSize: 12, color: 'var(--wood-600,#8a6a3e)' }}>(整天)</span>}
        </div>
      )}
      <div style={{ ...btns, marginTop: 14 }}>
        <Button variant="secondary" onClick={() => void test()} disabled={testing}>{testing ? '傳送中…' : '傳一則測試推播給我'}</Button>
        <Button onClick={onClose}>完成</Button>
      </div>
    </Modal>
  )
}
