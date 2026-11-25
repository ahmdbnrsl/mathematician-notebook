/**
 * Shared frontend single-slot admission coordinator for Python and Lean execution.
 *
 * The native host remains the authoritative global admission boundary; this synchronous
 * ref-backed React coordinator prevents overlapping UI submissions across Python and Lean
 * and provides truthful cross-language busy messages.
 */

import { useCallback, useMemo, useRef, useState } from 'react';

export type ExecutionLanguage = 'python' | 'lean';

export interface ActiveExecutionSlot {
  readonly language: ExecutionLanguage;
  readonly key: string;
  readonly requestId: string;
}

export interface SharedExecutionSlotController {
  readonly activeSlot: ActiveExecutionSlot | null;
  readonly tryAcquire: (slot: ActiveExecutionSlot) => boolean;
  readonly release: (requestId: string) => void;
}

export function useSharedExecutionSlot(): SharedExecutionSlotController {
  const [activeSlot, setActiveSlot] = useState<ActiveExecutionSlot | null>(null);
  const slotRef = useRef<ActiveExecutionSlot | null>(null);

  const tryAcquire = useCallback((slot: ActiveExecutionSlot): boolean => {
    if (slotRef.current !== null) return false;
    const frozen = Object.freeze({ ...slot });
    slotRef.current = frozen;
    setActiveSlot(frozen);
    return true;
  }, []);

  const release = useCallback((requestId: string) => {
    if (slotRef.current?.requestId !== requestId) return;
    slotRef.current = null;
    setActiveSlot(null);
  }, []);

  return useMemo(
    () =>
      Object.freeze({
        activeSlot,
        tryAcquire,
        release,
      }),
    [activeSlot, tryAcquire, release],
  );
}
