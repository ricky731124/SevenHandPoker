import { useEffect } from 'react'
import { useAppStore } from '../../state/appStore'
import { useGameStore } from '../../state/gameStore'
import { preloadMusic, sceneFor, setScene, setThemeMusic } from '../../audio/music'
import { useTheme } from '../../state/themeStore'

/** 依目前畫面決定背景音樂場景(App 掛一次);對照規則見 audio/music.ts 的 sceneFor。 */
export function useMusicScene(): void {
  const screen = useAppStore((s) => s.screen)
  const spectating = useAppStore((s) => !!s.spectateCode)
  const replaying = useAppStore((s) => !!s.replayData)
  const pendingCampaign = useAppStore((s) => s.pendingGame?.campaignSubId ?? null)
  const hasPending = useAppStore((s) => !!s.pendingGame)
  const storeCampaign = useGameStore((s) => s.campaignSubId ?? null)
  // pendingGame 每次開局都會被覆寫 → 以它為準;重整續玩等沒有 pendingGame 的情況才看 gameStore
  const campaign = hasPending ? !!pendingCampaign : !!storeCampaign
  const themeMusic = useTheme().music ?? null

  // 主題的專屬主畫面曲 → 要比 setScene 先設,開場第一首就放對的
  useEffect(() => {
    setThemeMusic(themeMusic)
  }, [themeMusic])

  useEffect(() => {
    setScene(sceneFor({ screen, spectating, replaying, campaign }))
  }, [screen, spectating, replaying, campaign])

  // 進主線地圖就先抓 boss 曲(只抓壓縮檔)
  useEffect(() => {
    if (screen === 'campaign' || screen === 'campaignStages') preloadMusic('boss')
  }, [screen])
}
