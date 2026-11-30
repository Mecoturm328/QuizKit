import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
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
    {label && <span className="code-block-lang" aria-hidden="true">{label}</span>}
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
