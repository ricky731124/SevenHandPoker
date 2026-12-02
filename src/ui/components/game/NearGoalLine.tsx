import { usePlatformStore } from '../../../state/platformStore'
import { TIER_NAME_ZH, getAchievement, type AchTier } from '../../../game/achievements'
import Badge from '../Badge'

/**
 * 結算畫面一行「快要達成」(ACHIEVEMENTS-SPEC §6):離下一階最近、剩不到 30% 的那個成就。
 * 資料由 recordMatchResult 算好放在 platformStore.lastMatchGoal;沒有就不顯示。
 */
export default function NearGoalLine() {
  const goal = usePlatformStore((s) => s.lastMatchGoal)
  const fam = goal ? getAchievement(goal.id) : undefined
  if (!goal || !fam) return null
  return (
    <p
      style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        gap: 6,
        margin: '4px 0 0',
        fontSize: 13.5,
        fontWeight: 700,
        color: 'var(--parch-muted)',
        whiteSpace: 'nowrap',
      }}
    >
      <Badge icon={fam.icon} tier={goal.nextTier as AchTier} size={20} animate={false} />
      <span>
        快要達成：{fam.name}　{TIER_NAME_ZH[goal.nextTier]}（{goal.value}/{goal.next}）
      </span>
    </p>
  )
}
