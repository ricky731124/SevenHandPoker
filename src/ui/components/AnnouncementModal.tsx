import { useState } from 'react'
import Modal from './Modal'
import { ANNOUNCEMENTS } from '../announcements'
import { sfx } from '../../audio/sfx'
import { ThemeOffer } from './ThemeShop'
import { getTheme, type Theme } from '../theme/themes'
import './AccountButton.css'

/**
 * 公告彈窗 — 手風琴:日期項目愈新愈上、開一關一、進來預設展開第一筆;
 * 最下方「特別感謝」固定展開,用於維護例程/相關公告。
 * 12/14 使用者:公告鈕從主畫面搬到進入頁(Splash)左上 → 這個彈窗獨立出來給 Splash 用。
 */
export default function AnnouncementModal({ open, onClose, scrimClass }: { open: boolean; onClose: () => void; scrimClass?: string }) {
  // Accordion: which dated entry is open (single-open; -1 = all collapsed). 每次打開都回到第一筆。
  const [idx, setIdx] = useState(0)
  // 公告裡的〔搶先看〕→ 主題全螢幕預覽(蓋在公告上面,關掉回到公告)
  const [peek, setPeek] = useState<Theme | null>(null)
  const close = () => {
    onClose()
    setIdx(0)
  }
  return (
    <>
    <ThemeOffer theme={peek} onClose={() => setPeek(null)} />
    <Modal open={open} onClose={close} onBack={close} title={<><span className="announce-title-ico">📢</span> 更新公告</>} width={560} panelClass="modal__panel--announce" scrimClass={scrimClass}>
      <div className="announce">
        {ANNOUNCEMENTS.map((a, i) => {
          const isOpen = idx === i
          return (
            <div key={a.date} className={`announce__item${isOpen ? ' announce__item--open' : ''}`}>
              <button type="button" className="announce__toggle" onClick={() => { sfx.click(); setIdx(isOpen ? -1 : i) }}>
                <span className="announce__date">{a.date}</span>
                <span className="announce__chev" aria-hidden>{isOpen ? '▾' : '▸'}</span>
              </button>
              {isOpen && (
                <ol className="announce__list">
                  {a.items.map((it, k) =>
                    typeof it === 'string' ? (
                      <li key={k}>{it}</li>
                    ) : (
                      <li key={k}>
                        {it.text}
                        <button type="button" className="announce__peek" onClick={() => { sfx.click(); setPeek(getTheme(it.previewTheme)) }}>
                          {it.label ?? '搶先看'} ›
                        </button>
                      </li>
                    ),
                  )}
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
    </>
  )
}
