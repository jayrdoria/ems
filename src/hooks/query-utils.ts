import type { QueryClient, QueryKey } from "@tanstack/react-query";

/**
 * Invalidate after a mutation, cancelling any fetch already in flight first. A plain
 * invalidate joins an in-flight first load (no data yet) instead of refetching, so a fetch
 * that started before the mutation committed would win and hide the change.
 */
export async function refresh(qc: QueryClient, ...queryKeys: QueryKey[]): Promise<void> {
  await Promise.all(queryKeys.map((queryKey) => qc.cancelQueries({ queryKey })));
  await Promise.all(queryKeys.map((queryKey) => qc.invalidateQueries({ queryKey })));
}
