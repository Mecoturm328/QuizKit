import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { splitFences, inlineParts } from '../server/rich-text.mjs';
import { highlight } from './code-highlight.mjs';
import './code.css';

// Every piece of text here reaches the page as a React text node. Question
// banks are imported and AI replies are generated elsewhere, so none of it may
// ever be handed to innerHTML — highlighting included.

export function InlineText({
  text
}) {
  const parts = inlineParts(text);
  if (parts.length === 1 && !('code' in parts[0])) return parts[0].text;
  return parts.map((part, i) => 'code' in part ? <code className="inline-code" key={i}>
    {part.code}
  </code> : <React.Fragment key={i}>
    {part.text}
  </React.Fragment>);
}
// navigator.clipboard only exists in a secure context (HTTPS or localhost);
// deployments reached over http://IP:port fall back to a hidden textarea and
// execCommand('copy'), which every current browser still supports.
// The textarea goes next to the button that asked: inside an open modal
// dialog (the AI chat) everything outside it is inert, a textarea on <body>
// cannot be focused or selected, and execCommand would still report success
// while copying nothing. Success is therefore judged by whether the textarea
// really held the focus, and focus and selection are put back afterwards.
export async function copyText(text, origin) {
  if (typeof navigator !== 'undefined' && navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Denied (no user activation, permissions policy): try the fallback.
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '0';
  area.style.left = '0';
  area.style.opacity = '0';
  const host = origin?.closest?.('dialog[open]') ?? document.body;
  const active = document.activeElement;
  const selection = document.getSelection();
  const previous = selection && selection.rangeCount ? selection.getRangeAt(0) : null;
  host.appendChild(area);
  area.focus({
    preventScroll: true
  });
  area.select();
  area.setSelectionRange(0, text.length);
  let copied = false;
  try {
    copied = document.activeElement === area && document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  if (active && active !== document.body && typeof active.focus === 'function') active.focus({
    preventScroll: true
  });
  if (previous && selection) {
    selection.removeAllRanges();
    selection.addRange(previous);
  }
  return copied;
}
function CopyButton({
  text
}) {
  const [state, setState] = useState('idle');
  useEffect(() => {
    if (state === 'idle') return undefined;
    const timer = setTimeout(() => setState('idle'), 1600);
    return () => clearTimeout(timer);
  }, [state]);
  return <button type="button" className="code-copy" data-state={state} aria-label={state === 'copied' ? '已复制代码' : '复制代码'} onClick={async event => {
    event.stopPropagation();
    // currentTarget is gone once the handler awaits; take it first.
    const button = event.currentTarget;
    setState((await copyText(text, button)) ? 'copied' : 'failed');
  }}>
    {state === 'copied' ? <Check size={13} aria-hidden="true" /> : <Copy size={13} aria-hidden="true" />}
    <span aria-live="polite">
      {state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制'}
    </span>
  </button>;
}
export function CodeBlock({
  code,
  lang = ''
}) {
  const label = lang.split(/\s+/)[0] || '';
  const tokens = useMemo(() => highlight(code, label), [code, label]);
  const pre = useRef(null);
  const [overflow, setOverflow] = useState({
    scrollable: false,
    more: false
  });
  useLayoutEffect(() => {
    const element = pre.current;
    if (!element) return;
    const measure = () => {
      const scrollable = element.scrollWidth > element.clientWidth + 1;
      const more = scrollable && element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
      setOverflow(old => old.scrollable === scrollable && old.more === more ? old : {
        scrollable,
        more
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    element.addEventListener('scroll', measure, {
      passive: true
    });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [tokens]);
  // data-no-swipe: a sideways drag here scrolls the code, it must not change
  // the question. The keyboard counterpart is in usePracticeNavigation.
  // Only code that actually scrolls is a tab stop: a click on short code must
  // not take focus away from answering. data-more fades the right edge while
  // there is more to see, since phones show no scrollbar until you scroll.
  return <div className="code-block" data-no-swipe data-more={overflow.more || undefined}>
    <div className="code-block-head">
      <span className="code-block-lang" aria-hidden="true">{label}</span>
      <CopyButton text={code} />
    </div>
    <pre ref={pre} tabIndex={overflow.scrollable ? 0 : undefined} aria-label={label ? `${label} 代码` : '代码'}>
      <code>{tokens.map((token, i) => token.type ? <span className={'tk-' + token.type} key={i}>{token.text}</span> : token.text)}</code>
    </pre>
  </div>;
}

/**
 * Text that may contain ``` fenced code. Renders a <div> rather than a <p>,
 * because a <pre> cannot sit inside a paragraph; each run of ordinary text
 * becomes its own <p>, so `.some-panel p` rules still apply.
 *
 * source="bank" (the default) is question-bank text: strict fences, and
 * backticks elsewhere are shown as written. source="ai" is a model's reply:
 * CommonMark fences and `inline code`. See server/rich-text.mjs for why.
 */
export default function RichText({
  text,
  source = 'bank',
  className = ''
}) {
  const ai = source === 'ai';
  const segments = useMemo(() => splitFences(text, {
    strict: !ai
  }), [text, ai]);
  return <div className={('rich-text ' + className).trim()}>
    {segments.map((segment, i) => 'code' in segment ? <CodeBlock key={i} code={segment.code} lang={segment.lang} /> : segment.text.trim() ? <p key={i}>{ai ? <InlineText text={segment.text} /> : segment.text}</p> : null)}
  </div>;
}
