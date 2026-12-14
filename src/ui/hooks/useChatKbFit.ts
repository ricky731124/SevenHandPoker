import { useEffect, type RefObject } from 'react'

/**
 * 聊天視窗(大廳聊天室、私訊)手機打字中的「精簡模式」:訊息區高度 = 鍵盤上方可見區塞得下的量
 * (扣掉彈窗其餘部分)。鍵盤升降 / 可見區變動時重算,原本在最底的捲回最底。
 * kb = 觸控裝置 + 輸入框有 focus。
 */
export function useChatKbFit(listRef: RefObject<HTMLDivElement>, kb: boolean, atBottomRef: RefObject<boolean>): void {
  useEffect(() => {
    const list = listRef.current
    if (!kb || !list) { if (list) list.style.height = ''; return }
    const vv = window.visualViewport
    const fit = () => {
      const panel = list.closest('.modal__panel') as HTMLElement | null
      if (!panel) return
      const mw = parseFloat(getComputedStyle(panel).getPropertyValue('--fit')) || 1 // 彈窗放不下時的縮放(useFitHeight)
      // 鍵盤上方看得到的高度(畫布座標,platform/viewport.ts 算好的 --vvh)
      const visH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--vvh')) || vv?.height || window.innerHeight
      const avail = (visH * 0.92) / mw                          // 彈窗最多可用的高度(未縮放前的 px)
      // 彈窗裡訊息區以外的部分(輸入列/內距/框線)。用 scrollHeight(內容全高)，offsetHeight 會被 max-height 夾住而算錯。
      const others = panel.scrollHeight - list.offsetHeight
      list.style.height = `${Math.max(40, Math.min(360, Math.floor(avail - others - 2)))}px`
      if (atBottomRef.current) list.scrollTop = list.scrollHeight
    }
    fit()
    vv?.addEventListener('resize', fit)
    vv?.addEventListener('scroll', fit)
    window.addEventListener('resize', fit)
    return () => {
      vv?.removeEventListener('resize', fit)
      vv?.removeEventListener('scroll', fit)
      window.removeEventListener('resize', fit)
      list.style.height = ''
    }
  }, [kb, listRef, atBottomRef])
}
