import { Component, type ReactNode } from 'react';

// A failed lazy renderer (e.g. a missing Vite chunk) must not unmount the
// conversation or the composer. Keep the original text readable without it.
export class MarkdownRenderBoundary extends Component<{ children: ReactNode; text: string }, { error?: string }> {
  state: { error?: string } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : 'Unknown renderer error.' };
  }

  render() {
    if (this.state.error === undefined) return this.props.children;
    return <div className="markdown markdown-render-error">
      <details>
        <summary>Couldn’t render this message</summary>
        <code>{this.state.error}</code>
      </details>
      <div className="markdown-render-source">{this.props.text}</div>
    </div>;
  }
}
