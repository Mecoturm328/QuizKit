import React, { useState } from 'react';
import { ArrowUp, ArrowDown, Trash2, ImagePlus, Loader2 } from 'lucide-react';
import { readAnswerImage } from './answer-images.mjs';
import { removePromptImage, movePromptImage } from './prompt-images.mjs';
import './prompt-images.css';
export default function PromptImageEditor({
  question,
  onChange,
  disabled = false,
  onBusyChange = () => {}
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const images = question.promptImages || [];
  async function upload(files, replace) {
    if (!files.length) return;
    setError('');
    if (replace === undefined && images.length + files.length > 8) {
      setError('每题最多 8 张题干图，请减少选择数量');
      return;
    }
    setBusy(true);
    onBusyChange(true);
    try {
      const added = await Promise.all(files.map(readAnswerImage));
      const next = replace === undefined ? [...images, ...added] : images.map((img, i) => i === replace ? added[0] : img);
      onChange({
        ...question,
        prompt: question.prompt || '请根据图片作答。',
        promptImages: next
      });
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
      onBusyChange(false);
    }
  }
  return <section className="prompt-image-editor" aria-label="题干图片编辑">
  <div className="section-heading">
    <h3>题干图片 <span className="muted-text">{images.length}/8</span></h3>
    {busy && <Loader2 size={16} className="spin" />}
  </div>
  <p className="muted-text">支持 PNG、JPEG、WebP，可多选或粘贴图片，大图自动缩小。在题干中填写【图1】、【图2】指定插入位置；未标记的图片显示在文字下方。</p>
  <div className="prompt-upload" tabIndex={disabled || busy ? -1 : 0} aria-label="粘贴题干图片" onPaste={e => {
      if (disabled || busy) return;
      const files = [...e.clipboardData.files].filter(f => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        void upload(files);
      }
    }}>
   <label className="secondary"><ImagePlus size={16} />添加题干图片<input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={disabled || busy || images.length >= 8} onChange={e => {
          const files = [...e.target.files];
          e.target.value = '';
          void upload(files);
        }} /></label><span>也可点击此处后粘贴截图</span>
  </div>
  <div className="prompt-edit-images">{images.map((img, i) => <figure key={i}>
   <img src={img.src} alt={img.alt || `题干图 ${i + 1}`} /><label>图 {i + 1} 说明<input maxLength={200} value={img.alt || ''} disabled={disabled || busy} onChange={e => onChange({
            ...question,
            promptImages: images.map((old, j) => i === j ? {
              ...old,
              alt: e.target.value
            } : old)
          })} /></label>
   <div className="prompt-image-actions"><label className="text-button">替换图片<input type="file" accept="image/png,image/jpeg,image/webp" disabled={disabled || busy} onChange={e => {
              const files = [...e.target.files];
              e.target.value = '';
              void upload(files, i);
            }} /></label>
    <button type="button" className="icon-button" aria-label={`上移题干图 ${i + 1}`} disabled={disabled || busy || i === 0} onClick={() => onChange(movePromptImage(question, i, i - 1))}>
      <ArrowUp size={15} />
    </button>
    <button type="button" className="icon-button" aria-label={`下移题干图 ${i + 1}`} disabled={disabled || busy || i === images.length - 1} onClick={() => onChange(movePromptImage(question, i, i + 1))}>
      <ArrowDown size={15} />
    </button>
    <button type="button" className="icon-button red-text" aria-label={`移除题干图 ${i + 1}`} disabled={disabled || busy} onClick={() => onChange(removePromptImage(question, i))}>
      <Trash2 size={15} />
    </button>
   </div>
  </figure>)}</div>{error && <p className="editor-error" role="alert">{error}</p>}
 </section>;
}
