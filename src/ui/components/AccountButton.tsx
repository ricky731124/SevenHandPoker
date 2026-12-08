import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '../../state/appStore'
import { useNetStore } from '../../state/netStore'
import { usePlatformStore } from '../../state/platformStore'
import { isUsernameTaken } from '../../platform/profile'
import { validateUsername, validatePassword, validateDisplayName, clampDisplayName, DISPLAY_NAME_HINT } from '../../platform/auth'
import { useToastStore } from '../../state/toastStore'
import Button, { IconShop, IconCalendar, IconMegaphone, IconFilm } from './Button'
import HighlightList from '../screens/HighlightList'
import FriendScreen from '../screens/FriendScreen'
import Modal from './Modal'
import JoinConfirm from './JoinConfirm'
import Shop from './Shop'
import DailyTasks from './DailyTasks'
import OnlineWho from './OnlineWho'
import FriendButton from './FriendButton'
import { isOwnerName } from '../../game/lobbyChat'
import { avatarSrc } from './PlayerAvatar'
import Diamond from './game/Diamond'
import { sfx } from '../../audio/sfx'
import { ANNOUNCEMENTS, LATEST_ANNOUNCE } from '../announcements'
import { SHOP_SIG } from '../../state/dots'
import { useDots } from '../hooks/useDots'
import './AccountButton.css'

/**
 * Account UX (platform layer). See docs/PLATFORM-SPEC.md §2 / §4.
 * - First-launch gate: 註冊 / 登入 / 訪客 before reaching the menu (localStorage
 *   `shp.onboarded` remembers the choice per browser).
 * - Deep-link join (?room=): gate the identity FIRST, then join; registered
 *   users join straight through.
 * - Menu top-left: guest → 註冊 + 登入; registered → avatar + name. 登出 top-right.
 * Styled with the design system (wood Button, parchment Modal, Huninn font).
 * (公告 uses the 📢 emoji as its button icon.)
 */

const ONBOARDED_KEY = 'shp.onboarded'
const LAST_USER_KEY = 'shp.lastUser'

// Remember only the USERNAME (prefilled next time); never the password.
const rememberedUser = () => localStorage.getItem(LAST_USER_KEY) ?? ''
function remember(name: string) {
  try {
    localStorage.setItem(LAST_USER_KEY, name)
  } catch {
    /* ignore */
  }
}

type Dialog = null | 'gate' | 'register' | 'login' | 'chooseName'

// 公告內容搬到 ../announcements.ts(紅點也要讀最新日期)

function doJoin(code: string) {
  void usePlatformStore.getState().ensureAccount()
  void useNetStore.getState().join(code)
  useAppStore.getState().launchGame({ mode: 'guest', roomId: code })
  useAppStore.getState().setPendingRoom(null)
}

const SHOW_OWNER_ONLINE = false

