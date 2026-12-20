/**
 * Confidence calibration (Spec 02 §8.2, Q17): the lowest threshold at which the items with confidence at or above
 * it are at least 95 % type-correct. The chosen value goes into `llm.confidence_threshold` through a migration.
 */
export interface CalibrationItem {
  confidence: number;
  correct: boolean;
}

export interface Calibration {
  /** null when no threshold reaches the target. */
  threshold: number | null;
  target: number;
  /** Items at or above the threshold. */
  accepted: number;
  /** Their type accuracy. */
  accuracy: number | null;
  /** accepted / all items. */
  coverage: number | null;
  /** Accuracy at each distinct confidence, for the report. */
  curve: Array<{ threshold: number; accepted: number; accuracy: number }>;
}

export function calibrate(items: CalibrationItem[], target = 0.95): Calibration {
  const candidates = [...new Set(items.map((i) => i.confidence))].sort((a, b) => a - b);
  const curve = candidates.map((t) => {
    const above = items.filter((i) => i.confidence >= t);
    return {
      threshold: t,
      accepted: above.length,
      accuracy: above.filter((i) => i.correct).length / above.length,
    };
  });
  const best = curve.find((c) => c.accuracy >= target) ?? null;
  return {
    threshold: best?.threshold ?? null,
    target,
    accepted: best?.accepted ?? 0,
    accuracy: best?.accuracy ?? null,
    coverage: best && items.length ? best.accepted / items.length : null,
    curve,
  };
}
