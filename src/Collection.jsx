import { ArrowRight, Bookmark, BrainCircuit, CheckCheck, ChevronLeft, ChevronRight, Play, Search } from 'lucide-react';
import { Empty, Spinner, Toggle } from './ui';
import { api, typeLabels } from './api';
import { useEffect, useRef, useState } from 'react';
export default function Collection({
  bank,
  mode,
  totalWrong,
  user,
  start,
  go,
  notify,
  refresh,
  saveSettings
}) {
  // 错题集 can also list bookmarked questions (a setting, saved per account).
  // The server applies it to this list, to 「开始复习」 and to the counts.
  const withBookmarks = mode === 'wrong' && user.settings.wrongIncludesBookmarked === true;
  const [savingOption, setSavingOption] = useState(false);
  const [questions, setQuestions] = useState(null),
    [filter, setFilter] = useState('all'),
    [query, setQuery] = useState('');
  // Only the newest load may fill the list: switching 包含收藏题目 back and
  // forth reloads it, and an older, slower response must not win.
  const loads = useRef(0);
  const load = () => {
    const id = ++loads.current;
    return api('/questions?mode=' + mode + (bank ? '&bank=' + bank.id : '')).then(list => {
      if (id === loads.current) setQuestions(list);
    }).catch(e => {
      if (id === loads.current) notify(e.message, 'error');
    });
  };
  useEffect(() => {
    load();
  }, [mode, bank?.id, withBookmarks]);
  async function includeBookmarks(value) {
    setSavingOption(true);
    try {
      await saveSettings({
        ...user.settings,
        wrongIncludesBookmarked: value
      });
      notify(value ? '错题集已包含收藏题目' : '错题集不再包含收藏题目');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setSavingOption(false);
    }
  }
  const visible = questions?.filter(q => (filter === 'all' || q.type === filter) && q.prompt.toLowerCase().includes(query.toLowerCase()));
  return <>{bank && <button className="text-button manager-back" onClick={() => go('banks')}><ChevronLeft size={16} />返回我的题库</button>}<div className="page-heading">
    <div>
      <h1>{mode === 'wrong' ? '错题集' : '我的收藏'}</h1>
      {bank && <p className="collection-bank-name">{bank.name}</p>}
      <p>
        {mode === 'wrong' ? `当前 ${totalWrong} 道${withBookmarks ? '错题和收藏题' : '待巩固'} · ${user.settings.removeAfter ? `连续答对 ${user.settings.removeAfter} 次后自动移出` : '由你手动决定何时移出'}` : '查看和复习已收藏的题目。'}
      </p>
    </div>
    <button className="primary" disabled={!questions?.length} onClick={() => start(bank, mode)}><Play size={16} />开始复习</button>
  </div>{mode === 'wrong' && <div className="notice-banner">
    <BrainCircuit size={20} />
    <span>可以在偏好设置中调整错题移出规则。</span>
    <button className="text-button" onClick={() => go('settings')}>调整规则 <ChevronRight size={14} /></button>
  </div>}{mode === 'wrong' && <div className="collection-option">
    <div>
      <strong>包含收藏题目</strong>
      <span>收藏过的题也列在这里，复习时一起练；取消收藏后移出。</span>
    </div>
    <span className={'collection-option-switch' + (savingOption ? ' busy' : '')} aria-busy={savingOption}><Toggle label="错题集包含收藏题目" value={withBookmarks} onChange={v => {
          if (!savingOption) void includeBookmarks(v);
        }} /></span>
  </div>}<div className="filter-bar">
    <div className="pills">
      <button className={filter === 'all' ? 'active' : ''} onClick={() => setFilter('all')}>全部题型</button>
      {Object.entries(typeLabels).map(([key, label]) => <button key={key} className={filter === key ? 'active' : ''} onClick={() => setFilter(key)}>
        {label}
      </button>)}
    </div>
    <label className="search">
      <Search size={16} />
      <input placeholder="搜索题目…" value={query} onChange={e => setQuery(e.target.value)} />
    </label>
  </div>{questions === null ? <Spinner /> : !visible.length ? <Empty icon={mode === 'wrong' ? CheckCheck : Bookmark} title={questions.length ? '没有找到匹配的题目' : mode === 'wrong' ? '这里暂时没有错题' : '收藏夹还是空的'} detail={questions.length ? '试试其他关键词或题型。' : mode === 'wrong' ? '开始练习，答错的题目会自动收集到这里。' : '练习时点击题目右上角的书签，就能收藏。'} action={<button className="secondary" onClick={() => go('banks')}>去看看题库 <ArrowRight size={16} /></button>} /> : <div className="question-list">{visible.map((q, i) => <article key={q.id} className="question-row glass"><span className="row-number">
    {String(i + 1).padStart(2, '0')}
  </span><div className="question-row-body">
    <div className="question-tags">
      <span className="tag">{typeLabels[q.type]}</span>
      {withBookmarks && q.bookmarked && <span className="tag neutral">
        {q.wrong ? '错题 · 已收藏' : '收藏'}
      </span>}
      <span>{q.bankName}</span>
      <span>{q.tag}</span>
    </div>
    <button className="question-title" onClick={() => start(bank, mode, q.id)}>{q.prompt}</button>
    {mode === 'wrong' && q.wrong && <small>连续答对 {q.streak} 次{user.settings.removeAfter ? ` / 目标 ${user.settings.removeAfter} 次` : ''}</small>}
  </div><button className="icon-button" aria-label={mode === 'wrong' && q.wrong ? '移出错题集' : '取消收藏'} title={mode === 'wrong' && q.wrong ? '移出错题集' : '取消收藏'} onClick={async () => {
          try {
            if (mode === 'wrong' && q.wrong) await api('/wrong/' + q.id, {
              method: 'DELETE'
            }); else await api('/questions/' + q.id + '/bookmark', {
              method: 'PUT',
              body: {
                bookmarked: false
              }
            });
            load();
            refresh();
            notify(mode === 'wrong' && q.wrong ? withBookmarks && q.bookmarked ? '已移出错题；它还是收藏题，所以仍留在错题集里' : '已移出错题集' : '已取消收藏');
          } catch (e) {
            notify(e.message, 'error');
          }
        }}>
    {mode === 'wrong' && q.wrong ? <CheckCheck size={18} /> : <Bookmark size={18} />}
  </button><button className="icon-button" aria-label="练习这道题" onClick={() => start(bank, mode, q.id)}>
          <ChevronRight size={18} />
        </button></article>)}</div>}</>;
}
