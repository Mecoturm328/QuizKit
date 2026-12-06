import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Search, ChevronLeft, ChevronRight, Pencil, Trash2, Eye, Check, Loader2, ArrowUp, ArrowDown } from 'lucide-react';
import { api, typeLabels } from './api';
import ReferenceContent from './ReferenceContent';
import QuestionPrompt from './QuestionPrompt';
import PromptImageEditor from './PromptImageEditor';
import { questionSchema, isSubjective } from '../server/questions.mjs';
import TextArea from './TextArea';
import { newQuestion, addOption, removeOption, moveAnswer, connectAnswer, answerText } from './question-editor.mjs';
export default function QuestionManager({
  bank,
  onBack,
  notify,
  refresh,
  Modal,
  onDirtyChange
}) {
  const [search, setSearch] = useState(''),
    [type, setType] = useState('all'),
    [page, setPage] = useState(1),
    [reload, setReload] = useState(0);
  const [data, setData] = useState(null),
    [error, setError] = useState(''),
    [loading, setLoading] = useState(true),
    [opening, setOpening] = useState(false);
  const [selected, setSelected] = useState(null),
    [mode, setMode] = useState('list'),
    [deleting, setDeleting] = useState(null),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => api('/banks/' + bank.id + '/questions?' + new URLSearchParams({
      search,
      type,
      page,
      pageSize: 20
    })).then(value => {
      if (!live) return;
      if (page > 1 && !value.items.length) {
        setPage(Math.max(1, Math.ceil(value.total / 20)));
        return;
      }
      setData(value);
    }).catch(e => {
      if (live) setError(e.message);
    }).finally(() => {
      if (live) setLoading(false);
    }), 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [bank.id, search, type, page, reload]);
  const closeDelete = useCallback(() => {
    if (!busy) setDeleting(null);
  }, [busy]);
  function backToList() {
    setSelected(null);
    setMode('list');
  }
  async function open(q, nextMode) {
    setOpening(true);
    try {
      setSelected(await api('/questions/' + q.id));
      setMode(nextMode);
      window.scrollTo({
        top: 0
      });
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setOpening(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      await api('/questions/' + deleting.id, {
        method: 'DELETE',
        body: {
          revision: deleting.revision
        }
      });
      setDeleting(null);
      backToList();
      setReload(n => n + 1);
      refresh();
      notify('题目已删除');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  async function saved(q) {
    setSelected(q);
    setMode('detail');
    setReload(n => n + 1);
    refresh();
    notify('题目已保存');
    window.scrollTo({
      top: 0
    });
  }
  if (mode === 'new' || mode === 'edit') return <QuestionEditor key={selected ? selected.id + ':' + selected.revision : 'new'} bank={bank} initial={mode === 'edit' ? selected : null} onSaved={saved} onCancel={() => selected ? setMode('detail') : backToList()} Modal={Modal} onDirtyChange={onDirtyChange} />;
  return <>
  <button className="text-button manager-back" onClick={mode === 'detail' ? backToList : onBack}>
    <ChevronLeft size={17} />
    {mode === 'detail' ? '返回题目列表' : '返回题库'}
  </button>
  <div className="page-heading manager-heading"><div>
    <h1>{mode === 'detail' ? '题目详情' : '管理题目'}</h1>
    <p>{bank.name}{mode === 'list' && data ? ` · 筛选结果 ${data.total} 道题` : ''}</p>
  </div>{mode === 'list' ? <button className="primary" onClick={() => {
        setSelected(null);
        setMode('new');
      }}><Plus size={17} />新增题目</button> : <div className="heading-actions">
        <button className="secondary" onClick={() => setDeleting(selected)}><Trash2 size={16} />删除</button>
        <button className="primary" disabled={opening} onClick={() => open(selected, 'edit')}><Pencil size={16} />编辑题目</button>
      </div>}</div>
  {mode === 'detail' ? <section className="glass question-detail">
    <div className="question-tags">
      <span className="tag">{typeLabels[selected.type]}</span>
      <span>{selected.difficulty}</span>
      <span>{selected.tag}</span>
    </div>
    <QuestionPrompt question={selected} />
    {selected.options.length > 0 && <div className={'detail-options ' + (selected.type === 'match' ? 'detail-match' : '')}>
      <div>
        <h3>{selected.type === 'match' ? '左侧内容' : '选项'}</h3>
        {selected.options.map((o, i) => <p key={o.id}><b>{i + 1}.</b> {o.text}</p>)}
      </div>
      {selected.type === 'match' && <div>
        <h3>右侧内容</h3>
        {selected.right.map((o, i) => <p key={o.id}><b>{i + 1}.</b> {o.text}</p>)}
      </div>}
    </div>}
    <div className="detail-answer"><h3>正确答案</h3><p>{answerText(selected)}</p></div>
    <ReferenceContent reference={selected} />
  </section> : <>
   <div className="filter-bar manager-filters"><label className="search"><Search size={16} /><input aria-label="搜索题目" placeholder="搜索题干或标签…" value={search} maxLength={200} onChange={e => {
            setSearch(e.target.value);
            setPage(1);
          }} /></label><label className="manager-type">题型<select value={type} onChange={e => {
            setType(e.target.value);
            setPage(1);
          }}>
            <option value="all">全部题型</option>
            {Object.entries(typeLabels).map(([key, label]) => <option key={key} value={key}>
              {label}
            </option>)}
          </select></label></div>
   {loading ? <div className="loading"><Loader2 size={22} className="spin" />加载题目…</div> : error ? <div className="empty">
     <p role="alert">{error}</p>
     <button className="secondary" onClick={() => setReload(n => n + 1)}>重试</button>
   </div> : !data?.items.length ? <div className="empty glass">
     <h3>{search || type !== 'all' ? '没有匹配的题目' : '题库中还没有题目'}</h3>
     <p>{search || type !== 'all' ? '换个关键词或题型试试。' : '点击「新增题目」添加第一道题。'}</p>
   </div> : <div className="question-list">
     {data.items.map((q, i) => <article key={q.id} className="question-row glass managed-question">
       <span className="row-number">{(page - 1) * 20 + i + 1}</span>
       <div className="question-row-body">
         <div className="question-tags">
           <span className="tag">{typeLabels[q.type]}</span>
           <span>{q.difficulty}</span>
           <span>{q.tag}</span>
         </div>
         <button className="question-title" disabled={opening} onClick={() => open(q, 'detail')}>
           {q.prompt}
         </button>
       </div>
       <div className="manager-row-actions">
         <button className="icon-button" aria-label={'查看第 ' + ((page - 1) * 20 + i + 1) + ' 题'} title="查看题目" disabled={opening} onClick={() => open(q, 'detail')}>
           <Eye size={17} />
         </button>
         <button className="icon-button" aria-label={'编辑第 ' + ((page - 1) * 20 + i + 1) + ' 题'} title="编辑题目" disabled={opening} onClick={() => open(q, 'edit')}>
           <Pencil size={17} />
         </button>
         <button className="icon-button red-text" aria-label={'删除第 ' + ((page - 1) * 20 + i + 1) + ' 题'} title="删除题目" onClick={() => setDeleting(q)}>
           <Trash2 size={17} />
         </button>
       </div>
     </article>)}
   </div>}
   {data && !error && <div className="question-pagination manager-pagination">
     <button className="secondary" disabled={loading || page === 1} onClick={() => setPage(p => p - 1)}><ChevronLeft size={16} />上一页</button>
     <span>第 {page} / {Math.max(1, Math.ceil(data.total / 20))} 页</span>
     <button className="secondary" disabled={loading || page * 20 >= data.total} onClick={() => setPage(p => p + 1)}>下一页<ChevronRight size={16} /></button>
   </div>}
  </>}
  {deleting && <Modal title="删除这道题？" onClose={closeDelete}>
    <p className="delete-question-prompt">{deleting.prompt}</p>
    <p>该题的历史作答、错题记录和收藏也会删除，无法撤销。其他题目不受影响。</p>
    <div className="modal-actions">
      <button className="secondary" disabled={busy} onClick={closeDelete}>取消</button>
      <button className="danger" disabled={busy} onClick={remove}>{busy ? '删除中…' : '确认删除'}</button>
    </div>
  </Modal>}
 </>;
}
function QuestionEditor({
  bank,
  initial,
  onSaved,
  onCancel,
  Modal,
  onDirtyChange
}) {
  const [draft, setDraft] = useState(() => initial ? questionSchema.parse(initial) : newQuestion()),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [discard, setDiscard] = useState(false),
    [pendingType, setPendingType] = useState(null),
    [imagesBusy, setImagesBusy] = useState(false);
  const original = initial ? questionSchema.parse(initial) : newQuestion();
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  const closeDiscard = useCallback(() => setDiscard(false), []),
    closeType = useCallback(() => setPendingType(null), []);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    const handler = e => {
      if (dirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty]);
  function cancel() {
    if (dirty) setDiscard(true); else onCancel();
  }
  function field(key, value) {
    setDraft(q => ({
      ...q,
      [key]: value
    }));
    setError('');
  }
  function text(side, index, value) {
    setDraft(q => ({
      ...q,
      [side]: q[side].map((o, i) => i === index ? {
        ...o,
        text: value
      } : o)
    }));
  }
  function switchType() {
    setDraft(q => ({
      ...newQuestion(pendingType),
      prompt: q.prompt,
      promptImages: q.promptImages,
      explanation: q.explanation,
      referenceImages: q.referenceImages,
      tag: q.tag,
      difficulty: q.difficulty
    }));
    setPendingType(null);
    setError('');
  }
  async function submit(e) {
    e.preventDefault();
    setError('');
    const parsed = questionSchema.safeParse(draft);
    if (!parsed.success) {
      setError(parsed.error.issues.map(issue => issue.code === 'custom' ? issue.message.startsWith('多选答案') ? '请至少勾选一个正确选项。' : issue.message.startsWith('答案必须') ? '请选择一个正确选项。' : issue.message.startsWith('填空答案') ? '请为每一个空填写答案。' : issue.message.startsWith('连线答案') ? '请为左右两侧设置完整且不重复的对应关系。' : issue.message.startsWith('排序答案') ? '请为所有排序项设置正确顺序。' : issue.message : '请完整填写题干、选项及答案，并检查内容长度。').filter((v, i, a) => a.indexOf(v) === i).join('；'));
      return;
    }
    setBusy(true);
    try {
      const q = await api(initial ? '/questions/' + initial.id : '/banks/' + bank.id + '/questions', {
        method: initial ? 'PUT' : 'POST',
        body: initial ? {
          revision: initial.revision,
          question: parsed.data
        } : parsed.data
      });
      onSaved(q);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return <>
  <button className="text-button manager-back" disabled={busy || imagesBusy} onClick={cancel}><ChevronLeft size={17} />返回</button>
  <div className="page-heading">
    <div><h1>{initial ? '编辑题目' : '新增题目'}</h1><p>{bank.name}</p></div>
  </div>
  <form className="glass question-editor" onSubmit={submit}>
   <fieldset disabled={busy || imagesBusy}>
    <div className="form-grid">
      <label>题型<select value={draft.type} onChange={e => setPendingType(e.target.value)}>
        {Object.entries(typeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>难度<select value={draft.difficulty} onChange={e => field('difficulty', e.target.value)}>
        {['简单', '适中', '困难'].map(v => <option key={v}>{v}</option>)}
      </select></label>
    </div>
    <label>题干<TextArea required maxLength={10000} value={draft.prompt} onChange={e => field('prompt', e.target.value)} placeholder={draft.type === 'blank' ? '使用 ____ 标记空白，答案按空白出现顺序填写' : '请输入题目内容'} /></label>
    <PromptImageEditor question={draft} onChange={setDraft} disabled={busy} onBusyChange={setImagesBusy} />
    {!!draft.promptImages?.length && <details>
      <summary>预览图文题干</summary>
      <QuestionPrompt question={draft} />
    </details>}
    {['single', 'multiple', 'boolean'].includes(draft.type) && <section className="editor-section">
      <h2>选项与正确答案</h2>
      <p>{draft.type === 'multiple' ? '勾选所有正确选项。' : '点选一个正确选项。'}</p>
      <div className="editor-options">
        {draft.options.map((o, i) => <div className="editor-option" key={o.id}>
          <label className="correct-choice">
            <input type={draft.type === 'multiple' ? 'checkbox' : 'radio'} name="correct-answer" aria-label={'选项 ' + (i + 1) + ' 为正确答案'} checked={Array.isArray(draft.answer) ? draft.answer.includes(o.id) : draft.answer === o.id} onChange={e => field('answer', draft.type === 'multiple' ? e.target.checked ? [...draft.answer, o.id] : draft.answer.filter(a => a !== o.id) : o.id)} />
            <span>{i + 1}</span>
          </label>
          <input required maxLength={2000} aria-label={'选项 ' + (i + 1)} placeholder="选项内容" value={o.text} onChange={e => text('options', i, e.target.value)} />
          {draft.type !== 'boolean' && <button type="button" className="icon-button" aria-label={'移除选项 ' + (i + 1)} disabled={draft.options.length <= 2} onClick={() => setDraft(removeOption(draft, o.id))}>
            <Trash2 size={16} />
          </button>}
        </div>)}
      </div>
      {draft.type !== 'boolean' && <button type="button" className="text-button" disabled={draft.options.length >= 20} onClick={() => setDraft(addOption(draft))}><Plus size={16} />添加选项</button>}
    </section>}
    {draft.type === 'blank' && <section className="editor-section">
      <h2>填空答案</h2>
      <p>按题干中空白的顺序填写；同一空的多个可接受答案用 | 分隔。</p>
      {draft.answer.map((a, i) => <div className="editor-option" key={i}>
        <span className="blank-number">第 {i + 1} 空</span>
        <input required maxLength={2000} aria-label={'第 ' + (i + 1) + ' 空答案'} value={a} onChange={e => field('answer', draft.answer.map((v, j) => i === j ? e.target.value : v))} />
        <button type="button" className="icon-button" aria-label={'移除第 ' + (i + 1) + ' 空'} disabled={draft.answer.length <= 1} onClick={() => field('answer', draft.answer.filter((_, j) => j !== i))}>
          <Trash2 size={16} />
        </button>
      </div>)}
      <button type="button" className="text-button" disabled={draft.answer.length >= 20} onClick={() => field('answer', [...draft.answer, ''])}><Plus size={16} />添加空白</button>
    </section>}
    {draft.type === 'order' && <section className="editor-section">
      <h2>排序内容</h2>
      <p>填写每一项，再用下方箭头设置正确顺序。</p>
      {draft.options.map((o, i) => <div className="editor-option" key={o.id}>
        <span>{i + 1}</span>
        <input required maxLength={2000} aria-label={'排序项 ' + (i + 1)} value={o.text} onChange={e => text('options', i, e.target.value)} />
        <button type="button" className="icon-button" aria-label={'移除排序项 ' + (i + 1)} disabled={draft.options.length <= 2} onClick={() => setDraft(removeOption(draft, o.id))}>
          <Trash2 size={16} />
        </button>
      </div>)}
      <button type="button" className="text-button" disabled={draft.options.length >= 20} onClick={() => setDraft(addOption(draft))}><Plus size={16} />添加排序项</button>
      <h3>正确顺序</h3>
      <ol className="editor-order">
        {draft.answer.map((id, i) => <li key={id}>
          <span>{draft.options.find(o => o.id === id)?.text || '未填写内容'}</span>
          <button type="button" className="icon-button" aria-label={'上移第 ' + (i + 1) + ' 项'} disabled={i === 0} onClick={() => setDraft(moveAnswer(draft, i, -1))}>
            <ArrowUp size={16} />
          </button>
          <button type="button" className="icon-button" aria-label={'下移第 ' + (i + 1) + ' 项'} disabled={i === draft.answer.length - 1} onClick={() => setDraft(moveAnswer(draft, i, 1))}>
            <ArrowDown size={16} />
          </button>
        </li>)}
      </ol>
    </section>}
    {draft.type === 'match' && <section className="editor-section">
      <h2>连线内容</h2>
      <p>分别填写左右两侧内容，再选择一一对应的正确连线。</p>
      <div className="form-grid match-editor-columns">
        {['options', 'right'].map(side => <div key={side}>
          <h3>{side === 'options' ? '左侧' : '右侧'}</h3>
          {draft[side].map((o, i) => <label key={o.id}>{side === 'options' ? '左' : '右'} {i + 1}<input required maxLength={2000} value={o.text} onChange={e => text(side, i, e.target.value)} /></label>)}
        </div>)}
      </div>
      <button type="button" className="text-button" disabled={draft.options.length >= 20} onClick={() => setDraft(addOption(draft))}><Plus size={16} />添加一组内容</button>
      <h3>正确连线</h3>
      <p>选择已配对的右侧内容时，两条连线会自动交换。</p>
      {draft.options.map((o, i) => <div className="editor-option match-answer-row" key={o.id}>
        <span>{o.text || '左 ' + (i + 1)}</span>
        <select aria-label={'左 ' + (i + 1) + ' 对应答案'} value={draft.answer[o.id]} onChange={e => setDraft(connectAnswer(draft, o.id, e.target.value))}>
          {draft.right.map((r, j) => <option value={r.id} key={r.id}>{r.text || '右 ' + (j + 1)}</option>)}
        </select>
        <button type="button" className="icon-button" aria-label={'移除第 ' + (i + 1) + ' 组连线'} disabled={draft.options.length <= 2} onClick={() => setDraft(removeOption(draft, o.id))}>
          <Trash2 size={16} />
        </button>
      </div>)}
    </section>}
    <label>标签<input maxLength={60} value={draft.tag} onChange={e => field('tag', e.target.value)} placeholder="例如：数据库基础" /></label>
    <label>
      {isSubjective(draft.type) ? '参考答案与评分要点（必填）' : '题目解析'}
      <TextArea required={isSubjective(draft.type)} maxLength={20000} value={draft.explanation} onChange={e => field('explanation', e.target.value)} placeholder={isSubjective(draft.type) ? '填写完整参考答案和评分要点，供 AI 评分或自行评价' : '填写解题思路（选填）'} />
    </label>
    <section className="editor-section"><h2>参考图（最多 4 张）</h2><p>查看解析时显示，支持 PNG、JPEG、WebP，每张最多 1.4 MB。</p><label>添加参考图<input type="file" accept="image/png,image/jpeg,image/webp" disabled={(draft.referenceImages || []).length >= 4} onChange={async e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > 1400000) {
                setError('请选择 1.4 MB 以内的 PNG、JPEG 或 WebP 图片');
                return;
              }
              try {
                const src = await new Promise((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(reader.result);
                  reader.onerror = () => reject(new Error('图片读取失败'));
                  reader.readAsDataURL(file);
                });
                setDraft(q => ({
                  ...q,
                  referenceImages: [...(q.referenceImages || []), {
                    src,
                    alt: file.name
                  }].slice(0, 4)
                }));
              } catch (e) {
                setError(e.message);
              }
            }} /></label>{(draft.referenceImages || []).map((img, i) => <div key={i}><ReferenceContent reference={{
              referenceImages: [img]
            }} /><button type="button" className="text-button red-text" onClick={() => field('referenceImages', draft.referenceImages.filter((_, j) => i !== j))}>移除参考图 {i + 1}</button></div>)}</section>
    {initial && <p className="muted-text">修改题干、选项、答案或主观题参考解析后，该题掌握进度和连续答对次数将重置。历史作答、收藏及错题归属保留。</p>}
   </fieldset>
   {error && <div role="alert" className="editor-error">{error}</div>}
   <div className="editor-actions">
     <button type="button" className="secondary" disabled={busy || imagesBusy} onClick={cancel}>取消</button>
     <button className="primary" disabled={busy || imagesBusy}>{busy ? <Loader2 size={17} className="spin" /> : <Check size={17} />} {busy ? '保存中…' : '保存题目'}</button>
   </div>
  </form>
  {discard && <Modal title="放弃未保存的修改？" onClose={closeDiscard}>
    <p>返回后，当前编辑内容不会保存。</p>
    <div className="modal-actions">
      <button className="secondary" onClick={closeDiscard}>继续编辑</button>
      <button className="danger" onClick={onCancel}>放弃修改</button>
    </div>
  </Modal>}
  {pendingType && <Modal title="切换题型？" onClose={closeType}>
    <p>题干、解析、标签和难度会保留；选项和答案将按新题型重新填写。</p>
    <div className="modal-actions">
      <button className="secondary" onClick={closeType}>取消</button>
      <button className="primary" onClick={switchType}>切换题型</button>
    </div>
  </Modal>}
 </>;
}
