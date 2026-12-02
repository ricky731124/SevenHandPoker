import { useMemo } from 'react'
import { usePlatformStore } from '../../state/platformStore'
import { computeDots, type Dots } from '../../state/dots'

/** 目前帳號的所有紅點(由 profile.seen 算,見 state/dots.ts)。 */
export function useDots(): Dots {
  const profile = usePlatformStore((s) => s.profile)
  return useMemo(() => computeDots(profile), [profile])
}