export default function AccountButton() {
  const ready = usePlatformStore((s) => s.ready)
  const displayName = usePlatformStore((s) => s.displayName)
  const uid = usePlatformStore((s) => s.uid)
  const isAnonymous = usePlatformStore((s) => s.isAnonymous)
  const username = usePlatformStore((s) => s.username)
  // owner(ricky) 專屬 UI：線上名單。12-08 好友系統上線後先隱藏(使用者說之後會用,元件 OnlineWho 保留);
  // 要打開就把 SHOW_OWNER_ONLINE 改回 true。
  const isOwner = SHOW_OWNER_ONLINE && !isAnonymous && isOwnerName(username)
  const avatarId = usePlatformStore((s) => s.profile?.equipped.avatar)
  const diamonds = usePlatformStore((s) => s.profile?.diamonds) ?? 0
  const logout = usePlatformStore((s) => s.logout)
  const claimDailySignin = usePlatformStore((s) => s.claimDailySignin)
  const pendingRoom = useAppStore((s) => s.pendingRoom)
  const wantRegister = useAppStore((s) => s.wantRegister)
  const wantGoogle = useAppStore((s) => s.wantGoogle)
  const wantDaily = useAppStore((s) => s.wantDaily)
  const wantReplays = useAppStore((s) => s.wantReplays)
  const wantShop = useAppStore((s) => s.wantShop)
  const wantLogin = useAppStore((s) => s.wantLogin)
  // A registered (non-anonymous) account. uid+isAnonymous are set together with
  // `ready`, so this is stable — unlike `username`, which loads a beat later via
  // the profile subscription (using username here caused the gate to flash for
  // already-logged-in users on a deep-link).
  const registered = !!uid && !isAnonymous
  // 紅點(state/dots.ts):每日任務 = 註冊玩家今天還沒簽到 / 訪客今天還沒看過或又完成新任務;
  // 公告 = 最新一筆沒看過;商城 = 上新了。
  const dots = useDots()
  const markSeen = usePlatformStore((s) => s.markSeen)
  const markDailySeen = usePlatformStore((s) => s.markDailySeen)

  const [dialog, setDialog] = useState<Dialog>(null)
  const [shopOpen, setShopOpen] = useState(false)
  const [announceOpen, setAnnounceOpen] = useState(false)
  // Accordion: which dated entry is open (single-open; -1 = all collapsed).
  const [announceIdx, setAnnounceIdx] = useState(0)
  const [dailyOpen, setDailyOpen] = useState(false)
  const [highlightsOpen, setHighlightsOpen] = useState(false)
  const [fromGate, setFromGate] = useState(false)
  const [joinFlow, setJoinFlow] = useState(false)
  // Whether the chooser shows 訪客 (deep-link / first-launch) or not (the menu
  // 登入 / 註冊 button, where you're already browsing as a guest).
  const [gateAllowGuest, setGateAllowGuest] = useState(true)
  // A room code awaiting the join-confirm popup (peeks type/time/host).
  const [confirmCode, setConfirmCode] = useState<string | null>(null)

  // Decide when to show the gate: (a) a deep-link join needs an identity, or
  // (b) first launch with no account and not previously onboarded.
  useEffect(() => {
    if (!ready) return
    if (pendingRoom) {
      if (registered) {
        setConfirmCode(pendingRoom) // logged-in → straight to the confirm popup (no gate)
      } else {
        setJoinFlow(true)
        setFromGate(true)
        setGateAllowGuest(true)
        setDialog('gate')
      }
      return
    }
    if (!registered && !localStorage.getItem(ONBOARDED_KEY)) {
      setJoinFlow(false)
      setFromGate(true)
      setGateAllowGuest(true)
      setDialog('gate')
    }
  }, [ready, registered, pendingRoom])

  // From the upgrade prompt's 前往註冊 (#9): open the register form on the menu.
  useEffect(() => {
    if (wantRegister) {
      setFromGate(false)
      setJoinFlow(false)
      setDialog('register')
      useAppStore.getState().clearRegister()
    }
  }, [wantRegister])

  // 聊天 CTA 觸發：開每日任務 / 賽事回放 / 商城 彈窗（開完清旗標）。
  useEffect(() => { if (wantDaily) { setDailyOpen(true); useAppStore.getState().clearDaily() } }, [wantDaily])
  useEffect(() => { if (wantReplays) { setHighlightsOpen(true); useAppStore.getState().clearReplays() } }, [wantReplays])
  useEffect(() => { if (wantShop) { setShopOpen(true); useAppStore.getState().clearShop() } }, [wantShop])
  // 打開商城(按鈕或聊天 CTA)→ 商城紅點消失
  useEffect(() => { if (shopOpen && dots.shop) markSeen({ shop: SHOP_SIG }) }, [shopOpen, dots.shop, markSeen])
  // 聊天 CTA 開每日任務也算看過
  useEffect(() => { if (dailyOpen) markDailySeen() }, [dailyOpen, markDailySeen])

  const onboard = () => {
    try {
      localStorage.setItem(ONBOARDED_KEY, '1')
    } catch {
      /* ignore */
    }
  }
  // Called after choosing 訪客 / finishing register / finishing login.
  const finish = () => {
    onboard()
    setFromGate(false)
    setDialog(null)
    const pr = useAppStore.getState().pendingRoom
    if (pr) setConfirmCode(pr) // identity resolved → now confirm the join
    setJoinFlow(false)
    useAppStore.getState().returnAfterAuth() // 從成就頁來的 → 註冊完回成就頁
  }
  const closeForm = () => {
    if (fromGate) return setDialog('gate')
    setDialog(null)
    useAppStore.getState().returnAfterAuth() // 從成就頁來、註冊表單按返回 → 回成就頁(仍是訪客)
  }

  // 保護:已是註冊帳號卻沒有顯示名稱(取名視窗途中重整 / 關 App、或 Google 很慢才成功時
  // 已離開主畫面)→ 回到主畫面就再請他取名。取名視窗本身是鎖住的,不能略過。
  const profileNameless = usePlatformStore(
    (s) => !!s.profile && !s.profile.isAnonymous && !(s.profile.displayName || s.profile.username),
  )

  // Google sign-in: no password to remember. First-timers then pick a display
  // name (chooseName); returning users go straight in.
  const [gBusy, setGBusy] = useState(false)
  const handleGoogle = async () => {
    if (gBusy) return
    setGBusy(true)
    // The Google popup promise is unreliable on cancel: on mobile a closed popup
    // never rejects (button would stay stuck on 請稍候 forever); on desktop it
    // rejects only after ~8-10s. We can't read the Google-side action, so we
    // recover via focus instead — once the player returns to our window and
    // nothing has settled within 3s, treat it as cancelled and re-enable the
    // button. A later success is still honoured (see below).
    let recovered = false
    let done = false
    let graceTimer: ReturnType<typeof setTimeout> | null = null
    const cleanup = () => {
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onVisible)
      if (graceTimer) clearTimeout(graceTimer)
      graceTimer = null
    }
    const onReturn = () => {
      if (done || graceTimer) return
      graceTimer = setTimeout(() => {
        if (done) return
        recovered = true
        setGBusy(false)
        useToastStore.getState().show('已取消登入')
        useAppStore.getState().returnAfterAuth() // 從成就頁來的 → 回成就頁(仍是訪客)
      }, 3000)
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') onReturn()
    }
    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onVisible)
    try {
      const res = await usePlatformStore.getState().loginWithGoogle()
      done = true
      cleanup()
      if (res.ok) {
        // Honour a successful sign-in even if we already "recovered" (slow success).
        setGBusy(false)
        if (res.needsName) {
          setFromGate(false)
          setDialog('chooseName') // first time → pick a display name
        } else {
          useToastStore.getState().show('登入成功！')
          finish()
        }
        return
      }
      if (!recovered) {
        setGBusy(false)
        if (res.error) useToastStore.getState().show(res.error)
        useAppStore.getState().returnAfterAuth()
      }
    } catch {
      done = true
      cleanup()
      if (!recovered) {
        setGBusy(false)
        useAppStore.getState().returnAfterAuth()
      }
    }
  }

  useEffect(() => {
    if (profileNameless && dialog === null && !gBusy) setDialog('chooseName')
  }, [profileNameless, dialog, gBusy])

  // From the upgrade prompt's 使用 Google 登入 (routed via the menu): fire Google.
  useEffect(() => {
    if (wantGoogle) {
      useAppStore.getState().clearGoogle()
      void handleGoogle()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantGoogle])

  // 選單的「登入 / 註冊」視窗(不含訪客);好友鈕、資訊卡的〔登入 / 註冊〕共用(D6)
  const openLoginChooser = () => {
    setJoinFlow(false)
    setGateAllowGuest(false)
    setFromGate(true)
    setDialog('gate')
  }
  useEffect(() => {
    if (wantLogin) {
      useAppStore.getState().clearLogin()
      openLoginChooser()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantLogin])

  if (!ready) return null

  return (
    <>
      <div className="acctbar">
        {/* Top row: identity (or 登入/註冊) + 公告 inline to its right (same gap as
            the right cluster). #4:公告靠左、緊鄰名字/登入鈕。 */}
        <div className="acctbar__top">
          {registered ? (
            <button
              type="button"
              className="acctbar__me"
              onClick={() => { sfx.click(); useAppStore.getState().go('personalize') }}
              title="個人化設定"
            >
              <img
                className="acctbar__avatar"
                src={avatarSrc(avatarId ?? 'cat')}
                alt=""
                decoding="async"
                onError={(e) => (e.currentTarget.style.display = 'none')}
              />
              <span className="acctbar__meta">
                <span className="acctbar__name">{displayName}</span>
                <span className="acctbar__gems">
                  <Diamond size={19} />
                  {diamonds}
                </span>
              </span>
            </button>
          ) : (
            <Button size="sm" onClick={openLoginChooser}>
              登入 / 註冊
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={<IconMegaphone />} dot={dots.announce} onClick={() => { setAnnounceIdx(0); setAnnounceOpen(true); if (dots.announce) markSeen({ announce: LATEST_ANNOUNCE }) }}>
            公告
          </Button>
        </div>

        {/* 每日任務:置於頭像/名稱下方(原公告位置),月曆 icon。點擊即當作「今日簽到」
            (登入玩家、今天首次)→ 發 5 鑽 + 5 秒 toast;再開面板查看進度(#6/#2)。 */}
        <Button
          size="sm"
          variant="secondary"
          icon={<IconCalendar />}
          dot={dots.daily}
          onClick={() => {
            void claimDailySignin() // 訪客「看過了」由 dailyOpen 的 effect 記
            setDailyOpen(true)
          }}
        >
          每日任務
        </Button>

        {/* 賽事回放(§6):置於每日任務下方,膠捲 icon。點開 → 精華/我的 兩頁籤清單 → 選一場看回放。 */}
        <Button
          size="sm"
          variant="secondary"
          icon={<IconFilm />}
          onClick={() => {
            sfx.click()
            setHighlightsOpen(true)
          }}
        >
          賽事回放
        </Button>
        {/* 好友(FRIENDS-SPEC §2.1):賽事回放下面第 4 顆;訪客點 → 登入 / 註冊視窗(D6) */}
        <FriendButton guest={!registered} />

        {/* owner(ricky) 專屬:誰在線上(不含人機/自己)。其他人不會渲染、也不會訂閱。 */}
        {isOwner && <OnlineWho selfUid={uid} />}
      </div>

      {/* Top-right: ? → 商城 → 登出 (設定 已併入個人化設置的頁籤). */}
      <div className="acctbar-right">
        <button
          type="button"
          className="acctbar-qbtn"
          onClick={() => { sfx.click(); useAppStore.getState().go('howto') }}
          aria-label="遊戲介紹"
          title="遊戲介紹"
        >
          ?
        </button>
        <Button size="sm" variant="secondary" icon={<IconShop />} dot={dots.shop} onClick={() => setShopOpen(true)}>
          商城
        </Button>
        {registered && (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              void logout()
              useToastStore.getState().show('已成功登出！')
            }}
          >
            登出
          </Button>
        )}
      </div>

      {/* Auth chooser — used from the menu 登入 / 註冊 button (no 訪客), and as the
          first-launch / deep-link gate (with 訪客). */}
      <Modal
        open={dialog === 'gate'}
        locked={gateAllowGuest}
        onClose={gateAllowGuest ? undefined : () => setDialog(null)}
        title={gateAllowGuest ? (joinFlow ? '加入朋友的房間' : '歡迎來到 Seven Hand Poker') : '登入 / 註冊'}
        width={360}
        panelClass="modal__panel--gate"
      >
        <p className="acct-note">
          {gateAllowGuest
            ? '建議使用 Google 登入免記帳密，並可保存玩家資訊；也可以先用訪客試玩。'
            : '建議使用 Google 登入免記帳密，並可保存玩家資訊。'}
        </p>
        <Button full onClick={() => void handleGoogle()} disabled={gBusy}>
          {gBusy ? '請稍候…' : 'Google 登入（推薦）'}
        </Button>
        <Button full variant="secondary" onClick={() => setDialog('login')}>遊戲帳號登入</Button>
        <Button full variant="secondary" onClick={() => setDialog('register')}>遊戲帳號註冊</Button>
        {gateAllowGuest ? (
          <Button full variant="ghost" onClick={finish}>{joinFlow ? '訪客加入' : '訪客進入'}</Button>
        ) : (
          <Button full variant="ghost" onClick={() => setDialog(null)}>返回</Button>
        )}
      </Modal>

      <Shop open={shopOpen} onClose={() => setShopOpen(false)} />
      <DailyTasks open={dailyOpen} onClose={() => setDailyOpen(false)} />
      <HighlightList open={highlightsOpen} onClose={() => setHighlightsOpen(false)} />
      <FriendScreen />

      {/* 公告彈窗 — 手風琴:日期項目愈新愈上、開一關一、進來預設展開第一筆;
          最下方「特別感謝」固定展開,用於維護例程/相關公告。 */}
      <Modal open={announceOpen} onClose={() => setAnnounceOpen(false)} onBack={() => setAnnounceOpen(false)} title={<><span className="announce-title-ico">📢</span> 更新公告</>} width={560} panelClass="modal__panel--announce">
        <div className="announce">
          {ANNOUNCEMENTS.map((a, i) => {
            const open = announceIdx === i
            return (
              <div key={a.date} className={`announce__item${open ? ' announce__item--open' : ''}`}>
                <button
                  type="button"
                  className="announce__toggle"
                  onClick={() => { sfx.click(); setAnnounceIdx(open ? -1 : i) }}
                >
                  <span className="announce__date">{a.date}</span>
                  <span className="announce__chev" aria-hidden>{open ? '▾' : '▸'}</span>
                </button>
                {open && (
                  <ol className="announce__list">
                    {a.items.map((it, k) => <li key={k}>{it}</li>)}
                  </ol>
                )}
              </div>
            )
          })}

          {/* 固定在最下方、永遠展開的致謝(無標題),用於維護例程/相關公告。 */}
          <div className="announce__item announce__item--pinned">
            <p className="announce__thanks">
              感謝所有參與遊玩、提供建議的朋友們，你們的每一個回饋，都讓這款遊戲一步步變得更完整！希望能在遊戲中帶給你們更多的樂趣。
              <br />
              如果有任何想許願的功能、或是遇到 Bug，都歡迎隨時跟我分享，你們的意見對我來說都十分的重要。 🙏
            </p>
          </div>
        </div>
      </Modal>

      <RegisterForm open={dialog === 'register'} onClose={closeForm} onDone={() => setDialog('chooseName')} />
      <LoginForm open={dialog === 'login'} onClose={closeForm} onDone={finish} />
      <ChooseNameForm open={dialog === 'chooseName'} onDone={finish} />

      {/* Confirm the join (peeks type/time/host) — deep-link path. */}
      <JoinConfirm
        code={confirmCode}
        onConfirm={() => {
          const c = confirmCode!
          setConfirmCode(null)
          doJoin(c)
        }}
        onCancel={() => {
          setConfirmCode(null)
          useAppStore.getState().setPendingRoom(null)
        }}
      />
    </>
  )
}

type Avail = null | 'checking' | 'ok' | 'taken' | 'invalid'

function RegisterForm({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const register = usePlatformStore((s) => s.register)
  const [name, setName] = useState('')
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [avail, setAvail] = useState<Avail>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setName('')
      setPw('')
      setPw2('')
      setAvail(null)
      setError(null)
      setBusy(false)
    }
  }, [open])

  const checkAvail = async () => {
    if (!name) return
    if (validateUsername(name)) return setAvail('invalid')
    setAvail('checking')
    try {
      setAvail((await isUsernameTaken(name)) ? 'taken' : 'ok')
    } catch {
      setAvail(null)
    }
  }

  const submit = async () => {
    if (busy) return
    setError(null)
    const v = validateUsername(name) ?? validatePassword(pw)
    if (v) return setError(v)
    if (pw !== pw2) return setError('兩次密碼不一致')
    setBusy(true)
    const res = await register(name, pw)
    setBusy(false)
    if (res.ok) {
      remember(name)
      onDone() // → pick a display name
    } else setError(res.error)
  }

  // Wipe what was typed on leave, so a half-typed password never lingers in
  // state/DOM after 返回 (nothing is ever sent unless you press 確定).
  const handleClose = () => {
    setName('')
    setPw('')
    setPw2('')
    setAvail(null)
    setError(null)
    onClose()
  }

  return (
    <Modal open={open} onClose={handleClose} title="遊戲帳號註冊" width={360} panelClass="modal__panel--auth">
      {/* 密碼欄包 <form> → 消除 Chrome「password field not in a form」警告；onSubmit 擋導頁,行為不變。 */}
      <form onSubmit={(e) => e.preventDefault()}>
      <label className="acct-field">
        <span>帳號</span>
        <input
          className="acct-input"
          value={name}
          maxLength={16}
          autoComplete="username"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="2–16 字，英文或數字"
          onChange={(e) => { setName(e.target.value); setAvail(null) }}
          onBlur={() => void checkAvail()}
        />
        {avail && (
          <span className={`acct-avail acct-avail--${avail}`}>
            {avail === 'checking' && '檢查中…'}
            {avail === 'ok' && '✓ 可以使用'}
            {avail === 'taken' && '✗ 此帳號已被使用'}
            {avail === 'invalid' && '✗ 需 2–16 字，英文或數字'}
          </span>
        )}
      </label>
      <label className="acct-field">
        <span>密碼</span>
        <input className="acct-input" type="password" autoComplete="new-password" value={pw} maxLength={64} placeholder="至少 6 個字" onChange={(e) => setPw(e.target.value)} />
      </label>
      <label className="acct-field">
        <span>確認密碼</span>
        <input
          className="acct-input"
          type="password"
          autoComplete="new-password"
          value={pw2}
          maxLength={64}
          placeholder="再輸入一次密碼"
          onChange={(e) => setPw2(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
      </label>
      {error && <p className="acct-error">{error}</p>}
      <p className="acct-note acct-note--tiny">沒有真實信箱，忘記密碼無法找回，請記牢。</p>
      <div className="acct-btnrow">
        <Button variant="ghost" onClick={handleClose}>返回</Button>
        <Button disabled={busy || !name || !pw || !pw2 || avail === 'taken'} onClick={() => void submit()}>
          {busy ? '請稍候…' : '確定'}
        </Button>
      </div>
      </form>
    </Modal>
  )
}

function LoginForm({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const login = usePlatformStore((s) => s.login)
  const [name, setName] = useState(rememberedUser)
  const [pw, setPw] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (open) {
      setName(rememberedUser())
      setPw('')
      setError(null)
      setBusy(false)
    }
  }, [open])

  const submit = async () => {
    if (busy) return
    setError(null)
    setBusy(true)
    const res = await login(name, pw)
    setBusy(false)
    if (res.ok) {
      remember(name)
      useToastStore.getState().show(`${name}，歡迎回來！`)
      onDone()
    } else setError(res.error)
  }

  const handleClose = () => {
    setPw('')
    setError(null)
    onClose()
  }

  return (
    <Modal open={open} onClose={handleClose} title="遊戲帳號登入" width={360} panelClass="modal__panel--auth">
      <form onSubmit={(e) => e.preventDefault()}>
      <label className="acct-field">
        <span>帳號</span>
        <input
          className="acct-input"
          value={name}
          maxLength={16}
          autoComplete="username"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder="你的帳號"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="acct-field">
        <span>密碼</span>
        <input
          className="acct-input"
          type="password"
          autoComplete="current-password"
          value={pw}
          maxLength={64}
          placeholder="你的密碼"
          onChange={(e) => setPw(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void submit()}
        />
      </label>
      {error && <p className="acct-error">{error}</p>}
      <div className="acct-btnrow">
        <Button variant="ghost" onClick={handleClose}>返回</Button>
        <Button disabled={busy || !name || !pw} onClick={() => void submit()}>
          {busy ? '請稍候…' : '登入'}
        </Button>
      </div>
      </form>
    </Modal>
  )
}

/** First-time Google users pick a display name (locked — an account without a
 *  name would show the guest UI). Free-form (can be Chinese), prefilled from the
 *  Google account name. No password: Google is the credential. */
function ChooseNameForm({ open, onDone }: { open: boolean; onDone: () => void }) {
  const choose = usePlatformStore((s) => s.chooseDisplayName)
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // Don't clamp while an IME is composing (Chinese) — truncating the pinyin
  // buffer mid-compose corrupts it (eats characters). Clamp on composition end.
  const composing = useRef(false)

  useEffect(() => {
    if (open) {
      setName('')
      setError(null)
      setBusy(false)
    }
  }, [open])

  const submit = async () => {
    if (busy) return
    setError(null)
    const v = validateDisplayName(name)
    if (v) return setError(v)
    setBusy(true)
    const res = await choose(name)
    setBusy(false)
    if (res.ok) {
      useToastStore.getState().show(`歡迎，${name.trim()}！`)
      onDone()
    } else setError(res.error)
  }

  return (
    <Modal open={open} locked title="取一個顯示名稱" width={360} panelClass="modal__panel--auth">
      <p className="acct-note">註冊成功！取一個遊戲內顯示名稱（{DISPLAY_NAME_HINT}，中英數皆可）。</p>
      <label className="acct-field">
        <span>顯示名稱</span>
        <input
          className="acct-input"
          value={name}
          placeholder="金乘五"
          onChange={(e) => { const v = e.target.value; setName(composing.current ? v : clampDisplayName(v)); setError(null) }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={(e) => { composing.current = false; setName(clampDisplayName(e.currentTarget.value)) }}
          onKeyDown={(e) => e.key === 'Enter' && !composing.current && void submit()}
        />
      </label>
      {error && <p className="acct-error">{error}</p>}
      <Button full disabled={busy || !name.trim()} onClick={() => void submit()}>
        {busy ? '請稍候…' : '確定'}
      </Button>
    </Modal>
  )
}
