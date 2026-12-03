---
name: new-achievement
description: 新增成就的固定流程。使用者說「我要做成就 / 加一個成就 / 這個可以做成就嗎 / 幫我想 X 的成就」時使用:有點子 → 每個點子給名稱、徽章、門檻、判定文字、分類、要決定的事;沒點子 → 先列幾種做法讓使用者選。拍板後先寫文件(成就總表)再改程式,最後自測、同步總表。
---

# 新增成就

權威文件:
- **`docs/ACHIEVEMENTS.md` = 成就總表**(使用者直接對這份看)。中間 `AUTO` 區塊由程式產生(`npm run ach:doc`),`src/game/achCatalog.test.ts` 會檢查文件跟程式一致。
- `docs/ACHIEVEMENTS-IDEAS.md` = 還沒做的點子庫(做了就從這裡刪掉)。
- `docs/ACHIEVEMENTS-SPEC.md` = 系統本身的決定事項(階級、鑽石、紅點、通知…),加單一成就通常不用改。

**規矩**:使用者說「討論一下」或還在提案階段 → 只提案、等回覆,不動程式。有歧義先問。

## 0. 兩種開頭

- **使用者有點子**(一個或多個)→ 直接到第 2 步,每個點子一份提案。
- **使用者沒點子**(例:「我要做死神之眼的成就,但沒想法」)→ 先做第 1 步。

## 1. 沒點子:先列做法讓使用者選

- 針對主題(某張特殊卡、某個玩法、某種行為)列 **3~5 種「怎樣算達成」**,每種一行:條件、大概多難達成、線上做不做得到(guest 看不到對手手牌 / 牌堆 → 要靠房主判斷的標「難」)。
- 先看 `docs/ACHIEVEMENTS-IDEAS.md` 有沒有現成點子,有就一起列。
- 例(死神之眼):① 用了死神之眼那場獲勝 ② 翻開的牌堆裡有葫蘆以上 ③ 看完後那格對決贏了 ④ 單場翻開 2 堆以上。
- 使用者選了再進第 2 步。

## 2. 提案(每個點子一份)

動手前先**現抓**:`docs/ACHIEVEMENTS.md`(名稱、門檻、徽章欄)、`src/game/achievements.ts` 的 `ACHIEVEMENTS` / `ACH_BADGE`、特殊卡名稱(`specialCards.ts`)、限定房名稱(`limited.ts`)、boss / 關卡名稱(`campaign.ts`)。不要用記憶裡的舊資料。

每份提案包含:

1. **名稱 3~5 個**,每個附一句理由。**3~5 個字**(使用者不喜歡超過 5 個字);不能跟現有成就、特殊卡、限定房、關卡 / boss 撞名;成語、梗都可以。
2. **徽章 2~3 個方案**:一句話描述圖案(48×48 的小徽章,要一眼看得懂)。跟 `ACH_BADGE` 現有的圖案比對,不要重複;同類型成就可以相近,但要有區別。
3. **門檻**:列出同類型現有成就的門檻當對照,再給建議,說明為什麼(多難達成、一場最多能 +幾次)。常見的組:
   - 戰績場數 / 勝場:30 / 50 / 100 / 300 / 1000(或 600)
   - 連勝:3 / 5 / 10 / 15 / 25
   - 限定房勝場:5 / 15 / 40 / 80 / 150
   - 比分、特殊卡:5 / 10 / 30 / 50 / 100、3 / 5 / 10 / 30 / 60
   - 單場最佳(牌型):2 / 3 / 4、1 / 2 / 3
   - 收藏 / 主線:3 / 7 / 10 / 14 / 21
   - 隱藏成就:1 階、門檻 1
   - 新手成就:1 階
4. **文字草稿**:卡片描述(≤ 8 字)、判定說明(詳情彈窗,一兩句)、每階文字(例「贏 N 場」);隱藏的再給一句提示。
5. **建議分類**:戰績 / 比分 / 牌型 / 特殊 / 主線 / 收藏 / 社交 / 趣味。
6. **要使用者決定的事**(只列這個成就真的有歧義的):
   - 限定房算不算(`limitedOk`)
   - 對象:真人 / 電腦 / 主線(`scope`),快配人機算真人還是電腦
   - 對手中離、斷線判你贏算不算
   - 鬼牌、空白牌算不算;花色卡改出來的牌算不算;平手算不算
   - 算法:計次 / 單場最佳 / 連續 / 收集 / 現況
   - 要不要隱藏
   - 舊玩家:以前沒記的資料只能「上線後開始算」;能從帳號現況算的(例:擁有幾張)會自動補發
   - 線上做不做得到(guest 看得到嗎?要不要房主判斷)

多個點子時,最後附一張總表(名稱首選 / 分類 / 門檻 / 難度)方便使用者一次回覆。

## 3. 使用者拍板後:先寫文件

