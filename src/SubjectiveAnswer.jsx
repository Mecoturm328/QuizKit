import React from 'react';
import { Sparkles, Loader2, Upload, X } from 'lucide-react';
import ReferenceContent from './ReferenceContent';
import TextArea from './TextArea';
import './subjective-grading.css';
import { removedNotice } from './practice-utils.mjs';
export function AIGradeResult({
  grading,
  result,
  removedText = removedNotice(false, false)
}) {
  if (!grading) return null;
  return <section className="ai-grade-result" aria-label="AI 评分结果">
    <div className="ai-grade-heading">
      <div>
        <span>AI 评分</span>
        <strong>{grading.score}<small> / {grading.maxScore}</small></strong>
      </div>
      <b>{result.correct ? '已达到掌握标准' : '需复习'}</b>
    </div>
    <p>{grading.summary}</p>
    <p className="muted-text">{grading.threshold} 分及以上计为已掌握。{result.removed ? removedText : result.wrong ? '本题仍在错题集中，可继续巩固。' : ''}</p>
    <ul className="grading-criteria">
      {grading.criteria.map((c, i) => <li key={i}>
        <div><strong>{c.criterion}</strong><b>{c.score} / {c.maxScore}</b></div>
        <p>{c.feedback}</p>
      </li>)}
    </ul>
    {grading.missingPoints.length > 0 && <div>
      <h4>遗漏与错误</h4>
      <ul>{grading.missingPoints.map((s, i) => <li key={i}>{s}</li>)}</ul>
    </div>}
    {grading.suggestions.length > 0 && <div>
      <h4>改进建议</h4>
      <ul>{grading.suggestions.map((s, i) => <li key={i}>{s}</li>)}</ul>
    </div>}
    <small className="muted-text">由 {grading.model} 评分 · AI 评分供练习参考，请结合教材核对。</small>
  </section>;
}
export default function SubjectiveAnswer({
  question,
  answer,
  images,
  result,
  reference,
  busy,
  grading,
  error,
  onAnswer,
  onAddImages,
  onRemoveImage,
  onGrade,
  onReveal,
  onAssess,
  onRetry,
  includeBookmarked = false
}) {
  const canGrade = Boolean(answer?.trim() || images.length);
  return <div className="subjective-answer">
  <label>我的作答<TextArea rows={6} maxLength={10000} value={answer || ''} disabled={Boolean(result) || busy} onChange={e => onAnswer(e.target.value)} placeholder={question.type === 'drawing' ? '上传画好的图，或完整写出图中的结点、连线、条件和表格内容…' : '写下你的答案或关键要点，AI 将对照参考答案评分…'} /></label>
  {!result && <label className="answer-image-upload"><span><Upload size={16} />上传作答图片（最多 4 张）</span><input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={busy || images.length >= 4} onChange={e => {
        const files = [...e.target.files];
        e.target.value = '';
        if (files.length) void onAddImages(files);
      }} /><small>支持拍照后的 PNG、JPEG、WebP，每张原图最多 10 MB，大图自动缩小。图片评分需使用支持图片的模型。</small></label>}
  {images.length > 0 && <div className="answer-image-list">
    {images.map((img, i) => <figure key={i}>
      <img src={img.src} alt={img.alt || '作答图片 ' + (i + 1)} />
      <figcaption>作答图片 {i + 1}</figcaption>
      <details className="reference-zoom">
        <summary>查看大图</summary>
        <div tabIndex={0} aria-label={'作答图片 ' + (i + 1) + '原图，可滚动'}>
          <img src={img.src} alt={'作答图片 ' + (i + 1) + '原图'} />
        </div>
      </details>
      {!result && <button className="icon-button" disabled={busy} onClick={() => onRemoveImage(i)} aria-label={'移除作答图片 ' + (i + 1)}>
        <X size={16} />
      </button>}
    </figure>)}
  </div>}
  {!result && <><p className="muted-text">满分 100，80 分及以上计为已掌握；低于 80 分加入错题集。点击评分会把题目、参考答案及本次作答发送给你配置的 AI 服务。</p><div className="subjective-submit-actions">
    <button className="primary" disabled={busy || !canGrade} onClick={onGrade}>{grading ? <Loader2 className="spin" size={17} /> : <Sparkles size={17} />} {grading ? '正在评分…' : '提交 AI 评分'}</button>
    {!reference && <button className="secondary" disabled={busy} onClick={onReveal}>查看参考答案并自评</button>}
  </div>{error && <p className="grading-error" role="alert">{error}</p>}</>}
  {reference && !result && <><ReferenceContent reference={reference} /><p className="muted-text">也可以自行判断掌握情况；选择自评不会调用 AI。</p><div className="self-assessment-actions">
    <button className="secondary" disabled={busy} onClick={() => onAssess(false)}>需复习 · 加入错题</button>
    <button className="primary" disabled={busy} onClick={() => onAssess(true)}>已掌握</button>
  </div></>}
  {result && (result.aiGrading ? <AIGradeResult grading={result.aiGrading} result={result} removedText={removedNotice(question.bookmarked, includeBookmarked)} /> : <p role="status" className="self-assessment-result">自评：{result.correct ? '已掌握' : '需复习 · 已加入错题集'}</p>)}
  {result && onRetry && <button className="secondary" disabled={busy} onClick={onRetry}>重新作答</button>}
 </div>;
}
