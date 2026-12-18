/** Zero-cost demo fault-injection registry (phase 6, ?demo=1).
 *
 * Farmer code (`api.ts`) consults `fireDemoFault()` before every request.
 * With no hook registered the call is a single null check - builds without
 * `?demo=1` pay effectively nothing (the hook only exists once
 * `DemoToolbar` mounts, itself behind a React.lazy gate).
 *
 * The hook runs entirely client-side: it can only affect THIS browser's
 * own requests (simulated offline / simulated 503). Server-side auth,
 * idempotency and rate limits are untouched by design.
 */

export interface FaultContext {
  url: string;
  method: string;
}

export type FaultDecision =
  | null // no demo active -> proceed with the real fetch
  | { kind: "offline" } // simulate a network failure (nothing leaves the browser)
  | { kind: "status503" }; // answer the caller with a synthetic 503

export type FaultHook = (ctx: FaultContext) => FaultDecision;

let hook: FaultHook | null = null;

/** Called by DemoToolbar on mount/toggle change; null unregisters. */
export function setDemoFaultHook(fn: FaultHook | null): void {
  hook = fn;
}

/** Read-only probe for tests: is a demo hook registered? */
export function hasDemoFaultHook(): boolean {
  return hook !== null;
}

/** Fast path: returns null immediately unless DemoToolbar registered a hook. */
export function fireDemoFault(ctx: FaultContext): FaultDecision {
  return hook ? hook(ctx) : null;
}
