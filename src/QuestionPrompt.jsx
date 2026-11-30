import React from 'react';
import { promptParts } from './prompt-images.mjs';
import { CodeBlock } from './RichText';
import './prompt-images.css';
export default function QuestionPrompt({
  question
}) {
  return <div className="question-prompt">
    {promptParts(question).map((part, i) => part.image ? <figure className="prompt-figure" key={i} data-no-swipe>
      <img src={part.image.src} alt={part.image.alt || `题干图 ${part.index + 1}`} />
      <figcaption>图 {part.index + 1}{part.image.alt ? ' · ' + part.image.alt : ''}</figcaption>
      <details className="reference-zoom">
        <summary>放大查看图片</summary>
        <div tabIndex={0} aria-label={`题干图 ${part.index + 1} 原图，可滚动`}>
          <img src={part.image.src} alt={part.image.alt || `题干图 ${part.index + 1}`} />
        </div>
      </details>
    </figure> : 'code' in part ? <CodeBlock key={i} code={part.code} lang={part.lang} /> : part.text.trim() && <p className="question-prompt-text" key={i}>
      {part.text}
    </p>)}
  </div>;
}
