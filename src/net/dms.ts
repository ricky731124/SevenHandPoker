import { ref, onValue, push, query, limitToLast, serverTimestamp, set, update } from 'firebase/database'
import { getDb } from './firebase'
import { DM_KEEP, DM_TEXT_MAX, dmConvId, type DmMsg } from '../game/dmLogic'

/**
 * 好友私訊資料層(FRIENDS-SPEC §8.4)。純邏輯在 src/game/dmLogic.ts。
 *
 * 節點:
 *   dms/{convId}/{pushId}  = { f: 發話人 uid, t?: 文字(≤60), s?: 貼圖 id, ts }
 *                            convId = 兩人 uid 排序後用 "_" 接起來;只有兩個當事人讀寫得到,而且要是好友才能新增
 *   dmRead/{uid}/{peer}    = 我讀到對方哪則(那則的 ts)→ 算未讀
 * 每段對話只留最近 DM_KEEP 則:送出時順手刪掉最舊的(訂閱多拿幾則當緩衝,兩邊同時送也不會一直累積)。
 */

const r = (path: string) => ref(getDb(), path)
const root = () => ref(getDb())

/** 訂閱一段對話(最近 DM_KEEP + 5 則,畫面只顯示最後 DM_KEEP 則)。 */
export function subscribeConv(me: string, peer: string, cb: (msgs: DmMsg[]) => void): () => void {
  return onValue(
    query(r(`dms/${dmConvId(me, peer)}`), limitToLast(DM_KEEP + 5)),
    (snap) => {
      const out: DmMsg[] = []
      snap.forEach((c) => {
        const v = c.val() as Partial<DmMsg> | null
        if (v && typeof v.f === 'string') out.push({ id: c.key!, f: v.f, t: v.t, s: v.s, ts: typeof v.ts === 'number' ? v.ts : 0 })
      })
      cb(out)
    },
    () => cb([]),
  )
}

/** 訂閱我所有的「讀到哪」 */
export function subscribeDmRead(me: string, cb: (m: Record<string, number>) => void): () => void {
  return onValue(r(`dmRead/${me}`), (s) => cb((s.val() ?? {}) as Record<string, number>), () => cb({}))
}

/**
 * 送一則私訊。`current` = 畫面上現在這段對話(訂閱拿到的,舊→新):超過 DM_KEEP - 1 則的最舊幾則
 * 跟新訊息同一次寫入刪掉 → 加上新的剛好留 DM_KEEP 則。
 */
export async function sendDm(me: string, peer: string, body: { t?: string; s?: string }, current: DmMsg[]): Promise<void> {
  const conv = dmConvId(me, peer)
  const key = push(r(`dms/${conv}`)).key!
  const msg: Record<string, unknown> = { f: me, ts: serverTimestamp() }
  if (body.s) msg.s = body.s
  else msg.t = (body.t ?? '').slice(0, DM_TEXT_MAX)
  const upd: Record<string, unknown> = { [`dms/${conv}/${key}`]: msg }
  const extra = current.length - (DM_KEEP - 1)
  for (let i = 0; i < extra; i++) upd[`dms/${conv}/${current[i].id}`] = null
  await update(root(), upd)
}

/** 標記讀到 ts(那段對話最新一則的時間) */
export async function markDmRead(me: string, peer: string, ts: number): Promise<void> {
  await set(r(`dmRead/${me}/${peer}`), ts)
}

/** 刪好友時一起清掉的路徑(雙方對話 + 雙方讀到哪),給 removeFriend 併進同一次寫入。 */
export function dmWipePaths(me: string, peer: string): Record<string, null> {
  return {
    [`dms/${dmConvId(me, peer)}`]: null,
    [`dmRead/${me}/${peer}`]: null,
    [`dmRead/${peer}/${me}`]: null,
  }
}
