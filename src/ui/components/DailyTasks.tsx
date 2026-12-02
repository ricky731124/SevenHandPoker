import { usePlatformStore } from '../../state/platformStore'
import { useAppStore } from '../../state/appStore'
import { todayStr } from '../../platform/profile'
import Modal from './Modal'
import Diamond from './game/Diamond'
import { sfx } from '../../audio/sfx'
import './DailyTasks.css'

/**
 * 每日任務面板 (#6) — CHECK-only (獎勵在遊戲流程中達成即自動發,不在這裡領)。
 * 訪客(2026-12-02):照樣記進度(簽到 / 對戰 / 真人勝),完成的列顯示「已完成 · 註冊領」,
 * 底下「註冊領取今天的 N 💎」→ 註冊提示;註冊成功後自動補發今天的份。真人 = 快速配對 或 對戰好友。
 */
const TASKS = [
  { key: 'signin', label: '每日簽到' },
  { key: 'match', label: '完成任意一場對戰' },
  { key: 'pvpWin1', label: '真人對戰獲勝一場' },
  { key: 'pvpWin2', label: '真人對戰獲勝二場' },
] as const

export default function DailyTasks({ open, onClose }: { open: boolean; onClose: () => void }) {
  const uid = usePlatformStore((s) => s.uid)
  const isAnonymous = usePlatformStore((s) => s.isAnonymous)
  const daily = usePlatformStore((s) => s.profile?.daily)
  const registered = !!uid && !isAnonymous
  // Flags only count for today; a stale date = a fresh (all-未完成) day.
  const today = daily?.date === todayStr() ? daily : undefined
  const doneCount = TASKS.filter((t) => !!today?.[t.key]).length
  const unpaid = registered ? 0 : doneCount * 5 // 訪客今天完成、等註冊才發的

  const askRegister = () => {
    sfx.click()
    onClose()
    useAppStore.getState().askUpgrade({
      msg: `註冊後就能領取今天每日任務的 ${unpaid} 💎，之後每天都能領。建議用 Google 登入，免記帳密。`,
    })
  }

  return (
    <Modal open={open} onClose={onClose} onBack={onClose} title={`每日任務（${doneCount} / ${TASKS.length}）`} width={430}>
      <div className="dt">
        <p className="dt-note">
          {registered
            ? '達成後自動於遊戲中發放鑽石,並彈窗提示;此處僅供查看進度。'
            : '訪客也會記錄進度,註冊後補發今天完成的鑽石。'}
        </p>
        <ul className="dt-list">
          {TASKS.map((t) => {
            const done = !!today?.[t.key]
            return (
              <li key={t.key} className={`dt-row${done ? ' dt-row--done' : ''}${!registered && done ? ' dt-row--guest' : ''}${registered || done ? '' : ' dt-row--locked'}`}>
                <span className="dt-row__label">{t.label}</span>
                <span className="dt-row__reward">
                  +5 <Diamond size={15} />
                </span>
                <span className="dt-row__status">{done ? (registered ? '✓ 已完成' : '✓ 註冊領') : '未完成'}</span>
              </li>
            )
          })}
        </ul>
        {!registered && unpaid > 0 && (
          <button type="button" className="dt-register" onClick={askRegister}>
            註冊領取今天的 {unpaid} <Diamond size={16} />
          </button>
        )}
        <p className="dt-foot">真人對戰 = 快速配對 或 對戰好友</p>
      </div>
    </Modal>
  )
}
