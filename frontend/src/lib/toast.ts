/** Zero-dependency toast bus. One host subscribes; callers emit. */

export interface Toast {
  id: number;
  message: string;
  tone: "ok" | "err";
}

type Listener = (toasts: Toast[]) => void;

let seq = 0;
let current: Toast[] = [];
const listeners = new Set<Listener>();

function publish() {
  const snapshot = current;
  for (const fn of listeners) fn(snapshot);
}

export function emitToast(message: string, tone: Toast["tone"] = "ok"): void {
  const id = ++seq;
  current = [...current, { id, message, tone }];
  publish();
  setTimeout(() => {
    current = current.filter((t) => t.id !== id);
    publish();
  }, 4000);
}

export function subscribeToasts(fn: Listener): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}
