import { aiPick } from './ai'
import { bossChooseSpecial, type BossRuntime } from './bossAI'
import { fireChooseSpecial, fireLearn, suitPlayCheck, type FireDecision } from './fireAI'
import { defaultLimitedBrain } from './limitedAI'
import { getSpecialCard, type SpecialCardId } from './specialCards'
import { otherPlayer, peekNextDraw, type GameState, type PlayerId } from './state'

/**
 * 人機「這回合要不要用特殊卡」——遊戲畫面(gameStore.aiMaybeSpecial)和大廳表演賽(exhibition.ts)共用。
 * 只做決定,不碰畫面 / 音效 / 棋譜。呼叫前請自己確認:特殊房、輪到 ai 選牌、這回合還沒用過。
 *
 *  - 火力全開 → fireAI(帶 5 用 3)。
 *  - 有大腦(主線 boss / 快配人機 / 表演賽人機)→ bossChooseSpecial(主線有招牌卡)。
 *  - 沒大腦(特殊房對戰電腦)→ 同一套用卡,但花色卡只在「換完這手就出那個同花」時用(2026-10-31)。
 * 回傳 null = 這回合不用;花色卡可能帶 thenPick(這手要出的牌已經決定好)。
 */
export function decideAiSpecial(
  engine: GameState,
  ai: PlayerId,
  loadout: SpecialCardId[],
  boss: BossRuntime | null,
): FireDecision | null {
  if (engine.mode === 'fire') return fireChooseSpecial(engine, ai, loadout, boss ?? defaultLimitedBrain('fire'))
  if (boss) return bossChooseSpecial(engine, ai, loadout, boss.profile, { signature: boss.signature })
  const d = bossChooseSpecial(engine, ai, loadout)
  if (d?.targetIds && getSpecialCard(d.card)?.suit) {
    return suitPlayCheck(engine, ai, d.card, d.targetIds, (after) => aiPick(after, ai))
  }
  return d
}

/**
 * 人機用完卡之後「合法學到的東西」(資訊卡強化打法 #5):讓我看看 → 看過對手手牌;偷窺 → 知道下次補什麼;
 * 火力全開另有 fireLearn(強迫更新會讓看過的手牌作廢)。其他卡不改大腦。
 */
export function aiLearn(boss: BossRuntime, card: SpecialCardId, next: GameState, ai: PlayerId): BossRuntime {
  if (next.mode === 'fire') return fireLearn(boss, card, next, ai)
  if (card === 'spy') return { ...boss, spySeen: true, spyHand: next.hands[otherPlayer(ai)] }
  if (card === 'peek') return { ...boss, peekDraw: peekNextDraw(next, ai) }
  return boss
}
