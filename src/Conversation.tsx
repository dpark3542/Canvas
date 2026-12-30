import { useToolRenderingRules } from './ToolRenderingScope.tsx';
import { reasoningSummaryRows } from './reasoning.ts';
import { workspaceFileLink } from './workspaceFileLink';
import { createContext, useContext, Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { createPortal } from 'react-dom';
import { Streamdown, defaultComponents, defaultRehypePlugins, defaultRemarkPlugins, extractTableDataFromElement, tableDataToMarkdown, useIsCodeFenceIncomplete, StreamdownContext, type Components } from 'streamdown';
import type { Root, RootContent } from 'hast';
import { code } from '@streamdown/code';
import { createMathPlugin } from '@streamdown/math';
import 'katex/dist/katex.min.css';
import { messageText, visibleMessages, type Bookmark, type HistoryPage, type HistoryPosition, type Message, type PromptAnnotation, type ReviewAnnotation, type TextBlock, type Transcript } from '../shared.ts';
import { ActivityStack, Disclosure, ToolHeadline, ToolBlock, ToolCallDuration, ToolOutput, ToolIcon, useLiveToolPresentation } from './ToolActivity.tsx';
import { activityDuration, shellCommandLabel, integrationFor, integrationLabel, toolIntegration, toolArguments, toolState, type ToolCall } from './activity.ts';
import { formatDuration } from './duration.ts';
import { capabilityEnd, capabilityTokenEnd, capabilityToken, type CapabilityTag } from '../capabilities.ts';
import { MarkdownRenderBoundary } from './MarkdownRenderBoundary.tsx';
import { Annotations } from './Annotations.tsx';
import { AnnotationMath } from './AnnotationMath.tsx';
import type { Annotation } from './annotations.ts';
import { assistantStatus, conversationTurns, messageKey, checklistRowDuration, visibleActivitySteps, rendersToolResult, workState, type ActivityGroup, type ActivityStep, type AssistantEntry, type ConversationWork, type WorkState } from './turns.ts';
import { Icon } from './Icon.tsx';
import { StatusBadge } from './StatusBadge.tsx';
import { McpIconScope, McpServerIcon, useMcpToolTitle } from './McpServerIcon.tsx';
import { useLiveToolTransition, useLiveWorkMotion } from './live-work-motion.ts';
import { focusLiveTool } from './box-focus.ts';
import { CopyButton } from './CopyButton.tsx';
import { remarkPendingImages } from './streaming-images.ts';
import { EmbeddedImage } from './EmbeddedImage.tsx';
import { EmbeddedVideo, isWorkspaceVideoPath, WorkspaceVideo } from './WorkspaceVideo.tsx';
import { Tikz } from './Tikz.tsx';
import { JsxGraph } from './JsxGraph.tsx';
import { MermaidDiagram } from './Mermaid.tsx';

const textPlugins = { code, math: createMathPlugin({ singleDollarTextMath: true }) };
const plugins = { ...textPlugins, renderers: [{ language: 'mermaid', component: MermaidDiagram }, { language: 'tikz', component: Tikz }, { language: 'jsxgraph', component: JsxGraph }] };
const markdownControls = { code: { copy: false, download: false }, table: false, image: false, mermaid: { copy: false, download: false, fullscreen: false, panZoom: true } } as const;
export type BookmarkControl = { source: string; legacySource?: string; marked: Set<string>; onToggle: (bookmark: Bookmark) => void };

function escaped(value: string, index: number) {
  let count = 0;
  for (let cursor = index - 1; cursor >= 0 && value[cursor] === '\\'; cursor--) count++;
  return count % 2 === 1;
}
function closingDelimiter(value: string, from: number, delimiter: string) {
  for (let index = from; index < value.length - 1; index++) {
    if (value.startsWith(delimiter, index) && !escaped(value, index)) return index;
  }
  return -1;
}
// Agent responses commonly use LaTeX's `\\(...\\)` and `\\[...\\]` delimiters,
// while remark-math intentionally only recognizes dollar delimiters. Normalize
// complete delimiters before Markdown consumes their backslash escapes, leaving
// inline/fenced code untouched.
function normalizeMathSegment(value: string) {
  let result = '';
  for (let index = 0; index < value.length;) {
    if (value[index] === '`') {
      let length = 1;
      while (value[index + length] === '`') length++;
      const marker = '`'.repeat(length), end = value.indexOf(marker, index + length);
      if (end < 0) return result + value.slice(index);
      result += value.slice(index, end + length); index = end + length; continue;
    }
    const dollars = value.startsWith('$$', index) && value[index - 1] !== '$' && value[index + 2] !== '$' && !escaped(value, index);
    const display = dollars || (value.startsWith('\\[', index) && !escaped(value, index));
    const inline = value.startsWith('\\(', index) && !escaped(value, index);
    if (!display && !inline) { result += value[index++]; continue; }
    const delimiter = dollars ? '$$' : display ? '\\]' : '\\)';
    const end = closingDelimiter(value, index + 2, delimiter);
    if (end < 0) { result += value[index++]; continue; }
    const body = value.slice(index + 2, end);
    const source = body.trim();
    if (!source) { result += value.slice(index, end + 2); index = end + 2; continue; }
    if (display || source.includes('\n')) {
      const lineStart = value.lastIndexOf('\n', index) + 1;
      const lineEnd = value.indexOf('\n', end + 2);
      const indent = value.slice(lineStart, index);
      const ownLine = /^[ \t]*$/.test(indent) && /^\s*$/.test(value.slice(end + 2, lineEnd < 0 ? value.length : lineEnd));
      if (ownLine) {
        // The opening delimiter's indentation is already in result. Keep the
        // body and closing delimiter in the same Markdown list item.
        const lines = body.split('\n').map(line => line.startsWith(indent) ? line.slice(indent.length) : line);
        const indented = lines.join('\n').trim().split('\n').map(line => indent + line).join('\n');
        result += `$$\n${indented}\n${indent}$$`;
      } else result += `\n\n$$\n${source}\n$$\n\n`;
    } else result += `$${source}$`;
    index = end + 2;
  }
  return result;
}
function normalizeMarkdownSource(value: string, userAuthored: boolean) {
  let result = '', plain = '', fence: string | undefined;
  let pastedFence = false;
  const lines = value.match(/[^\n]*(?:\n|$)/g) ?? [];
  const fenceLine = /^([ 	]*)(`{3,}|~{3,})/;
  // For a user fence after prose, require a matching standalone closer.
  // Leave inline code spans and the agent's Markdown alone.
  const nextFence: number[] = [];
  for (let i = lines.length - 1, next = lines.length; userAuthored && i >= 0; i--) {
    nextFence[i] = next;
    if (fenceLine.test(lines[i])) next = i;
  }
  const lastContent = lines.findLastIndex(line => !!line.trim());
  function appendPastedLine(line: string) {
    // A paste can leave the closing ticks glued to the last line as well.
    // The caller limits this to user-paste shorthand.
    const closing = /(`{3,})[ \t]*(\r?\n)?$/.exec(line);
    if (!closing || closing.index === 0 || escaped(line, closing.index) || closing[1].length !== fence?.length) {
      result += line;
      return;
    }
    const newline = closing[2] ?? '\n';
    result += line.slice(0, closing.index) + newline + fence + (closing[2] ?? '');
    fence = undefined;
    pastedFence = false;
  }
  for (const [index, line] of lines.entries()) {
    if (!line) continue;
    const opening = fenceLine.exec(line);
    if (userAuthored && !fence && !opening) {
      const inline = /^([^`\\]+?(?:[ \t]|:))(`{3,})([^`]*)(?:\r?\n)$/.exec(line);
      if (inline) {
        const [, before, marker, first] = inline;
        const closingLine = lines[nextFence[index]] ?? '';
        const closing = fenceLine.exec(closingLine);
        if (closing && closing[2][0] === '`' && closing[2].length >= marker.length && !closingLine.slice(closing[0].length).trim()) {
          result += normalizeMathSegment(plain + before.trimEnd()) + '\n\n' + marker + '\n';
          plain = '';
          fence = marker;
          if (first.trim()) result += first + '\n';
          continue;
        }
      }
    }
    if (opening) {
      const [prefix, indent, marker] = opening;
      if (!fence) {
        result += normalizeMathSegment(plain);
        plain = '';
        fence = marker;
        // User fences are untyped. Preserve that entire first line as
        // source instead of passing it to Markdown as a language or title.
        const first = line.slice(prefix.length);
        if (userAuthored && first.trim()) {
          result += prefix + '\n';
          pastedFence = marker[0] === '`';
          if (pastedFence) appendPastedLine(indent + first);
          else result += indent + first;
          continue;
        }
      } else if (marker[0] === fence[0] && marker.length >= fence.length && !line.slice(prefix.length).trim()) {
        fence = undefined;
        pastedFence = false;
      }
      result += line; continue;
    }
    // A plain opening line can also be followed by a paste with the closing
    // ticks attached. Only accept that form at the end of the message; in a
    // normally closed block, trailing ticks may belong to the source.
    if (pastedFence || (userAuthored && fence?.[0] === '`' && index === lastContent)) appendPastedLine(line);
    else if (fence) result += line;
    else plain += line;
  }
  if (pastedFence) result += (result.endsWith('\n') ? '' : '\n') + fence;
  return result + normalizeMathSegment(plain);
}
const bookmarkNames: Record<Bookmark['kind'], string> = { code: 'code block', diagram: 'diagram', image: 'image', table: 'table' };
const bookmarkBlocks = '[data-streamdown="code-block"], [data-streamdown="mermaid-block"], [data-streamdown="table-wrapper"], .embedded-image-block, .tikz-diagram, .jsxgraph-diagram';
function bookmarkKind(block: HTMLElement): Bookmark['kind'] {
  if (block.matches('.tikz-diagram, .jsxgraph-diagram')) return 'diagram';
  switch (block.dataset.streamdown) {
    case 'code-block': return 'code';
    case 'mermaid-block': return 'diagram';
    case 'table-wrapper': return 'table';
    default: return 'image';
  }
}
function bookmarkLabel(node: HTMLElement, kind: Bookmark['kind']) {
  if (kind === 'diagram') return node.classList.contains('tikz-diagram') ? 'TikZ diagram' : node.classList.contains('jsxgraph-diagram') ? 'JSXGraph diagram' : 'Diagram';
  if (kind === 'image') return node.dataset.imageLabel?.trim().slice(0, 90) || 'Image';
  if (kind === 'table') {
    const headers = [...node.querySelectorAll('thead th')].slice(0, 3).map(cell => cell.textContent?.trim()).filter(Boolean).join(' / ');
    return headers ? `Table · ${headers.slice(0, 90)}` : 'Table';
  }
  const language = node.querySelector<HTMLElement>('[data-streamdown="code-block-header"]')?.textContent?.trim();
  const firstLine = node.querySelector<HTMLElement>('[data-streamdown="code-block-body"]')?.textContent?.trim().split(/\n/, 1)[0]?.trim();
  return language || (firstLine ? `Code · ${firstLine.slice(0, 90)}` : 'Code block');
}
// A transcript can include local paths, partial URLs, and untrusted output.
function transcriptLink(href?: string): URL | undefined {
  if (!href || !/^(?:https?:\/\/|mailto:)/i.test(href)) return;
  try {
    const url = new URL(href);
    if (!url.username && !url.password) return url;
  } catch { /* Keep an invalid destination as plain text. */ }
}
// Only direct HTTPS media may load in the viewer. No HTML players or proxy.
function remoteMedia(src?: string) {
  if (!/^https:\/\//i.test(src ?? '')) return;
  const url = transcriptLink(src);
  return url?.protocol === 'https:' ? url : undefined;
}
function imagePath(src: string | undefined) {
  try {
    if (!src) return;
    // A file URL must be decoded by the host, not interpreted as a web URL.
    if (/^file:/i.test(src)) return src;
    const path = decodeURIComponent(src);
    if (!/^[a-z][a-z\d+.-]*:/i.test(path) || /^[a-z]:[\\/]/i.test(path)) return path;
  } catch { /* Malformed Markdown destination. */ }
}
// All Markdown inside a conversation inherits the same local-link resolution
// scope, including progress prose and branch summaries. Embed images only
// when the caller supplies an image session (the final user-facing reply).
const LocalFileLinkScope = createContext<{ cwd: string; sshHost?: string } | undefined>(undefined);
const workspaceFileMarker = '#canvas-workspace-file-';
const chatImageEndpoint = '/api/chat-image?';
const pendingImageMarker = '/#canvas-image-pending';
const chatVideoEndpoint = '/api/chat-video?';
// Carry only a fixed reason through Markdown sanitization. Never carry the
// blocked destination (which may be megabytes of base64) into the rendered UI.
const imageErrorMarker = '/#canvas-image-error-';
const imageErrors = {
  data: 'Data URLs, including base64 images, aren’t supported. Use a local image file or a direct HTTPS image URL.',
  http: 'HTTP images aren’t supported. Use a direct HTTPS image URL or a local image file.',
  source: 'Image source isn’t supported. Use a local image file or a direct HTTPS image URL.',
};
function imageSourceError(src?: string): keyof typeof imageErrors {
  const source = src?.trim() ?? '';
  return /^data:/i.test(source) ? 'data' : /^http:\/\//i.test(source) ? 'http' : 'source';
}
const standardRehype = Object.values(defaultRehypePlugins);
const standardRemark = Object.values(defaultRemarkPlugins);
const streamingRemark = [...standardRemark, remarkPendingImages];
// Resolve Markdown destinations before Streamdown normalizes relative URLs to
// browser-root paths. Workspace paths are not browser URLs.
function embedWorkspaceReferences(session?: string, cwd?: string) {
  return () => (tree: Root) => {
    function visit(node: Root | RootContent) {
      if (node.type === 'element' && node.tagName === 'a' && cwd) {
        const href = node.properties.href;
        if (typeof href === 'string' && workspaceFileLink(href, cwd)) {
          node.properties.href = workspaceFileMarker + encodeURIComponent(href);
        }
      }
      if (node.type === 'element' && node.tagName === 'img' && session) {
        const src = node.properties.src;
        if (src === 'streamdown:incomplete-image') { node.properties.src = pendingImageMarker; return; }
        const path = typeof src === 'string' ? imagePath(src) : undefined;
        let video: string | undefined;
        try {
          const candidate = typeof src === 'string' ? decodeURIComponent(src) : '';
          if (isWorkspaceVideoPath(candidate)) video = candidate;
        } catch { /* Malformed Markdown destination. */ }
        if (video) node.properties.src = chatVideoEndpoint + new URLSearchParams({ session, path: video });
        else if (path) node.properties.src = chatImageEndpoint + new URLSearchParams({ session, path });
        else if (typeof src !== 'string' || !remoteMedia(src)) {
          node.properties.src = imageErrorMarker + imageSourceError(typeof src === 'string' ? src : undefined);
        }
      }
      if ('children' in node) node.children.forEach(visit);
    }
    visit(tree);
  };
}
const ImageScope = createContext<{ imageSession?: string; eagerImages: boolean; streaming: boolean } | undefined>(undefined);
function MarkdownImage({ src, alt, title }: ComponentProps<typeof defaultComponents.img>) {
  const { imageSession, eagerImages, streaming } = useContext(ImageScope) ?? { eagerImages: false, streaming: false };
  if (imageSession && src?.startsWith(chatVideoEndpoint)) {
    const query = new URLSearchParams(src.slice(chatVideoEndpoint.length));
    const path = query.get('path');
    if (query.get('session') === imageSession && path && isWorkspaceVideoPath(path)) {
      return <WorkspaceVideo key={src} thread={imageSession} path={path} title={alt || title} />;
    }
  }
  if (imageSession && (src === pendingImageMarker || src === 'streamdown:incomplete-image')) {
    return streaming ? <EmbeddedImage alt={alt ?? ''} title={title} />
      : <span className="image-unavailable image-embed-error" title={alt || title}>Incomplete image link.</span>;
  }
  if (imageSession) {
    const remote = remoteMedia(src);
    if (remote && /\.(?:mp4|webm)$/i.test(remote.pathname)) {
      return <EmbeddedVideo key={remote.href} src={remote.href} title={alt || title} />;
    }
    const imageSrc = remote?.href ?? (src?.startsWith(chatImageEndpoint) ? src : undefined);
    if (imageSrc) return <EmbeddedImage src={imageSrc} alt={alt ?? ''} title={title} eager={eagerImages} failure={imageSrc.startsWith(chatImageEndpoint)
      ? 'Image file could not be loaded. Check that the file exists, is readable, and is an image.'
      : 'HTTPS image could not be loaded. Check that the link opens the image itself.'} />;
    const reason = src?.startsWith(imageErrorMarker) ? src.slice(imageErrorMarker.length) : '';
    const message = Object.hasOwn(imageErrors, reason) ? imageErrors[reason as keyof typeof imageErrors] : imageErrors.source;
    return <span className="image-unavailable image-embed-error" title={alt || title}>{message}</span>;
  }
  return <>{alt}</>;
}
const StreamdownPre = defaultComponents.pre;
// Keep Streamdown's normal highlighting and diagram renderer. Supply the
// original parsed fence source to the same copy control as every other box,
// rather than scraping highlighted spans or a rendered diagram.
function MarkdownPre(props: ComponentProps<typeof StreamdownPre>) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const incomplete = useIsCodeFenceIncomplete();
  const { isAnimating } = useContext(StreamdownContext);
  const codeNode = props.node?.children.find(node => node.type === 'element' && node.tagName === 'code');
  const source = codeNode?.type === 'element' ? codeNode.children.map(node => node.type === 'text' ? node.value : '').join('') : undefined;
  useLayoutEffect(() => {
    const element = host.current;
    if (!element) return;
    const find = () => setBox(element.querySelector<HTMLElement>(':scope > [data-streamdown="code-block"]'));
    find();
    // Highlighting may initially mount a Suspense placeholder.
    const observer = new MutationObserver(find);
    observer.observe(element, { childList: true });
    return () => observer.disconnect();
  }, []);
  return <div ref={host} style={{ display: 'contents' }}>
    <StreamdownPre {...props} />
    {box && source !== undefined && createPortal(<CopyButton
      label="Copy code"
      className="block-copy" disabled={incomplete || isAnimating} text={source} />, box)}
  </div>;
}
function MarkdownTable({ node: _node, children, ...props }: ComponentProps<typeof defaultComponents.table>) {
  const table = useRef<HTMLTableElement>(null);
  // Canvas owns the table's scroll viewport, just as it owns the fitted
  // diagram stage. Do not inherit Streamdown's inline height cap in a
  // different (fullscreen) layout. Preserve the native table and its cells.
  return <div data-streamdown="table-wrapper">
    <div className="table-stage" data-scroll-stage>
      <table {...props} ref={table} data-streamdown="table">{children}</table>
    </div>
    <CopyButton label="Copy table" className="block-copy"
      text={() => table.current ? tableDataToMarkdown(extractTableDataFromElement(table.current)) : ''} />
  </div>;
}
export const Markdown = memo(function Markdown({ text, streaming = false, bookmark, capabilities, imageSession, eagerImages = false, diagrams = true, userAuthored = false }: { text: string; streaming?: boolean; bookmark?: BookmarkControl; capabilities?: CapabilityTag[]; imageSession?: string; eagerImages?: boolean; diagrams?: boolean; userAuthored?: boolean }) {
  const { cwd: fileCwd, sshHost: vscodeSSHHost } = useContext(LocalFileLinkScope) ?? {};
  const source = useMemo(() => {
    let value = text;
    if (capabilities) for (let index = capabilities.length - 1; index >= 0; index--) {
      const tag = capabilities[index], trigger = text[tag.start] === '$' ? '$' : '/', token = capabilityToken(tag.name, trigger);
      value = value.slice(0, tag.start) + `[${trigger === '$' ? '\\' : ''}${token}](#canvas-capability-${index})` + value.slice(capabilityEnd(tag));
    }
    return normalizeMarkdownSource(value, userAuthored);
  }, [capabilities, text, userAuthored]);
  const linkCwd = streaming ? undefined : fileCwd;
  const rehypePlugins = useMemo(() => (imageSession || linkCwd)
    ? [embedWorkspaceReferences(imageSession, linkCwd), ...standardRehype] : standardRehype, [imageSession, linkCwd]);
  const components = useMemo<Components>(() => ({
    pre: MarkdownPre,
    table: MarkdownTable,
    img: MarkdownImage,
    a: ({ href, title, children }) => {
      const match = href?.match(/^#canvas-capability-(\d+)$/);
      const tag = match ? capabilities?.[Number(match[1])] : undefined;
      if (tag) {
        const token = capabilityToken(tag.name, text[tag.start] === '$' ? '$' : '/');
        if (tag.kind === 'skill') return <span className="capability-chip skill-box">{token}{text.slice(capabilityTokenEnd(tag), capabilityEnd(tag)).trimEnd()}</span>;
        return <span className="capability-chip" title={token}><Icon name="sparkles" size={12} />{tag.label}</span>;
      }
      if (fileCwd && !streaming && href?.startsWith(workspaceFileMarker)) {
        let target: string | undefined;
        try { target = workspaceFileLink(decodeURIComponent(href.slice(workspaceFileMarker.length)), fileCwd, vscodeSSHHost); } catch { /* Invalid file marker. */ }
        if (target) return <a href={target} title="Open in VS Code">{children}</a>;
      }
      const url = transcriptLink(href);
      if (!url) return <>{children}</>;
      return <a href={url.href} title={title ?? url.href} target={url.protocol === 'mailto:' ? undefined : '_blank'} rel="noopener noreferrer">{children}</a>;
    },
  }), [capabilities, imageSession, eagerImages, fileCwd, vscodeSSHHost, streaming, text]);
  const imageScope = useMemo(() => ({ imageSession, eagerImages: eagerImages || streaming, streaming }), [imageSession, eagerImages, streaming]);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!bookmark || !root.current) return;
    const element = root.current;
    const buttons = new Set<HTMLButtonElement>();
    let frame = 0;
    const addButtons = () => {
      frame = 0;
      // Preserve the shared legacy ordinal for code and diagram bookmarks.
      let legacyIndex = 0, imageIndex = 0, tableIndex = 0;
      const blocks = element.querySelectorAll<HTMLElement>(bookmarkBlocks);
      blocks.forEach(block => {
        const kind = bookmarkKind(block);
        const index = kind === 'image' ? imageIndex++ : kind === 'table' ? tableIndex++ : legacyIndex++;
        const suffix = `|bookmark:${kind}:${index}`;
        const legacy = bookmark.legacySource && bookmark.legacySource + suffix;
        const useLegacy = legacy && bookmark.marked.has(legacy);
        const id = useLegacy ? legacy : bookmark.source + suffix;
        block.dataset.bookmarkId = id;
        const existing = block.querySelector<HTMLButtonElement>(':scope > .block-bookmark');
        const marked = bookmark.marked.has(id);
        if (existing) {
          const ariaLabel = `${marked ? 'Remove' : 'Bookmark'} ${bookmarkNames[kind]}`;
          const title = marked ? 'Remove bookmark' : 'Bookmark';
          const symbol = marked ? '★' : '☆';
          if (existing.getAttribute('aria-label') !== ariaLabel) existing.setAttribute('aria-label', ariaLabel);
          if (existing.getAttribute('title') !== title) existing.setAttribute('title', title);
          // Assigning textContent creates a child mutation even when the glyph
          // is unchanged, which would otherwise keep the observer alive.
          if (existing.textContent !== symbol) existing.textContent = symbol;
          return;
        }
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'block-bookmark'; button.dataset.selectionIgnore = '';
        button.setAttribute('aria-label', `${marked ? 'Remove' : 'Bookmark'} ${bookmarkNames[kind]}`);
        button.title = marked ? 'Remove bookmark' : 'Bookmark'; button.textContent = marked ? '★' : '☆';
        button.addEventListener('click', event => {
          event.preventDefault(); event.stopPropagation();
          const currentId = block.dataset.bookmarkId ?? id;
          bookmark.onToggle({ id: currentId, source: currentId.slice(0, currentId.lastIndexOf('|bookmark:')), kind, label: bookmarkLabel(block, kind), updated: Date.now() });
        });
        block.append(button); buttons.add(button);
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(addButtons); };
    const observer = new MutationObserver(schedule);
    observer.observe(element, { childList: true, subtree: true });
    addButtons();
    return () => { observer.disconnect(); if (frame) cancelAnimationFrame(frame); for (const button of buttons) button.remove(); };
  }, [bookmark, text]);
  return <div ref={root} data-bookmark-source={bookmark?.source}><ImageScope.Provider value={imageScope}><MarkdownRenderBoundary text={text}><Streamdown className="markdown" rehypePlugins={rehypePlugins} remarkPlugins={streaming && imageSession ? streamingRemark : standardRemark} components={components} plugins={diagrams ? plugins : textPlugins} shikiTheme={code.getThemes()} mode="streaming" isAnimating={streaming} controls={markdownControls} codeBlockMaxHeight="var(--canvas-code-max-height, 400px)" lineNumbers={false} skipHtml>{source}</Streamdown></MarkdownRenderBoundary></ImageScope.Provider></div>;
});
export type RewriteRequest = { position: number; text: string };
export type AnnotationEdit = { position: number; index: number };
const noAnnotations: Annotation[] = [];
const noReviewAnnotations: ReviewAnnotation[] = [];
const noReviewIndex = new Map<string, ReviewAnnotation[]>();
const noBookmarks: Bookmark[] = [];
const noEntries: AssistantEntry[] = [];

type ActivityProps = {
  step: ActivityStep; messages: Message[]; offset: number; tools: Transcript['tools']; argumentText: Transcript['argumentText'];
  busy: boolean; active?: string; showAll: boolean; onInspect: (key: string) => void;
};
function activityBlock(step: ActivityStep, messages: Message[]) {
  const message = messages[step.message];
  return message?.role === 'assistant' ? message.content[step.block] : undefined;
}

// Codex can pack summary parts into one thinking block with blank lines between them.
// Each part is an activity row, so it gets its own icon and participates in the
// same grid gap as tools.
function reasoningParts(text: string) {
  const parts: string[] = [], current: string[] = [];
  let fence: string | undefined;
  const add = () => {
    const part = current.join('\n');
    if (part.trim()) parts.push(part);
    current.length = 0;
  };
  for (const line of text.split(/\r?\n/)) {
    const marker = line.match(/^\s*(`{3,}|~{3,})/)?.[1];
    if (marker) {
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = undefined;
    }
    if (!fence && !line.trim()) { add(); continue; }
    current.push(line);
  }
  add();
  return parts;
}

function reasoningRows(content: string, titlesOnly: boolean, summaryParts?: string[]) {
  if (!titlesOnly) return reasoningParts(content).map(text => ({ text, title: false }));
  return reasoningSummaryRows(content, summaryParts).map(text => ({ text, title: true }));
}

function ActivityLine({ step, messages, offset, tools, argumentText, busy, active, showAll, onInspect }: ActivityProps) {
  const message = messages[step.message];
  const block = activityBlock(step, messages);
  if (message?.role !== 'assistant' || !block || block.type === 'text' || block.type === 'progress') return null;
  const sourceKey = messageKey(message, offset + step.message);
  const isActive = active === step.key;
  if (block.type === 'toolCall') {
    const lastChild = Object.entries(tools).findLast(([id, tool]) => id.startsWith(block.id + '/') && tool.running)?.[0];
    return <div className="activity-item" data-activity-key={step.key}>
      <ToolBlock id={block.id} name={block.name} args={block.arguments} raw={busy ? argumentText[block.id] : undefined} tools={tools} busy={busy} sourceKey={sourceKey} showAll={showAll} activeId={isActive ? lastChild ?? block.id : undefined} onInspect={() => onInspect(step.key)} />
    </div>;
  }
  const parts = reasoningRows(block.thinking, block.source === 'reasoning', block.summaryParts);
  if (!parts.length) return null;
  return parts.map(({ text, title }, index) => {
    const latest = isActive && index === parts.length - 1;
    return <div key={`${step.key}:${index}`} className={`activity-item activity-row reasoning-item${latest ? ' live-reasoning' : ''}`} data-activity-key={step.key} data-reasoning-part={index} role="group" aria-label="Reasoning">
      <span className="reasoning-icon" title="Reasoning"><Icon name="brain" size={16} /></span>
      {title ? <span className="reasoning-title">{text}</span> : <Markdown text={text} streaming={latest && busy} />}
    </div>;
  });
}
type LiveToolSelection = { id: string; name: string; args: unknown; sourceKey: string; trigger: HTMLElement };
const LiveToolInspection = createContext<(selection: LiveToolSelection) => void>(() => {});

function LiveToolInspector({ selection, tools, argumentText, busy, dismiss }: {
  selection: LiveToolSelection; tools: Transcript['tools']; argumentText: Transcript['argumentText']; busy: boolean; dismiss: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const close = useRef(dismiss); close.current = dismiss;
  useLayoutEffect(() => {
    const box = host.current?.querySelector<HTMLDetailsElement>('details.tool-block');
    if (box) focusLiveTool(box, selection.trigger, () => close.current());
  }, [selection]);
  return <div className="live-tool-inspector-host" ref={host}>
    <ToolBlock id={selection.id} name={selection.name} args={selection.args} raw={argumentText[selection.id]} tools={tools} busy={busy} sourceKey={selection.sourceKey} showAll />
  </div>;
}

function LiveActivityPreview({ step, messages, tools, offset }: Pick<ActivityProps, 'step' | 'messages' | 'tools' | 'offset'>) {
  const inspect = useContext(LiveToolInspection);
  const busy = true;
  const message = messages[step.message];
  const block = message?.role === 'assistant' ? message.content[step.block] : undefined;
  const child = block?.type === 'toolCall' ? Object.entries(tools).findLast(([id, tool]) => id.startsWith(block.id + '/') && tool.running) : undefined;
  const id = child?.[0] ?? (block?.type === 'toolCall' ? block.id : undefined);
  const execution = id ? tools[id] : undefined;
  const slot = useLiveToolTransition(id);
  const server = toolIntegration(execution);
  const name = execution?.toolName ?? (block?.type === 'toolCall' ? block.name : '');
  const title = useMcpToolTitle(server, name);
  const rules = useToolRenderingRules();
  const state = toolState(execution, busy);
  const presentation = useLiveToolPresentation(name, toolArguments(block?.type === 'toolCall' ? block.arguments : undefined, execution), state, rules, server, execution);
  if (!block || block.type === 'text' || block.type === 'progress') return null;
  if (block.type === 'toolCall') {
    const hint = presentation.customHeadline ? presentation.hint : title ?? presentation.hint;
    return <div className="live-preview-slot" ref={slot}><div className="live-work-preview activity-row" data-activity-key={step.key} aria-live="polite"><button type="button" className="live-action live-tool" data-tool-id={id} data-tool-state={state} aria-haspopup="dialog"
      onClick={event => inspect({ id: id!, name, args: execution?.args ?? block.arguments, sourceKey: messageKey(message!, offset + step.message), trigger: event.currentTarget })}>
      <ToolIcon kind={presentation.icon} customIcon={presentation.customIcon} rule={presentation.rule} server={server} /><ToolHeadline label={presentation.label} hint={hint} working={presentation.working} command={presentation.kind === 'command'} />
      <ToolCallDuration execution={execution} state={state} />
    </button></div></div>;
  }
  const reasoning = block.source === 'reasoning';
  const latest = reasoning ? reasoningRows(block.thinking, true, block.summaryParts).at(-1) : undefined;
  const label = latest?.text.replace(/\s+/g, ' ').trim();
  if (reasoning && !label) return null;
  return <div className="live-work-preview activity-row reasoning-preview" data-activity-key={step.key} aria-live="polite"><div className="reasoning-item live-reasoning">
    <span className="reasoning-icon" title="Reasoning"><Icon name="brain" size={16} /></span>
    {reasoning ? <span className="reasoning-title reasoning-status" title={label}>{label}</span> : <Markdown text={block.thinking} streaming={busy} />}
  </div></div>;
}
type ActivityCluster = { integration?: string; steps: ActivityStep[]; calls: ToolCall[] };
function groupActivity(steps: ActivityStep[], messages: Message[], tools: Transcript['tools']) {
  const clusters: ActivityCluster[] = [];
  for (const step of steps) {
    const block = activityBlock(step, messages);
    const call = block?.type === 'toolCall' ? block : undefined;
    const integration = call ? integrationFor(call, tools) : undefined;
    const previous = clusters.at(-1);
    if (integration && previous?.integration === integration && call) {
      previous.steps.push(step); previous.calls.push(call);
    } else {
      clusters.push({ integration, steps: [step], calls: call ? [call] : [] });
    }
  }
  return clusters;
}

// Explicit disclosures share the conversation's current reading/following policy.
const WorkDisclosure = createContext<{
  prepare: (control: HTMLElement) => void; restore: () => void; clearPins: (steps: ActivityStep[]) => void;
}>({ prepare: () => {}, restore: () => {}, clearPins: () => {} });

function WorkLog({ group, state, messages, offset, tools, argumentText, now, expanded, pins, onToggle, onInspect }: {
  group: ActivityGroup; state: WorkState; messages: Message[]; offset: number; tools: Transcript['tools']; argumentText: Transcript['argumentText'];
  now: number; expanded: boolean; pins: Set<string>; onToggle: (control: HTMLElement, close: boolean) => void; onInspect: (key: string) => void;
}) {
  const { prepare: prepareDisclosure, restore: restoreDisclosure, clearPins } = useContext(WorkDisclosure);
  const [stepOverrides, setStepOverrides] = useState(new Map<string, boolean>());
  const steps = visibleActivitySteps(group.steps, messages);
  const checklist = group.checklist;
  const orderedChecklist = group.checklistActivity?.rows ?? [];
  const ordinary = group.checklistActivity?.ordinary ?? [];
  const pinned = (activity: ActivityStep[]) => activity.some(step => pins.has(step.key));
  const disclosed = (steps.length > 0 || !!checklist?.length) && (expanded || pinned(checklist?.length ? ordinary : steps));
  const live = state.kind === 'working';
  const latest = live ? steps.at(-1) : undefined;
  const note = state.kind === 'working' ? state.note : undefined;
  const timings = group.steps.map(step => {
    const block = activityBlock(step, messages);
    return block?.type === 'toolCall' ? tools[block.id] : block?.type === 'thinking' || block?.type === 'progress' ? block : undefined;
  });
  const duration = formatDuration(activityDuration(timings, live ? now : undefined, group));
  const label = live ? `Working${duration ? ` for ${duration}` : ''}…` : duration ? `Worked for ${duration}` : 'Worked';
  const row = (step: ActivityStep) => <ActivityLine key={step.key} step={step} messages={messages} offset={offset} tools={tools} argumentText={argumentText} busy={live} active={latest?.key} showAll onInspect={onInspect} />;
  const activityRows = (rows: ActivityStep[]) => groupActivity(rows, messages, tools).map(cluster => {
      if (!cluster.integration || cluster.calls.length < 2) return row(cluster.steps[0]);
      const working = cluster.calls.some(call => ['running', 'pending'].includes(toolState(tools[call.id], live)));
      const failed = cluster.calls.filter(call => toolState(tools[call.id], live) === 'error').length;
      const label = `${working ? 'Using' : 'Used'} ${integrationLabel(cluster.integration)}`;
      const hint = `${cluster.calls.length} actions`;
      return <Disclosure key={cluster.steps[0].key} className="activity-group tool-cluster" summaryClassName="activity-row" keepMounted autoOpen={cluster.steps.some(step => pins.has(step.key))}
        summary={<><McpServerIcon server={cluster.integration} size={15} /><span className="tool-cluster-label">{label}</span><span className="activity-count" title={hint}>{hint}</span>{failed > 0 && <span className="activity-error">{failed} failed</span>}<span className="disclosure-chevron"><Icon name="chevron" size={12} /></span></>}>
        {() => <ActivityStack className="activity-children" inset>{cluster.steps.map(row)}</ActivityStack>}
      </Disclosure>;
  });
  const ordinaryPreview = group.checklistActivity?.preview;
  const rootTools = new Set(steps.flatMap(step => {
    const block = activityBlock(step, messages);
    return block?.type === 'toolCall' ? [block.id] : [];
  }));
  const nestedTools = live ? Object.keys(tools).filter(id => id.includes('/') && rootTools.has(id.split('/', 1)[0])) : [];
  const stepKey = (item: typeof orderedChecklist[number]) => JSON.stringify([item.index, item.names]);
  const stepOpen = (item: typeof orderedChecklist[number]) => pinned(item.activity) || (stepOverrides.get(stepKey(item)) ?? disclosed);
  const showChecklist = live || disclosed || orderedChecklist.some(item => item.activity.length && stepOpen(item));
  const workMotion = useLiveWorkMotion(live, [...rootTools, ...nestedTools].sort(), JSON.stringify([disclosed, orderedChecklist.map(item => [stepKey(item), stepOpen(item)])]), restoreDisclosure);
  const preview = !note && latest && !disclosed ? <LiveActivityPreview step={latest} messages={messages} tools={tools} offset={offset} /> : undefined;
  const checklistView = showChecklist && <ul className="activity-stack progress-checklist" role="list" aria-label="Progress checklist">
    {orderedChecklist.map(item => {
      const { names, status, activity: rows, shared } = item;
      const active = status === 'inProgress' && live;
      const duration = formatDuration(checklistRowDuration(item, now));
      const open = rows.length > 0 && stepOpen(item);
      const individuallyOpen = open && (!disclosed || stepOverrides.get(stepKey(item)) === true);
      const nestedPreview = item.preview && !open && !note ? <LiveActivityPreview step={item.preview} messages={messages} tools={tools} offset={offset} /> : undefined;
      const label = <>
        <StatusBadge state={status === 'completed' ? 'read' : active ? 'working' : 'open'} />
        <span><span className="sr-only">{status === 'completed' ? 'Completed: ' : active ? 'In progress: ' : 'Not completed: '}</span>{names.join('; ')}</span>
        {duration && <span className="progress-step-duration" title={item.durationKind === 'window' ? 'Observed group window' : 'Time on step'} aria-label={`${item.durationKind === 'window' ? 'Observed batch window' : 'Time on step'}: ${duration}`}>{duration}</span>}
      </>;
      const title = shared ? 'Shared activity; individual step attribution unavailable' : undefined;
      return <li key={stepKey(item)} data-step-status={status}>
        {rows.length ? <button type="button" className="activity-row progress-step-row progress-step-toggle" title={title}
          aria-expanded={open} data-step-disclosed={individuallyOpen || undefined} onClick={event => {
            if (!open) event.currentTarget.dataset.workOpenedAt = String(performance.now());
            prepareDisclosure(event.currentTarget);
            workMotion.prepareDisclosure();
            if (open) clearPins(rows);
            setStepOverrides(old => new Map(old).set(stepKey(item), !open));
          }}>{label}<span className="disclosure-chevron"><Icon name="chevron" size={12} /></span></button> :
          <div className="activity-row progress-step-row" title={title}>{label}</div>}
        {open ? <ActivityStack className="progress-step-activity">{activityRows(rows)}</ActivityStack> :
          nestedPreview ? <ActivityStack className="progress-step-activity">{nestedPreview}</ActivityStack> : null}
      </li>;
    })}
  </ul>;
  return <ActivityStack as="section" ref={workMotion.root} className="activity-surface work-log" data-work-id={group.id} data-work-state={state.kind}>
    {(steps.length || checklist?.length) ? <button type="button" className="work-log-toggle activity-row" aria-expanded={disclosed} onClick={event => {
      if (!disclosed) event.currentTarget.dataset.workOpenedAt = String(performance.now());
      workMotion.prepareDisclosure(); setStepOverrides(new Map()); onToggle(event.currentTarget, disclosed);
    }} title={disclosed ? 'Hide activity' : 'Show activity'}>
      <span>{label}</span><span className="disclosure-chevron"><Icon name="chevron" size={12} /></span>
    </button> : <div className="work-log-toggle activity-row" role="status">{label}</div>}
    {checklist?.length ? <>
      {!disclosed && !note && ordinaryPreview && <LiveActivityPreview step={ordinaryPreview} messages={messages} tools={tools} offset={offset} />}
      {disclosed && ordinary.length > 0 && <ActivityStack className="work-log-details">{activityRows(ordinary)}</ActivityStack>}
      {checklistView}
      {note && <div className="activity-row live-work-preview" role="status">{note}</div>}
    </> : <>
      {note && !disclosed && <div className="activity-row live-work-preview" role="status">{note}</div>}
      {preview}
      {disclosed && <ActivityStack className="work-log-details">{activityRows(steps)}{note && <div className="activity-row live-work-preview" role="status">{note}</div>}</ActivityStack>}
    </>}
  </ActivityStack>;
}

const MessageView = memo(function MessageView({ sessionId, message, position, messages, offset, tools, argumentText, entries, work, expanded, pins, busy, eagerImages, now, canRewrite, reviewIndex, onJumpReview, bookmark, onExpand, onInspect, onRewrite, onJumpAnnotation, onEditAnnotation }: {
  sessionId?: string; message: Message; position: number; messages: Message[]; offset: number; tools: Transcript['tools']; argumentText: Transcript['argumentText']; entries: AssistantEntry[]; work: ConversationWork; expanded: Set<string>; pins: Set<string>;
  busy: boolean; eagerImages: boolean; now: number; canRewrite: boolean; reviewIndex: ReadonlyMap<string, ReviewAnnotation[]>; onJumpReview: (note: PromptAnnotation) => void; bookmark?: BookmarkControl;
  onExpand: (group: ActivityGroup, anchor: HTMLElement, close: boolean) => void; onInspect: (key: string) => void; onRewrite: (request: RewriteRequest) => void; onJumpAnnotation: (note: PromptAnnotation) => void; onEditAnnotation?: (note: PromptAnnotation, edit: AnnotationEdit, rect: DOMRect) => void;
}) {
  const key = messageKey(message, position);
  const label = message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Codex' : message.role;
  const assistant = message.role === 'assistant' ? message : undefined;
  const sentNotes = message.role === 'user' ? message.annotations : undefined;
  const capabilities = message.role === 'user' ? message.capabilities : undefined;
  const streaming = busy && assistant?.stopReason === 'pending';
  const status = assistant ? assistantStatus(assistant) : undefined;
  const finalText = assistant ? entries.flatMap(entry => entry.kind === 'prose' ? [entry.text] : []).join('\n\n') : '';
  const lastAnswer = entries.findLast(entry => entry.kind === 'prose');
  const activityOnly = (assistant && !finalText) || ['branchSummary', 'compactionSummary', 'bashExecution'].includes(message.role);
  const legacySource = `message:${message.role}:${message.timestamp}`;
  function bookmarkFor(source: string, itemId?: string): BookmarkControl | undefined {
    if (!bookmark || (!message.entryId && !itemId)) return;
    // Native item identity survives replay, absent timestamps, and changes to
    // the grouping or index of the surrounding assistant activity.
    const stableSource = itemId ? `item:${encodeURIComponent(itemId)}` : `message:${key}|${source}`;
    return { ...bookmark, source: stableSource, legacySource: `${legacySource}|${source}` };
  }
  if ((assistant && !entries.length && !status) || (message.role === 'toolResult' && !rendersToolResult(message))) return null;
  return <article data-message data-message-key={key} data-position={position} className={`message ${message.role}${activityOnly ? ' activity-only' : ''}${sentNotes?.length ? ' has-annotations' : ''}`} aria-label={`${label} message`}>
    {!!sentNotes?.length && <ul className="sent-annotations" role="list" aria-label="Sent annotations">
      {sentNotes.map((note, index) => <li key={index}>
        <button type="button" className="sent-annotation" title="Jump to annotated text" onClick={() => onJumpAnnotation(note)}>
          <span className="sent-annotation-quote"><Icon name="comment" size={14} /><span><AnnotationMath text={note.quote} /></span></span>
          <span><AnnotationMath text={note.comment} /></span>
        </button>
        {onEditAnnotation && <button type="button" className="sent-annotation-edit" aria-label={`Edit annotation ${index + 1}`} title="Edit annotation" disabled={!canRewrite}
          onClick={event => onEditAnnotation(note, { position, index }, (event.currentTarget.parentElement ?? event.currentTarget).getBoundingClientRect())}><Icon name="edit" size={15} /></button>}
      </li>)}
    </ul>}
    {message.role === 'assistant' ? <>
      {entries.map(entry => entry.kind === 'work'
        ? <WorkLog key={entry.group.id} group={entry.group} state={workState(entry.group, work)} messages={messages} offset={offset} tools={tools} argumentText={argumentText} now={now} expanded={expanded.has(entry.group.id)} pins={pins} onToggle={(anchor, close) => onExpand(entry.group, anchor, close)} onInspect={onInspect} />
        : (() => {
          const block = assistant?.content[entry.block];
          // Phase-less native replies are already displayed as answer prose.
          // Use the same media policy while streaming and after completion;
          // explicitly identified commentary never gets an image session.
          const itemId = block?.type === 'text' ? block.itemId : undefined;
          const sourceKey = `${key}|${entry.block}`;
          const notes = itemId ? (reviewIndex.get(itemId) ?? []).filter(note => {
            const start = entry.text.indexOf(note.quote);
            return start >= 0 && entry.text.indexOf(note.quote, start + 1) < 0;
          }) : noReviewAnnotations;
          return <Fragment key={entry.block}>
            <div className="answer-block" data-annotation-source={sourceKey}><Markdown text={entry.text} streaming={streaming} imageSession={block?.type === 'text' && block.phase === 'commentary' ? undefined : sessionId}
              eagerImages={eagerImages} bookmark={bookmarkFor(`assistant:${entry.block}`, itemId)} />
              {entry === lastAnswer && finalText && <div className="message-actions" data-selection-ignore><CopyButton text={finalText} /></div>}
            </div>
            {!!notes.length && <ul className="sent-annotations reviewer-annotations" aria-label="Reviewer annotations" data-selection-ignore>{notes.map(note => {
              const start = entry.text.indexOf(note.quote);
              return <li key={note.quote}><button type="button" className="sent-annotation" title="Highlight corrected claim" onClick={() => onJumpReview({
                quote: note.quote, comment: note.comment, source: `Codex message · ${position}`,
                anchor: { sourceKey, start, end: start + note.quote.length, prefix: '', suffix: '' },
              })}><span className="sent-annotation-quote"><Icon name="comment" size={14} /><span><AnnotationMath text={note.quote} /></span></span>
                <span><AnnotationMath text={note.comment} /></span></button></li>;
            })}</ul>}
          </Fragment>;
        })())}
      {status && <ActivityStack className="activity-surface"><div className="activity-row live-work-preview" role="status">{status}</div></ActivityStack>}
    </> : message.role === 'bashExecution' ? <ActivityStack className="activity-surface" data-annotation-source={`${key}|shell`}><Disclosure summaryClassName="activity-row" className={`tool-block ${message.exitCode ? 'tool-error' : ''}`} summary={<><Icon name="terminal" size={16} /><ToolHeadline label={message.cancelled ? 'Command interrupted' : message.exitCode ? 'Command failed' : 'Ran'} hint={shellCommandLabel(message.command)} command /></>}>{() => <ActivityStack inset><pre className="tool-output">{message.output}</pre></ActivityStack>}</Disclosure></ActivityStack>
      : message.role === 'compactionSummary' ? <ActivityStack className="activity-surface"><div className="activity-row live-work-preview" role="status">Context compacted</div></ActivityStack>
      : message.role === 'branchSummary' ? <ActivityStack className="activity-surface" data-annotation-source={`${key}|summary`}><Disclosure className="activity-group status-disclosure" summaryClassName="activity-row" summary={<><span>Branch summary</span><span className="disclosure-chevron"><Icon name="chevron" size={12} /></span></>}>{() => <ActivityStack inset><Markdown text={message.summary} bookmark={bookmarkFor('summary')} /></ActivityStack>}</Disclosure></ActivityStack>
      : 'content' in message && (message.content !== '' || !sentNotes?.length) ? <div className={sentNotes?.length ? 'annotated-message-body' : undefined} data-annotation-source={`${key}|content`}>{typeof message.content === 'string' ? <Markdown text={message.content} userAuthored={message.role === 'user'} capabilities={capabilities} bookmark={bookmarkFor('content')} /> : message.content.map((block, index) => block.type === 'text' ? <Markdown key={index} text={block.text} userAuthored={message.role === 'user'} capabilities={index === 0 ? capabilities : undefined} bookmark={bookmarkFor(`content:${index}`)} /> : <ToolOutput key={index} content={[block]} />)}</div>
      : null}
    {message.role === 'user' && (!sentNotes?.length || messageText(message).trim() || (Array.isArray(message.content) && message.content.some(block => block.type === 'image'))) && <div className="message-actions" data-selection-ignore><button type="button" aria-label="Rewrite message" title="Edit message" disabled={!canRewrite} onClick={() => onRewrite({ position, text: messageText(message) })}><Icon name="edit" size={18} /></button></div>}
  </article>;
}, (previous, next) => previous.sessionId === next.sessionId && previous.message === next.message && previous.position === next.position && previous.messages === next.messages && previous.offset === next.offset && previous.tools === next.tools && previous.argumentText === next.argumentText && previous.entries === next.entries && previous.work === next.work && previous.expanded === next.expanded && previous.pins === next.pins && previous.busy === next.busy && previous.now === next.now && previous.canRewrite === next.canRewrite && previous.reviewIndex === next.reviewIndex && previous.onJumpReview === next.onJumpReview && previous.bookmark === next.bookmark && previous.onEditAnnotation === next.onEditAnnotation);

function QueuedMessage({ text, disabled, onDequeue }: { text: string; disabled?: string; onDequeue: () => void }) {
  return <button type="button" className="message user queued-message" aria-label="Restore pending follow-up message" title={disabled ?? 'Return this follow-up to the composer'} disabled={!!disabled} onClick={onDequeue}>
    <span>{text}</span><span className="queued-message-hint">{disabled ?? 'Follow-up · click to edit'}</span>
  </button>;
}

export function Conversation({ transcript, sessionId, followSent, cwd, vscodeSSHHost, mcpIconOverrides, history, onLoadEarlier, annotations = noAnnotations, reviewAnnotations = noReviewAnnotations, annotationFocus, searchFocus, onSearchFocusDone, onAddAnnotation, onSaveAnnotation, bookmarks = noBookmarks, onToggleBookmark, canRewrite = false, onRewrite, onReadingChange, onAnnotationUnavailable, onDequeue, dequeueDisabled }: {
  transcript: Transcript; sessionId?: string; followSent?: number; cwd: string; vscodeSSHHost?: string; mcpIconOverrides?: Record<string, string>; history: HistoryPosition; onLoadEarlier: (before: string, signal: AbortSignal) => Promise<HistoryPage>;
  searchFocus?: string; onSearchFocusDone?: (found: boolean) => void;
  annotations?: Annotation[]; reviewAnnotations?: ReviewAnnotation[]; annotationFocus?: { id: string; request: number }; onAddAnnotation: (annotation: Annotation) => void; onSaveAnnotation?: (edit: AnnotationEdit, comment: string) => Promise<unknown>;
  bookmarks?: Bookmark[]; onToggleBookmark?: (bookmark: Bookmark) => void;
  canRewrite?: boolean; onRewrite: (request: RewriteRequest) => void; onReadingChange: (atBottom: boolean) => void; onAnnotationUnavailable: (sent?: boolean) => void; onDequeue: (submissionId: string) => void; dequeueDisabled?: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const sentinel = useRef<HTMLDivElement>(null);
  const sticking = useRef(true);
  const lastScroll = useRef(0);
  const restoredScrollTop = useRef<number | undefined>(undefined);
  const touchY = useRef<number | undefined>(undefined);
  const anchor = useRef<{ node: HTMLElement; top: number } | undefined>(undefined);
  const prepended = useRef<{ height: number; top: number; offset: number } | undefined>(undefined);
  const requested = useRef<string | undefined>(undefined);
  const earlierPages = useRef(new Map<string, Promise<HistoryPage>>());
  const earlierAbort = useRef<AbortController | undefined>(undefined);
  const earlierArmed = useRef(false);
  const followedSend = useRef<number | undefined>(undefined);
  const messageJump = useRef<string | undefined>(undefined);
  const messageJumpFrame = useRef<number | undefined>(undefined);
  const pendingPrevious = useRef(false);
  const membership = useRef(new Map<string, string>());
  const reading = useRef(onReadingChange); reading.current = onReadingChange;
  const [pages, setPages] = useState<HistoryPage[]>([]);
  const [loading, setLoading] = useState(false);
  const [readingEarlier, setReadingEarlier] = useState(false);
  const [canJumpToLatest, setCanJumpToLatest] = useState(false);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState(new Set<string>());
  const [pins, setPins] = useState(new Set<string>());
  const [liveInspector, setLiveInspector] = useState<LiveToolSelection>();
  const closeLiveInspector = useCallback(() => setLiveInspector(undefined), []);
  useEffect(() => { closeLiveInspector(); }, [sessionId, closeLiveInspector]);
  const [sentJump, setSentJump] = useState<{ note: PromptAnnotation; edit?: AnnotationEdit; rect?: DOMRect; reviewer?: boolean }>();
  const editAnnotation = useCallback((note: PromptAnnotation, edit: AnnotationEdit, rect: DOMRect) => setSentJump({ note, edit, rect }), []);
  const jumpAnnotation = useCallback((note: PromptAnnotation) => setSentJump({ note }), []);
  const jumpReview = useCallback((note: PromptAnnotation) => setSentJump({ note, reviewer: true }), []);
  const reviewIndex = useMemo(() => {
    if (!reviewAnnotations.length) return noReviewIndex;
    const byItem = new Map<string, ReviewAnnotation[]>();
    for (const note of reviewAnnotations) {
      const notes = byItem.get(note.itemId) ?? [];
      notes.push(note); byItem.set(note.itemId, notes);
    }
    return byItem;
  }, [reviewAnnotations]);
  const [now, setNow] = useState(() => Date.now());
  const before = pages.length ? pages[0].before : history.before;
  const offset = pages[0]?.offset ?? history.offset;
  const visible = useMemo(() => visibleMessages([...pages.flatMap(page => page.messages), ...transcript.messages]), [pages, transcript.messages]);
  const tools = useMemo(() => Object.fromEntries([...pages.flatMap(page => Object.entries(page.tools)), ...Object.entries(transcript.tools)]), [pages, transcript.tools]);
  const plan = useMemo(() => conversationTurns(visible, offset, { busy: transcript.busy, activity: transcript.activity, tools, runStartedAt: transcript.runStartedAt }, membership.current), [visible, offset, transcript.busy, transcript.activity, tools, transcript.runStartedAt]);
  const bookmarkControl = useMemo<BookmarkControl | undefined>(() => onToggleBookmark ? { source: '', marked: new Set(bookmarks.map(bookmark => bookmark.id)), onToggle: onToggleBookmark } : undefined, [bookmarks, onToggleBookmark]);
  useLayoutEffect(() => { membership.current = plan.membership; }, [plan]);
  const current = plan.turns.at(-1);
  useEffect(() => {
    setNow(Date.now());
    if (!transcript.busy) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [transcript.busy, transcript.runStartedAt]);
  function rememberAnchor() {
    const top = scroller.current!.getBoundingClientRect().top;
    const node = [...inner.current!.querySelectorAll<HTMLElement>('[data-message]')].find(node => node.getBoundingClientRect().bottom > top);
    anchor.current = node ? { node, top: node.getBoundingClientRect().top - top } : undefined;
  }
  function stopMessageAnimation() {
    if (messageJumpFrame.current !== undefined) cancelAnimationFrame(messageJumpFrame.current);
    messageJumpFrame.current = undefined;
  }
  function restorePosition(fromDisclosure = false) {
    const element = scroller.current;
    if (!element) return;
    // Keyboard navigation owns the scroll position until its animation
    // finishes; intrinsic-size corrections must not snap to the old anchor.
    if (messageJumpFrame.current !== undefined) return;
    const previousTop = element.scrollTop;
    // A programmatic/user scroll can arrive between browser paint and React's
    // onScroll callback. Detect it before deciding whether to follow new output.
    if (!fromDisclosure && Math.abs(previousTop - Math.min(lastScroll.current, Math.max(0, element.scrollHeight - element.clientHeight))) > 1) {
      const remaining = element.scrollHeight - previousTop - element.clientHeight;
      sticking.current = remaining < 80;
      if (!sticking.current) rememberAnchor();
    }
    const selection = window.getSelection();
    const selecting = selection && !selection.isCollapsed && selection.anchorNode && element.contains(selection.anchorNode);
    const previous = prepended.current?.offset === offset ? prepended.current : undefined;
    if (previous) prepended.current = undefined;
    if (sticking.current && !selecting) element.scrollTop = element.scrollHeight;
    else if (previous) {
      element.scrollTop = previous.top + inner.current!.offsetHeight - previous.height;
    } else if (anchor.current?.node.isConnected) element.scrollTop += anchor.current.node.getBoundingClientRect().top - element.getBoundingClientRect().top - anchor.current.top;
    if (fromDisclosure || Math.abs(element.scrollTop - previousTop) > .5 || Math.abs(previousTop - lastScroll.current) > .5) restoredScrollTop.current = element.scrollTop;
    const remaining = element.scrollHeight - element.scrollTop - element.clientHeight;
    setCanJumpToLatest(remaining > 96);
    reading.current(remaining < 2);
    lastScroll.current = element.scrollTop;
  }
  const jumpToLatest = useCallback((focusConversation = false) => {
    const element = scroller.current;
    if (!element) return;
    stopMessageAnimation();
    messageJump.current = undefined;
    pendingPrevious.current = false;
    sticking.current = true;
    earlierArmed.current = false;
    anchor.current = prepended.current = undefined;
    setReadingEarlier(false);
    const selection = element.ownerDocument.getSelection();
    if (selection?.anchorNode && element.contains(selection.anchorNode)) selection.removeAllRanges();
    element.scrollTop = element.scrollHeight;
    restoredScrollTop.current = lastScroll.current = element.scrollTop;
    setCanJumpToLatest(false);
    reading.current(true);
    if (focusConversation) element.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    // Only an accepted send in this tab overrides the reader's anchor.
    if (followSent === undefined || followedSend.current === followSent) return;
    followedSend.current = followSent;
    jumpToLatest();
  }, [followSent, jumpToLatest]);
  useLayoutEffect(() => restorePosition(), [offset, transcript.messages, transcript.tools, transcript.busy, expanded, pins, reviewIndex]);
  useEffect(() => {
    const element = scroller.current!;
    if (sticking.current) {
      element.scrollTop = element.scrollHeight; lastScroll.current = element.scrollTop;
      reading.current(true);
    }
    const observer = new ResizeObserver(() => restorePosition());
    observer.observe(inner.current!); observer.observe(scroller.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => {
    stopMessageAnimation();
    earlierAbort.current?.abort();
    earlierAbort.current = undefined;
    earlierPages.current.clear();
  }, []);
  const requestEarlier = useCallback((cursor: string) => {
    const cached = earlierPages.current.get(cursor);
    if (cached) return cached;
    earlierAbort.current ??= new AbortController();
    const page = onLoadEarlier(cursor, earlierAbort.current.signal);
    earlierPages.current.set(cursor, page);
    // Failed speculative reads may be retried when the user asks for them.
    void page.catch(() => {
      if (earlierPages.current.get(cursor) === page) earlierPages.current.delete(cursor);
    });
    return page;
  }, [onLoadEarlier]);
  useEffect(() => {
    if (!sessionId || !before || error) return;
    let stopped = false;
    async function prefetch(cursor: string | undefined) {
      const seen = new Set<string>();
      while (!stopped && cursor && !seen.has(cursor)) {
        seen.add(cursor);
        try {
          const page = await requestEarlier(cursor);
          if (page.revision !== history.revision) return;
          cursor = page.before;
        } catch { return; } // Leave errors to the visible read path.
      }
    }
    // Start after the first render. Cache the remaining pages without
    // mounting their messages; scrolling consumes the same in-flight reads.
    const timer = setTimeout(() => { void prefetch(before); }, 100);
    return () => { stopped = true; clearTimeout(timer); };
  }, [sessionId, before, error, history.revision, requestEarlier]);
  const armEarlier = useCallback(() => {
    if (!before || loading || error || requested.current === before) return;
    const element = scroller.current;
    if (element && element.scrollTop <= element.clientHeight * 1.5 + 160) void requestEarlier(before);
    earlierArmed.current = true; setReadingEarlier(true);
  }, [before, loading, error, requestEarlier]);
  const loadEarlier = useCallback(async (mode: 'read' | 'fill') => {
    if (!scroller.current || !before || requested.current === before) return;
    requested.current = before; earlierArmed.current = false;
    if (mode === 'read') {
      sticking.current = false; reading.current(false); rememberAnchor();
    }
    setLoading(true); setError('');
    try {
      const page = await requestEarlier(before);
      if (!scroller.current) return;
      if (page.revision !== history.revision || page.offset + page.messages.length !== offset) throw new Error('The conversation changed. Reopen it to load earlier messages.');
      earlierPages.current.delete(before);
      rememberAnchor();
      prepended.current = { height: inner.current!.offsetHeight, top: scroller.current.scrollTop, offset: page.offset };
      setPages(previous => [page, ...previous]);
    } catch (error) {
      earlierPages.current.delete(before);
      requested.current = undefined;
      if (scroller.current) setError(error instanceof Error ? error.message : String(error));
    } finally {
      if (scroller.current) { earlierArmed.current = false; setLoading(false); setReadingEarlier(false); }
    }
  }, [before, history.revision, offset, requestEarlier]);
  const jumpUserMessage = useCallback((direction: 'previous' | 'next') => {
    const element = scroller.current, content = inner.current;
    if (!element || !content) return;
    const messages = [...content.querySelectorAll<HTMLElement>('[data-message].user')];
    const current = messages.findIndex(message => message.dataset.messageKey === messageJump.current);
    const top = element.getBoundingClientRect().top;
    const readingLine = top + 16;
    const getTop = (message: HTMLElement) => message.getBoundingClientRect().top;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 2;
    const target = current >= 0
      ? messages[current + (direction === 'previous' ? -1 : 1)]
      : direction === 'previous'
        ? atBottom ? messages.at(-1) : messages.findLast(message => getTop(message) < readingLine - 1)
        : messages.find(message => getTop(message) > readingLine + 1);

    pendingPrevious.current = !target && direction === 'previous' && !!before && !error;
    if (!target) {
      if (pendingPrevious.current && !loading) {
        stopMessageAnimation();
        void loadEarlier('read');
      }
      return;
    }
    stopMessageAnimation();
    messageJump.current = target.dataset.messageKey;
    sticking.current = false;
    earlierArmed.current = false;
    setReadingEarlier(false);
    const origin = element.scrollTop;
    const destination = () => Math.max(0, Math.min(element.scrollHeight - element.clientHeight, element.scrollTop + getTop(target) - readingLine));
    const finish = () => {
      messageJumpFrame.current = undefined;
      restoredScrollTop.current = lastScroll.current = element.scrollTop;
      anchor.current = { node: target, top: getTop(target) - top };
      reading.current(element.scrollHeight - element.scrollTop - element.clientHeight < 2);
    };
    const write = (position: number) => {
      element.scrollTop = position;
      restoredScrollTop.current = lastScroll.current = element.scrollTop;
    };
    if (matchMedia('(prefers-reduced-motion: reduce)').matches || Math.abs(destination() - origin) < 1) {
      write(destination()); finish(); return;
    }
    reading.current(false);
    restoredScrollTop.current = lastScroll.current = origin;
    const start = performance.now();
    const animate = (now: number) => {
      if (scroller.current !== element || !target.isConnected) { stopMessageAnimation(); return; }
      // A manual scrollbar move or another programmatic jump can land
      // before its scroll event. Never overwrite that newer position.
      if (Math.abs(element.scrollTop - lastScroll.current) > 1) {
        stopMessageAnimation(); messageJump.current = undefined; return;
      }
      const t = Math.max(0, Math.min(1, (now - start) / 240));
      // Ease toward the current destination even if content above changes size.
      const end = destination();
      const next = origin + (end - origin) * (1 - (1 - t) ** 3);
      if (t === 1 || Math.abs(next - end) < 1) { write(end); finish(); }
      else { write(next); messageJumpFrame.current = requestAnimationFrame(animate); }
    };
    messageJumpFrame.current = requestAnimationFrame(animate);
  }, [before, error, loading, loadEarlier]);

  useEffect(() => {
    if (!pendingPrevious.current || loading) return;
    if (scroller.current?.ownerDocument.activeElement === scroller.current) jumpUserMessage('previous');
    else pendingPrevious.current = false;
  }, [jumpUserMessage, loading, offset]);

  useEffect(() => {
    if (!searchFocus || !onSearchFocusDone) return;
    const target = inner.current?.querySelector<HTMLElement>(`[data-message-key="${CSS.escape(searchFocus)}"]`);
    if (!target) {
      if (loading) return;
      if (before && !error) void loadEarlier('read');
      else onSearchFocusDone(false);
      return;
    }
    const element = scroller.current!;
    stopMessageAnimation();
    sticking.current = false;
    messageJump.current = undefined;
    pendingPrevious.current = false;
    restoredScrollTop.current = undefined;
    target.scrollIntoView({ block: 'center' });
    lastScroll.current = element.scrollTop;
    rememberAnchor();
    reading.current(element.scrollHeight - element.scrollTop - element.clientHeight < 2);
    target.classList.add('search-message-hit');
    setTimeout(() => target.classList.remove('search-message-hit'), 1600);
    onSearchFocusDone(true);
  }, [searchFocus, before, loading, error, loadEarlier, onSearchFocusDone]);
  useEffect(() => {
    if (!before || error || !readingEarlier) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting) && earlierArmed.current) void loadEarlier('read'); }, { root: scroller.current, rootMargin: '160px 0px 0px' });
    observer.observe(sentinel.current!); return () => observer.disconnect();
  }, [before, error, readingEarlier, loadEarlier]);
  useEffect(() => {
    const element = scroller.current, content = inner.current, marker = sentinel.current;
    if (!before || error || loading || !element || !content || !marker) return;
    // Compare actual laid-out messages with the usable pane, not the number
    // of records in a server page. Recheck on both content and pane resizes.
    const fillViewport = () => {
      if (!element.clientHeight) return;
      const { paddingTop, paddingBottom } = getComputedStyle(element);
      const available = element.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      if (content.offsetHeight - marker.offsetHeight < available - 1) void loadEarlier('fill');
    };
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fillViewport);
    });
    observer.observe(element); observer.observe(content);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [before, error, loading, loadEarlier]);
  function inspect(sourceKey: string) {
    const key = sourceKey.split('|')[0];
    const index = visible.findIndex((message, index) => messageKey(message, offset + index) === key);
    const turn = plan.byMessage.get(index);
    if (!turn) return;
    // A deliberate text selection must remain stationary while output grows.
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && selection.anchorNode && scroller.current?.contains(selection.anchorNode)) { sticking.current = false; rememberAnchor(); }
    const toolId = sourceKey.split('|tool:')[1]?.split('|')[0];
    const activityKey = toolId ? turn.steps.find(step => {
      const message = visible[step.message];
      const block = message.role === 'assistant' ? message.content[step.block] : undefined;
      return block?.type === 'toolCall' && (block.id === toolId || toolId.startsWith(block.id + '/'));
    })?.key : sourceKey;
    if (activityKey && turn.steps.some(step => step.key === activityKey)) {
      setPins(old => old.has(activityKey) && (!toolId || old.has(sourceKey)) ? old : new Set([...old, activityKey, ...(toolId ? [sourceKey] : [])]));
    }
  }
  function prepare(sourceKey: string) {
    const key = sourceKey.split('|')[0];
    const article = inner.current?.querySelector<HTMLElement>(`[data-message-key="${CSS.escape(key)}"]`);
    if (!article && !visible.some((message, index) => messageKey(message, offset + index) === key)) {
      if (before && !loading && !error) void loadEarlier('read');
      return (!before || !!error) && !loading;
    }
    sticking.current = false; anchor.current = undefined; reading.current(false);
    inspect(sourceKey);
    const toolId = sourceKey.split('|tool:')[1]?.split('|')[0];
    for (const details of (toolId || !article ? inner.current! : article).querySelectorAll<HTMLDetailsElement>('details')) {
      const id = details.dataset.toolId;
      const exactSource = details.closest('[data-annotation-source]')?.getAttribute('data-annotation-source') === sourceKey;
      if ((toolId && id && (id === toolId || toolId.startsWith(id + '/'))) || exactSource) {
        const cluster = details.closest<HTMLDetailsElement>('details.tool-cluster');
        if (cluster) cluster.open = true;
        if (details.matches('.tool-block')) {
          if (!details.matches(':popover-open') && details.hasAttribute('data-focus-box')) {
            details.querySelector<HTMLElement>(':scope > summary')?.click();
          }
          if (toolId) break; // Nested tool data is in the parent's expanded view.
        } else details.open = true;
      }
    }
    return true;
  }
  function prepareSent(note: PromptAnnotation) {
    const key = note.anchor?.sourceKey.split('|')[0];
    const position = Number(note.source.match(/ · (-?\d+)$/)?.[1] ?? NaN);
    const exact = visible.findIndex((message, index) => messageKey(message, offset + index) === key);
    // Numeric links from before native paging are absolute positions. Their
    // index is only meaningful once the beginning of the history is loaded.
    const legacy = key?.match(/^([^:]+):(\d+):-?\d+$/);
    const matches = legacy ? visible.flatMap((message, index) =>
      message.role === legacy[1] && message.timestamp === Number(legacy[2]) ? [index] : []) : [];
    const fallback = !before && position >= 0 ? visible[position] : undefined;
    const label = fallback?.role === 'assistant' ? 'Codex' : fallback?.role === 'user' ? 'You' : fallback?.role;
    const index = exact >= 0 ? exact : matches.length === 1 ? matches[0] : fallback && note.source === `${label} message · ${position}` ? position : -1;
    if (index < 0) {
      if (before && (key || Number.isFinite(position)) && !loading && !error) void loadEarlier('read');
      return { ready: !before || !!error || (!key && !Number.isFinite(position)) };
    }
    const source = messageKey(visible[index], offset + index);
    const anchored = note.anchor ? source + note.anchor.sourceKey.slice(key!.length) : undefined;
    return { source, anchored, ready: prepare(anchored ?? source) };
  }
  const prepareWorkDisclosure = useCallback((control: HTMLElement) => {
    const element = scroller.current;
    if (!element) return;
    // Honor a scroll that has occurred before its scroll event is delivered.
    if (Math.abs(element.scrollTop - lastScroll.current) > 1) {
      sticking.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
      lastScroll.current = element.scrollTop;
    }
    if (!sticking.current) anchor.current = { node: control, top: control.getBoundingClientRect().top - element.getBoundingClientRect().top };
  }, []);
  const restoreWorkDisclosure = useCallback(() => restorePosition(true), [offset]);
  const clearWorkPins = useCallback((steps: ActivityStep[]) => {
    setPins(old => {
      const next = new Set([...old].filter(key => !steps.some(step => key === step.key || key.startsWith(`${step.key}|`))));
      return next.size === old.size ? old : next;
    });
  }, []);
  const workDisclosure = useMemo(() => ({ prepare: prepareWorkDisclosure, restore: restoreWorkDisclosure, clearPins: clearWorkPins }), [prepareWorkDisclosure, restoreWorkDisclosure, clearWorkPins]);
  function toggleWork(group: ActivityGroup, control: HTMLElement, close: boolean) {
    prepareWorkDisclosure(control);
    if (close) clearWorkPins(group.steps);
    setExpanded(old => {
      const next = new Set(old);
      if (close) next.delete(group.id); else next.add(group.id);
      return next;
    });
  }
  const linkScope = useMemo(() => ({ cwd, sshHost: vscodeSSHHost }), [cwd, vscodeSSHHost]);
  return <LocalFileLinkScope.Provider value={linkScope}><McpIconScope sessionId={sessionId} overrides={mcpIconOverrides}><LiveToolInspection.Provider value={setLiveInspector}><WorkDisclosure.Provider value={workDisclosure}><div className="conversation-region"><div ref={scroller} className="conversation" tabIndex={0} aria-label="Conversation" onScroll={() => {
    const element = scroller.current!;
    setCanJumpToLatest(element.scrollHeight - element.scrollTop - element.clientHeight > 96);
    // A delayed scroll event from our prepend/resize correction must not replace
    // the retained anchor after an intervening intrinsic-size change.
    if (restoredScrollTop.current !== undefined && Math.abs(element.scrollTop - restoredScrollTop.current) < 1) return;
    // A shrinking disclosure can clamp scrollTop without a user scroll.
    if (lastScroll.current > element.scrollHeight - element.clientHeight && element.scrollTop === Math.max(0, element.scrollHeight - element.clientHeight)) return;
    stopMessageAnimation();
    restoredScrollTop.current = undefined;
    messageJump.current = undefined;
    pendingPrevious.current = false;
    sticking.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
    reading.current(element.scrollHeight - element.scrollTop - element.clientHeight < 2);
    if (element.scrollTop < lastScroll.current - 1) armEarlier(); else if (sticking.current) setReadingEarlier(false);
    lastScroll.current = element.scrollTop; rememberAnchor();
  }} onPointerDown={() => { if (messageJumpFrame.current !== undefined) { stopMessageAnimation(); messageJump.current = undefined; rememberAnchor(); } }} onWheel={event => { if (messageJumpFrame.current !== undefined) { stopMessageAnimation(); messageJump.current = undefined; rememberAnchor(); } if (!event.ctrlKey && event.deltaY < 0) { sticking.current = false; restoredScrollTop.current = undefined; armEarlier(); } }} onTouchStart={event => { stopMessageAnimation(); touchY.current = event.touches[0]?.clientY; }} onTouchMove={event => { if (event.touches.length === 1 && touchY.current !== undefined && event.touches[0].clientY > touchY.current + 12) { sticking.current = false; restoredScrollTop.current = undefined; armEarlier(); } }} onKeyDown={event => {
    if (event.target !== event.currentTarget || event.defaultPrevented || event.nativeEvent.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      jumpUserMessage(event.key === 'ArrowUp' ? 'previous' : 'next');
    } else if (event.key === 'PageUp' || event.key === 'Home') {
      stopMessageAnimation();
      sticking.current = false; restoredScrollTop.current = undefined; armEarlier();
    }
  }}>
    <div className="conversation-inner" ref={inner}>
      {before ? <div className={`history-loader${error ? ' history-error' : ''}`} ref={sentinel}>
        <button className="history-marker" type="button" aria-label={loading ? 'Loading earlier messages' : error ? 'Retry loading earlier messages' : 'Load earlier messages'} title={error || (loading ? 'Loading earlier messages' : 'Load earlier messages')} aria-busy={loading || undefined} disabled={loading} onClick={() => void loadEarlier('read')} />
        {error && <p className="sr-only" role="alert">{error}</p>}
      </div> : visible.length > 0 && <div className="history-loader" role="separator" aria-label="Start of session"><span className="history-marker" /></div>}
      {!visible.length && plan.work.kind === 'idle' && <div className="empty"><h1>What will you build?</h1><span className="workspace-label" title={cwd}><Icon name="folder" size={17} />{cwd.split(/[\\/]/).filter(Boolean).at(-1) || cwd}</span></div>}
      {visible.map((message, index) => {
        // Dedupe the rendered status only. Native history offsets and message
        // identities are still based on the complete transcript.
        if (message.role === 'compactionSummary' && visible[index - 1]?.role === 'compactionSummary') return null;
        const turn = plan.byMessage.get(index)!;
        const isCurrent = turn === current;
        const preceding = plan.beforeUser.get(index);
        return <Fragment key={messageKey(message, offset + index)}>
          {preceding && <WorkLog group={preceding} state={{ kind: 'worked' }} messages={visible} offset={offset} tools={tools} argumentText={transcript.argumentText} now={0} expanded={expanded.has(preceding.id)} pins={pins} onToggle={(control, close) => toggleWork(preceding, control, close)} onInspect={inspect} />}
          <MessageView sessionId={sessionId} message={message} position={offset + index} messages={visible} offset={offset} tools={tools} argumentText={transcript.argumentText} entries={plan.assistantEntries.get(index) ?? noEntries} work={plan.work} expanded={expanded} pins={pins} busy={transcript.busy && isCurrent} eagerImages={isCurrent} now={isCurrent ? now : 0} canRewrite={canRewrite} reviewIndex={reviewIndex} onJumpReview={jumpReview} bookmark={bookmarkControl} onExpand={toggleWork} onInspect={inspect} onRewrite={onRewrite} onJumpAnnotation={jumpAnnotation} onEditAnnotation={onSaveAnnotation ? editAnnotation : undefined} /></Fragment>;
      })}
      {plan.work.kind === 'footer' && <WorkLog key={plan.work.group.id} group={plan.work.group} state={plan.work.state} messages={visible} offset={offset} tools={tools} argumentText={transcript.argumentText} now={now} expanded={expanded.has(plan.work.group.id)} pins={pins} onToggle={(control, close) => { if (plan.work.kind === 'footer') toggleWork(plan.work.group, control, close); }} onInspect={inspect} />}
      {transcript.queued.steering.map((text, index) => <div className="message user queued-message" key={index}>{text}</div>)}
      {transcript.queued.followUp.map(({ id, text }) => <QueuedMessage key={id} text={text} disabled={dequeueDisabled} onDequeue={() => onDequeue(id)} />)}
    </div>
    {liveInspector && <LiveToolInspector key={liveInspector.id} selection={liveInspector} tools={tools} argumentText={transcript.argumentText} busy={transcript.busy} dismiss={closeLiveInspector} />}
    <Annotations root={scroller} annotations={annotations} focus={annotationFocus} sentJump={sentJump} historyStatus={`${before}:${loading}:${error}`} onPrepareSent={prepareSent} onAdd={onAddAnnotation} onSave={onSaveAnnotation} onInspect={inspect} onPrepare={prepare} onUnavailable={onAnnotationUnavailable} />
  </div>
    {sessionId && <button type="button" className="jump-to-latest" data-visible={canJumpToLatest} aria-label="Jump to latest"
      aria-hidden={!canJumpToLatest || undefined} tabIndex={canJumpToLatest ? 0 : -1} title="Jump to latest"
      onClick={() => jumpToLatest(true)}><Icon name="arrow" size={19} style={{ transform: 'rotate(180deg)' }} /></button>}
  </div></WorkDisclosure.Provider></LiveToolInspection.Provider></McpIconScope></LocalFileLinkScope.Provider>;
}
