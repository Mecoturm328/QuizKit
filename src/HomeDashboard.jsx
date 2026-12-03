import { ArrowUpRight, BookOpen, Download, Languages, Monitor, MoreHorizontal, Palette, PencilLine, Play, RotateCcw, SlidersHorizontal, Trash2, TrendingUp } from 'lucide-react';
import { useRef, useState } from 'react';
import { Modal, Toggle, usePresence } from './ui';
const icons = {
  monitor: Monitor,
  languages: Languages,
  palette: Palette,
  book: BookOpen
};
export function Stat({
  icon: Icon,
  color,
  label,
  value,
  unit,
  detail,
  action
}) {
  return <div className={'stat-card glass ' + (action ? 'clickable' : '')} onClick={action} {...action ? {
    role: 'button',
    tabIndex: 0,
    onKeyDown: e => ['Enter', ' '].includes(e.key) && action()
  } : {}}><div className="stat-top">
    <span className={'stat-icon ' + color}><Icon size={18} /></span>
    <span>{label}</span>
    {action && <ArrowUpRight size={14} />}
  </div><div className="stat-value">
    {value}
    <small>{unit}</small>
  </div>{detail && <p>
    {detail}
  </p>}</div>;
}
export function BankCard({
  bank,
  start,
  menu,
  onMenu,
  autoNext,
  onDelete,
  onExport,
  onManage,
  onRename,
  onWrong
}) {
  const Icon = icons[bank.icon] || BookOpen;
  const percent = bank.total ? Math.round(bank.mastered / bank.total * 100) : 0;
  const [menuShown, menuClosing] = usePresence(menu, 140);
  // The menu closes as a dialog opens; focusing ⋯ first gives the dialog
  // somewhere to return focus to when it closes.
  const trigger = useRef(),
    fromMenu = action => () => {
      trigger.current?.focus();
      action();
    };
  return <article className={'bank-card glass' + (menuShown ? ' menu-open' : '')}>
  <div className="bank-top">
    <span className={'bank-icon ' + bank.color}><Icon size={23} /></span>
    <button className="icon-button" ref={trigger} onClick={onMenu} aria-label={bank.name + '设置'} aria-expanded={menu}>
      <MoreHorizontal size={20} />
    </button>
  </div>
  {menuShown && <div className={'bank-menu glass' + (menuClosing ? ' closing' : '')} inert={menuClosing || undefined}>
    <div>
      <span>答对自动下一题</span>
      <Toggle value={bank.auto_next} onChange={autoNext} label="答对自动下一题" />
    </div>
    <button onClick={fromMenu(onRename)}><PencilLine size={15} />重命名题库</button>
    <button onClick={onManage}><SlidersHorizontal size={15} />管理题目</button>
    <button onClick={() => onExport(true)}><Download size={15} />导出题库 JSON（含答题记录）</button>
    <button onClick={() => onExport(false)}><Download size={15} />导出题库 JSON（仅题目）</button>
    <button className="red-text" onClick={fromMenu(onDelete)}><Trash2 size={15} />删除题库</button>
  </div>}
  <button className="bank-title" onClick={start} title={bank.name}>
    {bank.name}
    <ArrowUpRight size={17} />
  </button>
  <div className="bank-meta">
    <span>{bank.total} 道题目</span>
    <span>·</span>
    <span>{bank.wrong ? `${bank.wrong} 道待巩固` : '随时开始'}</span>
  </div>
  <div className="bank-progress-label">
    <span>掌握进度</span>
    <strong>{percent}<small>%</small></strong>
  </div><div className="progress-track"><span style={{
        width: percent + '%'
      }} /></div>
  <div className="bank-card-actions">
   <button className="bank-action bank-action-manage" onClick={onManage}>
     <SlidersHorizontal size={14} />
     <span>管理题目</span>
   </button>
   <button className="bank-action bank-action-wrong" onClick={onWrong} aria-label={`查看${bank.name}的错题集，共${bank.wrong}题`}>
     <RotateCcw size={14} />
     <span>错题集</span>
   </button>
   <button className="bank-action bank-action-practice" onClick={start}>
     <Play size={14} />
     <span>{bank.practiced ? '继续练习' : '开始练习'}</span>
   </button>
  </div>
 </article>;
}
export function Weekly({
  stats
}) {
  const days = stats?.days || [],
    max = Math.max(1, ...days.map(d => d.total));
  return <div className="weekly-card glass"><div className="section-heading">
    <h3>本周学习</h3>
    <span className="tag neutral">近 7 天</span>
  </div><div className="weekly-number">
    {days.reduce((n, d) => n + d.total, 0)}
    <small>题已完成</small>
    <TrendingUp size={19} />
  </div><div className="bar-chart" aria-label="近七天练习题数">{days.map((d, i) => <div className={'bar-column ' + (i === 6 ? 'today' : '')} key={d.day}><div className="bar-area" title={`${d.day}：${d.total}题`}><div style={{
            height: `${Math.max(5, d.total / max * 100)}%`
          }} /></div><small>{i === 6 ? '今' : new Date(d.day + 'T12:00:00').toLocaleDateString('zh-CN', {
            weekday: 'narrow'
          })}</small></div>)}</div></div>;
}
// The bank's name is shown on its card, in practice and in exported file
// names; the same limits as an imported bank's name.
export function RenameBank({
  bank,
  onClose,
  onSave
}) {
  const [name, setName] = useState(bank.name),
    [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  return <Modal title="重命名题库" onClose={onClose}><form onSubmit={async e => {
      e.preventDefault();
      if (!trimmed || trimmed === bank.name || busy) return;
      setBusy(true);
      try {
        await onSave(trimmed);
      } finally {
        setBusy(false);
      }
    }}>
    <label>题库名称<input autoFocus value={name} maxLength={100} onFocus={e => e.target.select()} onChange={e => setName(e.target.value)} /></label>
    <div className="modal-actions">
      <button type="button" className="secondary" onClick={onClose}>取消</button>
      <button type="submit" className="primary" disabled={!trimmed || trimmed === bank.name || busy}>保存</button>
    </div>
  </form></Modal>;
}
