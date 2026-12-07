import { AlertCircle, ArrowRight, Check, CheckCircle2, ChevronLeft, ChevronRight, Download, FileText, History, KeyRound, Loader2, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { Modal } from './ui';
import PromptImageEditor from './PromptImageEditor';
import QuestionPrompt from './QuestionPrompt';
import React, { useEffect, useRef, useState } from 'react';
import ReferenceContent from './ReferenceContent';
import { api, typeLabels } from './api';
import TextArea from './TextArea';
import { bankFileSchema, isSubjective, recordsSummary } from '../server/questions.mjs';
export default function ImportPage({
  notify,
  onSaved,
  goSettings
}) {
  const [ruleNotice, setRuleNotice] = useState(''),
    [recordsSkipped, setRecordsSkipped] = useState(0),
    [importImages, setImportImages] = useState([]);
  const [phase, setPhase] = useState('upload'),
    [text, setText] = useState(''),
    [draft, setDraft] = useState(null),
    [busy, setBusy] = useState(false),
    [fileName, setFileName] = useState(''),
    [raw, setRaw] = useState(''),
    [editRaw, setEditRaw] = useState(false),
    [drag, setDrag] = useState(false),
    [config, setConfig] = useState(null);
  const fileRef = useRef();
  useEffect(() => {
    api('/ai/config').then(setConfig).catch(e => notify(e.message, 'error'));
  }, []);
  async function upload(file) {
    if (!file) return;
    setBusy(true);
    setFileName(file.name);
    setImportImages([]);
    try {
      const form = new FormData();
      form.append('file', file);
      const data = await api('/import/extract', {
        method: 'POST',
        body: form
      });
      setRecordsSkipped(data.recordsSkipped || 0);
      if (data.structured) {
        setDraft(data.structured);
        setPhase('preview');
      } else {
        setText(data.text);
        setImportImages(data.images || []);
        setRuleNotice([data.ruleError, data.warning].filter(Boolean).join('。'));
        setPhase('text');
      }
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }
  async function parseText() {
    setBusy(true);
    try {
      const data = await api('/import/parse', {
        method: 'POST',
        body: {
          text,
          name: (fileName || '粘贴的题库').slice(0, 100),
          images: importImages
        }
      });
      setRecordsSkipped(0);
      setDraft(data.structured);
      setRuleNotice('');
      setPhase('preview');
    } catch (e) {
      setRuleNotice(e.message);
      setPhase('text');
    } finally {
      setBusy(false);
    }
  }
  async function organize() {
    if (importImages.length) {
      notify('带图文档请按格式直接识别，以保留图片', 'error');
      return;
    }
    setBusy(true);
    try {
      const data = await api('/import/ai', {
        method: 'POST',
        body: {
          text
        }
      });
      setRecordsSkipped(0);
      setDraft(data.structured);
      setPhase('preview');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    setBusy(true);
    try {
      const saved = await api('/import/save', {
        method: 'POST',
        body: draft
      });
      const r = saved.restored,
        skipped = recordsSkipped + (r?.skipped || 0);
      notify(`已导入 ${draft.questions.length} 道题目` + (r?.questions ? `，恢复 ${r.questions} 道题的答题记录（${r.attempts} 次作答${r.changed ? `；其中 ${r.changed} 道改过题目，掌握进度从头计算` : ''}）` : '') + (skipped ? `；${skipped} 道题的答题记录不是本账号导出的或被改动过，未导入` : ''));
      onSaved();
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const summary = draft ? recordsSummary(draft.questions) : {
    questions: 0,
    attempts: 0
  };
  return <><div className="page-heading">
    <div><h1>导入题目</h1><p>上传文档或粘贴文字，核对后保存为题库。</p></div>
  </div><div className="import-steps">
    {['上传 / 粘贴', '整理与核对', '保存到题库'].map((s, i) => <React.Fragment key={s}>
      <span className={(phase === 'upload' ? 0 : phase === 'text' ? 1 : 2) >= i ? 'active' : ''}>
        <b>{i + 1}</b>
        {s}
      </span>
      {i < 2 && <div />}
    </React.Fragment>)}
  </div>
 {phase === 'upload' && <div className="import-layout"><section className="import-card glass"><div className={'drop-zone ' + (drag ? 'dragover' : '')} onDragOver={e => {
          e.preventDefault();
          setDrag(true);
        }} onDragLeave={() => setDrag(false)} onDrop={e => {
          e.preventDefault();
          setDrag(false);
          if (!busy) upload(e.dataTransfer.files[0]);
        }}>
   <div className="upload-art"><FileText size={44} /><span><Plus size={16} /></span></div>
   <h2>拖入你的学习资料</h2>
   <p>或点击下方按钮，从设备中选择文件</p>
   <input ref={fileRef} type="file" hidden accept=".pdf,.docx,.xlsx,.csv,.txt,.md,.json" onChange={e => upload(e.target.files[0])} />
   <button className="primary" disabled={busy} onClick={() => fileRef.current.click()}>{busy ? <Loader2 size={17} className="spin" /> : <Upload size={17} />} {busy ? '正在读取文档…' : '选择文件'}</button>
   <small>PDF、DOCX、XLSX、CSV、TXT、Markdown、JSON · 最大 10 MB（导出的题库 JSON 最大 45 MB）</small>
 </div><div className="or-divider"><span />或者直接粘贴文字<span /></div><TextArea className="paste-input" value={text} onChange={e => setText(e.target.value)} placeholder={'1.【单选题】以下哪个是关系型数据库？\nA. PostgreSQL\nB. Redis\n答案:A\n解析:PostgreSQL 是关系型数据库。\n\n2.【名词解释】解释软件工程。\n答案:参考定义与要点…'} /><div className="import-actions">
          <span>固定格式直接识别，无需 AI；只有主动选择 AI 时才发送给模型。</span>
          <button className="secondary" disabled={busy || text.trim().length < 8} onClick={parseText}>直接识别 <ArrowRight size={16} /></button>
        </div></section><aside>
          <div className="glass import-help">
            <span className="ai-icon"><Sparkles size={22} /></span>
            <h3>直接导入，无需 AI</h3>
            <ul>
              <li><Check size={16} />支持九种题型与主观题自评</li>
              <li><Check size={16} />Word 图文混排自动保留题干图</li>
              <li><Check size={16} />预览核对后再入库</li>
            </ul>
            <div className="divider" />
            <h4>已经有标准题库？</h4>
            <p>JSON、标准表头 CSV / Excel 直接导入。Word / 文本使用连续题号、逐行选项、答案:、解析:；Word 题干可直接插入图片（建议使用“与文字在一行”），每题最多 8 张题干图、4 张参考图；主观题可加【名词解释】【简答题】【画图题】标记。</p>
            <a className="text-button" href="/examples/template.json" download><Download size={15} />下载 JSON 模板</a>
            <a className="text-button" href="/examples/template-full.json" download title="演示全部可选字段：标签、难度、代码框、题干图片、参考图、填空别名等，每题解析里写明了规则"><Download size={15} />下载完整 JSON 模板</a>
            <a className="text-button" href="/examples/template.csv" download><Download size={15} />下载 CSV 模板</a>
            <p className="small-note">PDF 需包含可提取文字；扫描件请先 OCR。旧版 DOC / XLS 请另存为 DOCX / XLSX。</p>
          </div>
        </aside></div>}
 {phase === 'text' && <section className="glass import-card">
   <div className="section-heading">
     <h2>核对文档内容</h2>
     <span className="tag neutral">{fileName || '粘贴的文字'}</span>
   </div>
   <p className="muted-text">先尝试按规则直接识别。每题从连续题号开始，选项各占一行，使用答案:与解析:。规则解析有歧义会停止，不会悄悄跳过题目；复杂格式可自行选择 AI 整理。</p>
   {ruleNotice && <div className="notice-banner" role="status">{ruleNotice}</div>}
   <TextArea className="extracted-text" value={text} onChange={e => setText(e.target.value)} maxLength={80000} />
   {!config?.configured && <div className="notice-banner">
     <KeyRound size={18} />
     <span>直接识别不需要 AI 配置。如要使用 AI 整理，可先配置模型服务。</span>
     <button className="text-button" onClick={goSettings}>去设置</button>
   </div>}
   <div className="import-actions">
     <button className="secondary" onClick={() => setPhase('upload')} disabled={busy}><ChevronLeft size={16} />返回</button>
     <span>{text.length.toLocaleString()} / 80,000 字符</span>
     <button className="primary" disabled={busy || text.trim().length < 8} onClick={parseText}>
       {busy ? '正在处理…' : '按格式直接识别（无需 AI）'}
     </button>
     <button className="primary" disabled={busy || importImages.length > 0 || !config?.configured || text.trim().length < 8} onClick={organize}>{busy ? <Loader2 size={17} className="spin" /> : <Sparkles size={17} />} {busy ? 'AI 正在整理，请稍候…' : 'AI 整理为题库'}</button>
   </div>
 </section>}
 {phase === 'preview' && draft && <section className="glass import-card"><div className="section-heading"><h2>题目预览</h2><button className="text-button" disabled={busy} onClick={() => {
          setRaw(JSON.stringify(draft, null, 2));
          setEditRaw(true);
        }}>编辑完整题目 JSON</button></div><fieldset className="import-fields" disabled={busy}><div className="form-grid"><label>题库名称<input value={draft.name} maxLength={100} onChange={e => setDraft({
              ...draft,
              name: e.target.value
            })} /></label><label>题库简介<input value={draft.description || ''} maxLength={400} onChange={e => setDraft({
              ...draft,
              description: e.target.value
            })} /></label></div><div className="notice-banner">
              <CheckCircle2 size={18} />
              <span>已识别 {draft.questions.length} 道题目。请核对题型、总题数、选项及答案。主观题参考答案在解析中，自评后记录进度。</span>
            </div>{recordsSkipped > 0 && <div className="notice-banner warning" role="alert">
              <AlertCircle size={18} />
              <span>这份文件里有 {recordsSkipped} 道题的答题记录不是当前账号导出的，或者被手动改动过，导入时只导入题目、不带这些记录。</span>
            </div>}{summary.questions > 0 && <div className="notice-banner">
              <History size={18} />
              <span>文件带有 {summary.questions} 道题的答题记录（{summary.attempts} 次作答），会随题目导入新题库；原题库和它的记录保持不变，统计里同一次作答只算一次。改过题干、选项或答案的题，作答历史保留，掌握进度从头计算。</span>
            </div>}<div className="import-preview">{draft.questions.map((q, i) => <details key={i} open={i === 0}><summary>
              <span className="tag">{typeLabels[q.type]}</span>
              <strong>{i + 1}. {q.prompt}</strong>
              {Array.isArray(q.records?.attempts) && <span className="tag">{q.records.attempts.length} 次作答</span>}
              <ChevronRight size={16} />
            </summary><div className="preview-question">{isSubjective(q.type) && <label>主观题类型<select value={q.type} onChange={e => setDraft({
                  ...draft,
                  questions: draft.questions.map((old, j) => j === i ? {
                    ...old,
                    type: e.target.value
                  } : old)
                })}>
              {['definition', 'short', 'drawing'].map(t => <option key={t} value={t}>{typeLabels[t]}</option>)}
            </select></label>}<label>题干<TextArea value={q.prompt} onChange={e => setDraft({
                  ...draft,
                  questions: draft.questions.map((old, j) => j === i ? {
                    ...old,
                    prompt: e.target.value
                  } : old)
                })} /></label><PromptImageEditor question={q} disabled={busy} onBusyChange={setBusy} onChange={next => setDraft(current => ({
                ...current,
                questions: current.questions.map((old, j) => j === i ? next : old)
              }))} />{!!q.promptImages?.length && <details>
                <summary>预览图文题干</summary>
                <QuestionPrompt question={q} />
              </details>}{q.options?.map(o => <p key={o.id}><b>{o.id}.</b> {o.text}</p>)}{q.right?.length > 0 && <p>右侧：{q.right.map(o => `${o.id}. ${o.text}`).join('；')}</p>}{!isSubjective(q.type) && <label>答案（JSON 格式）<input defaultValue={JSON.stringify(q.answer)} key={JSON.stringify(q.answer)} onBlur={e => {
                  try {
                    const a = JSON.parse(e.target.value);
                    setDraft({
                      ...draft,
                      questions: draft.questions.map((old, j) => j === i ? {
                        ...old,
                        answer: a
                      } : old)
                    });
                  } catch {
                    notify('答案不是有效 JSON，请修改后保存', 'error');
                    e.target.value = JSON.stringify(q.answer);
                  }
                }} /></label>}<label>{isSubjective(q.type) ? '参考答案与自评要点' : '解析'}<TextArea value={q.explanation || ''} onChange={e => setDraft({
                  ...draft,
                  questions: draft.questions.map((old, j) => j === i ? {
                    ...old,
                    explanation: e.target.value
                  } : old)
                })} /></label><ReferenceContent reference={{
                referenceImages: q.referenceImages
              }} /><button className="text-button red-text" onClick={() => setDraft({
                ...draft,
                questions: draft.questions.filter((_, j) => j !== i)
              })}><Trash2 size={14} />移除此题</button></div></details>)}</div></fieldset><div className="import-actions">
                <button className="secondary" disabled={busy} onClick={() => setPhase('upload')}>重新选择</button>
                <button className="primary" disabled={busy || !draft.name.trim() || !draft.questions.length} onClick={save}>{busy ? <Loader2 size={17} className="spin" /> : <Check size={17} />}确认导入 {draft.questions.length} 道题</button>
              </div></section>}
 {editRaw && <Modal title="编辑完整题目数据" onClose={() => setEditRaw(false)}><p>可以修改题型、选项、连线右侧内容及答案。保存入库时会校验所有题目。</p><TextArea className="json-editor" spellCheck={false} value={raw} onChange={e => setRaw(e.target.value)} /><div className="modal-actions"><button className="secondary" onClick={() => setEditRaw(false)}>取消</button><button className="primary" onClick={() => {
          try {
            const parsed = bankFileSchema.parse(JSON.parse(raw));
            setDraft(parsed);
            setEditRaw(false);
          } catch (e) {
            notify(e.message, 'error');
          }
        }}>应用修改</button></div></Modal>}
 </>;
}
