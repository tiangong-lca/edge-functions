type ResultIdentity = { result_id: string; computed_at: string };
export type LatestSingleSolveRow = ResultIdentity & { amount: number };

type SingleLookup = () => Promise<
  { ok: true; row: LatestSingleSolveRow | null } | { ok: false; error: string }
>;

// A unit query must not inherit an amount or identity from the user's solve history.
export async function resolveProcessImpacts(
  allUnit: ResultIdentity,
  unitValues: number[],
  allowFallback: boolean,
  lookup: SingleLookup,
) {
  if (allowFallback) {
    const single = await lookup();
    if (single.ok && single.row) {
      const latest = single.row;
      const unitTime = Date.parse(allUnit.computed_at);
      const singleTime = Date.parse(latest.computed_at);
      if (Number.isFinite(singleTime) && (!Number.isFinite(unitTime) || singleTime >= unitTime)) {
        const values = unitValues.map((value) => value * latest.amount);
        if (!values.every(Number.isFinite)) {
          return { ok: false, error: 'non_finite_process_impact' } as const;
        }
        return {
          ok: true,
          source: 'fallback_solve_one',
          resultId: latest.result_id,
          computedAt: latest.computed_at,
          scale: latest.amount,
          values,
        } as const;
      }
    }
  }
  return {
    ok: true,
    source: 'all_unit',
    resultId: allUnit.result_id,
    computedAt: allUnit.computed_at,
    values: unitValues,
  } as const;
}
