type Direction = -1 | 1;
type SessionVisit = { trail: string; position: number };
const storageKey = 'canvas:session-visits';

/** Mirror successful Canvas visits into same-document browser history. */
export class SessionHistory {
  private readonly trail: string;
  private visits: string[] = [];
  private position = -1;

  constructor() {
    this.trail = crypto.getRandomValues(new Uint32Array(4)).join('.');
    try {
      const entry = history.state?.canvasSessionVisit as SessionVisit | undefined;
      const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
      if (entry && saved?.trail === entry.trail && typeof saved.trail === 'string' &&
          Array.isArray(saved.visits) && saved.visits.every((path: unknown) => typeof path === 'string') &&
          Number.isSafeInteger(entry.position) && saved.visits[entry.position]) {
        this.trail = saved.trail;
        this.visits = saved.visits;
        this.position = entry.position;
      }
    } catch { /* A private or storage-restricted tab can still navigate. */ }
  }

  get current() { return this.position; }

  visit(path: string) {
    if (this.visits[this.position] === path) return;
    const initial = this.position === -1;
    this.visits.splice(++this.position, Infinity, path);
    const state = { canvasSessionVisit: { trail: this.trail, position: this.position } };
    if (initial) history.replaceState(state, '');
    else history.pushState(state, '');
    try { sessionStorage.setItem(storageKey, JSON.stringify({ trail: this.trail, visits: this.visits })); }
    catch { /* Keep the live trail when storage is unavailable. */ }
  }

  index(state: { canvasSessionVisit?: SessionVisit } | null) {
    const entry = state?.canvasSessionVisit;
    if (entry?.trail === this.trail && this.visits[entry.position]) return entry.position;
  }

  path(position: number) { return this.visits[position]; }
  select(position: number) { this.position = position; }

  next(direction: Direction, available: (path: string) => boolean, from = this.position) {
    for (let to = from + direction; to >= 0 && to < this.visits.length; to += direction) {
      const path = this.visits[to];
      if (path !== this.visits[this.position] && available(path)) return to;
    }
  }
}

export function listenForSessionMouseButtons(navigate: (direction: Direction) => void) {
  const intercept = (event: MouseEvent) => {
    if (event.button !== 3 && event.button !== 4) return;
    if (event.altKey || event.ctrlKey || event.shiftKey || event.metaKey) return;
    // Suppress the browser's document-level navigation, even at the end of
    // Canvas's trail. Use one event to move; suppress the remaining phases.
    event.preventDefault();
    if (event.type === 'mousedown') navigate(event.button === 3 ? -1 : 1);
  };
  const phases = ['mousedown', 'mouseup', 'auxclick'] as const;
  phases.forEach(phase => window.addEventListener(phase, intercept, true));
  return () => phases.forEach(phase => window.removeEventListener(phase, intercept, true));
}
