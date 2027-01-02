import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { loadPythonFormatter } from './python-format.ts';
import { loadJavaScriptFormatter } from './javascript-format.ts';
import { toolScriptRuntime } from './ToolActivity.tsx';
import './styles.css';
import './box-focus.css';

// Initialize interactive features before accepting interactions. A failed optional
// dependency retains its normal fallback and may be retried when used.
void Promise.allSettled([import('jsxgraph'), loadPythonFormatter(), loadJavaScriptFormatter(), toolScriptRuntime.warm()]).then(() => {
  createRoot(document.getElementById('root')!).render(<App />);
});
