// 重新產生成就總表 docs/ACHIEVEMENTS.md 的自動區塊(程式 → 文件)。用法:npm run ach:doc
// 實際產生邏輯在 src/game/achCatalog.ts;這裡只是帶環境變數跑那支測試(它在 ACH_DOC_WRITE=1 時改寫文件)。
import { spawnSync } from 'node:child_process'

const r = spawnSync('npx', ['vitest', 'run', 'src/game/achCatalog.test.ts'], {
  stdio: 'inherit',
  shell: true,
  env: { ...process.env, ACH_DOC_WRITE: '1' },
})
process.exit(r.status ?? 1)
