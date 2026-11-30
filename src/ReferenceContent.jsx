import React from 'react';
import RichText from './RichText';
export default function ReferenceContent({
  reference
}) {
  if (!reference?.explanation && !reference?.referenceImages?.length) return null;
  return <div className="reference-explanation">
  <h3>参考答案与解析</h3>
  {reference.explanation && <RichText text={reference.explanation} />}
  {reference.referenceImages?.map((img, i) => <figure className="reference-figure" key={i}>
    <img src={img.src} alt={img.alt} loading="lazy" />
    <figcaption>{img.alt}</figcaption>
    <details className="reference-zoom">
      <summary>查看原尺寸（可左右滑动）</summary>
      <div tabIndex={0} aria-label={img.alt + '原图，可滚动'}>
        <img src={img.src} alt={img.alt + '原图'} />
      </div>
    </details>
  </figure>)}
 </div>;
}