在 `docs/ACHIEVEMENTS.md` 的 `AUTO` 區塊**後面**加一段「## 施工中」,照總表同樣的欄位寫一列(名稱、卡片描述、判定說明、門檻、💎、每階文字、對象・算法、限定房、徽章)。這就是程式要做到的樣子。若有新的共通規則,補進「判定細節」。

## 4. 改程式

1. `src/game/achievements.ts`
   - `AchMetric` 加新的 metric、`METRIC_STAT_KEY` 對應到 stats key(帳號現況算的 → 加進 `PROFILE_METRICS`,值在 `src/state/achStats.ts` 算)。
   - `ACHIEVEMENTS` 加一筆(放在同分類的位置;欄位看 `AchFamily` 註解)。`limitedOk` 一定要明確決定。
   - `ACH_BADGE` 加徽章說明(總表的「徽章」欄)。
2. `src/ui/components/Badge.tsx`:畫徽章(參考同檔其他圖案的寫法;階級會自動換框色)。
3. 計數從哪裡來(挑一種):
   - **結算時算**(比分、這場有沒有…):`src/game/achRules.ts` 的 `matchEndIncrements`(純函式)+ `achTracker.ts` 記這場需要的狀態。中離判勝要不要算看 `natural`。
   - **對局中發生就算**(某次換牌、某次對決…):`achTracker.observeEngine` 比對前後盤面,回傳 stats key → `reportAchEvents`(先記記憶體,跨門檻才立刻寫)。
   - **戰績類**:`platformStore.recordMatchResult`。
   - **送出那手就算**(牌型):`gameStore.reportPickHandType`。
   - **帳號現況**:`achStats.ts` + `PROFILE_METRICS`(profile 一變就判,舊玩家自動補發)。
   - **跟特殊卡有關**:照 `docs/ACHIEVEMENTS.md`「新特殊卡要做成就時的踩雷清單」(單機 / 房主、guest 兩條路都要 `noteSpecial`;guest 盤面 seed 是 0;用完清旗標)。
4. 單元測試:`src/game/achRules.test.ts` / `src/state/achTracker.test.ts` 加這個成就的條件(會算、不會算、邊界)。

## 5. 同步總表

- `npm run ach:doc` → 重產 `docs/ACHIEVEMENTS.md` 的 `AUTO` 區塊,確認新的那列跟「施工中」寫的一致,然後把「施工中」那段刪掉。
- 從 `docs/ACHIEVEMENTS-IDEAS.md` 刪掉做掉的點子;特殊卡成就要更新「每張卡的成就現況」表。

## 6. 自測(交付前自己做,不要叫使用者測)

- `npx tsc -b`、`npx vitest run` 全綠(含 `achCatalog.test.ts`)。
- 瀏覽器(`preview_start shp-dev`,用訪客測試帳號,**不要建真帳號、不要輸入密碼**):
  - 把 stats 寫到「門檻 − 1」(`platform/profile.ts` 的 `writeMatchRecord`),走真的程式路徑觸發一次(`__platform.getState().recordMatchResult(...)`、`__game.setState({ engine })` 餵前後盤面、`noteSpecial`…),確認 `profile.unlocked.achievements` 跳階、通知有跳。
  - 再測「不該算」的情況(輸了、中離、限定房、鬼牌…依這個成就的規則)。
  - 線上有關的:開兩個分頁(`http://localhost:5183` 房主 + `http://[::1]:5183` 客人),走介面「開始遊戲 → 建立房間 / 加入房間」實打,房主、客人各觸發一次。
  - 成就頁、詳情彈窗、徽章圖親眼看一次(截圖給使用者看徽章)。
- **測完清資料**:測試帳號的 stats / 成就 / achAt 清掉;朋友房實打會留下 `replays/`(公開精華)、`userReplays/`、`liveIndex/`,一筆一筆 `remove()`(多路徑 update 會被規則擋)。

## 7. 收尾

- 照上版口令:「推測試」= `node scripts/deploy-test.mjs`;「推正式 / 直接上版」才 commit + push(push 前 `npx tsc -b --force` + `npm run build`)。
- 更新 memory `shp-achievements-plan.md`。

## 坑

- 線上 guest 的盤面 seed 一律是 0,判斷「新的一局」不能只看 seed(`achTracker.isNewMatch`)。
- 結算的成就計數要在 `recordMatchResult` 的第一個 `await` **之前**拿(`takeMatchEnd`),之後 engine 可能已經換成下一局。
- 開 app 補判上次關分頁的那場(`silentDaily`)不算這場的成就計數,只記戰績。
- 改成就名稱 / 文字 → 一定要跑 `npm run ach:doc`,不然 `achCatalog.test.ts` 會失敗。
- Bash 工具碰到中文多的指令常失敗,改用 Edit / PowerShell。
