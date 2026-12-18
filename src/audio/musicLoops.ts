// 由 scripts/build-music.mjs 產生,勿手改(重跑腳本會覆蓋)。
// loopStart / loopEnd 單位:秒,給 AudioBufferSourceNode.loopStart / loopEnd。
export const MUSIC_LOOPS: Record<string, { src: string; loopStart: number; loopEnd: number }> = {
  "lobby": {
    "src": "music/lobby.mp3",
    "loopStart": 0.5,
    "loopEnd": 60.874104
  },
  "boss": {
    "src": "music/boss.mp3",
    "loopStart": 0.5,
    "loopEnd": 61.776599
  },
  "duel-night": {
    "src": "music/duel-night.mp3",
    "loopStart": 0.5,
    "loopEnd": 47.91898
  },
  "duel-day": {
    "src": "music/duel-day.mp3",
    "loopStart": 0.5,
    "loopEnd": 39.611111
  },
  "lobby-xmas": {
    "src": "music/lobby-xmas.mp3",
    "loopStart": 0.5,
    "loopEnd": 40.827279
  }
}
