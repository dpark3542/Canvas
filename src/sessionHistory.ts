type Direction = -1 | 1;
type Step = { path: string; from: number; to: number };
const limit = 100;

/** Canvas visits are local to this tab, not browser URLs or Codex history. */
export class SessionHistory {
  private visits: string[] = [];
  private position = -1;

  visit(path: string) {
    if (this.visits[this.position] === path) return;
    this.visits = [...this.visits.slice(0, this.position + 1), path].slice(-limit);
    this.position = this.visits.length - 1;
  }

  move(direction: Direction, available: (path: string) => boolean): Step | undefined {
    const from = this.position;
    for (let to = from + direction; to >= 0 && to < this.visits.length; to += direction) {
      const path = this.visits[to];
      if (path !== this.visits[from] && available(path)) {
        this.position = to;
        return { path, from, to };
      }
    }
  }

  restore(step: Step) {
    if (this.position === step.to && this.visits[step.to] === step.path) this.position = step.from;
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
