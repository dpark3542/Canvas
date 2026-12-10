import { Fragment, useLayoutEffect, useRef, type RefObject } from 'react';
import { capabilityEnd, capabilitySelections, capabilityToken, capabilityTokenEnd, type CapabilityTag } from '../capabilities.ts';
import { Icon } from './Icon.tsx';

// Keep the native textarea for mobile keyboards, IME, selection and undo.
// The painted chips use the exact space occupied by their underlying tokens.
export function DraftSkillChips({ input, text, tags }: {
  input: RefObject<HTMLTextAreaElement | null>; text: string; tags: CapabilityTag[];
}) {
  const surface = useRef<HTMLDivElement>(null);
  const flow = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const field = input.current, layer = surface.current, mirror = flow.current;
    if (!field || !layer || !mirror) return;
    const scroll = () => {
      layer.scrollTop = field.scrollTop;
      layer.scrollLeft = field.scrollLeft;
    };
    const measure = () => {
      layer.style.width = `${field.clientWidth}px`;
      for (const token of mirror.querySelectorAll<HTMLElement>('.draft-skill-token')) {
        token.classList.toggle('wraps', token.getClientRects().length > 1);
      }
      scroll();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(field);
    field.addEventListener('scroll', scroll, { passive: true });
    return () => { observer.disconnect(); field.removeEventListener('scroll', scroll); };
  }, [input, tags, text]);

  let from = 0;
  return <div className="draft-skill-surface" ref={surface} aria-hidden="true">
    <div className="draft-skill-flow" ref={flow}>
      {capabilitySelections<CapabilityTag>(tags, text).map(tag => {
        const prefix = text.slice(from, tag.start);
        const token = capabilityToken(tag.name);
        from = capabilityEnd(tag);
        const argument = text.slice(capabilityTokenEnd(tag), from);
        if (tag.kind === 'skill') return <Fragment key={tag.start}>{prefix}<span className="skill-box draft-skill-argument-box" data-skill-start={tag.start}>
          <span className="draft-skill-chip">{token}</span><span className="capability-argument">{argument}</span>
        </span></Fragment>;
        return <Fragment key={tag.start}>{prefix}<span className="draft-skill-token" data-skill-start={tag.start}>
          <span className="draft-skill-original">{token}</span><span className="capability-chip draft-skill-chip">
            <Icon name="sparkles" size={11} /><span>{typeof tag.label === 'string' && tag.label ? tag.label : tag.name}</span>
          </span>
        </span>{argument}</Fragment>;
      })}
      {text.slice(from)}{'\u200b'}
    </div>
  </div>;
}
