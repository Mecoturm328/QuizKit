import { Loader2, Play, Shuffle } from 'lucide-react';
import { Toggle } from './ui';
import { api } from './api';
import { useState } from 'react';
export default function QuizSetup({
  banks,
  user,
  notify,
  saveSettings,
  onStart
}) {
  const [bankId, setBankId] = useState(''),
    [count, setCount] = useState(Math.min(user.settings.quizCount ?? 20, Math.max(1, banks.reduce((n, b) => n + b.total, 0)))),
    [shuffle, setShuffle] = useState(Boolean(user.settings.shuffleOptions)),
    [busy, setBusy] = useState(false);
  const available = bankId ? banks.find(b => b.id === bankId)?.total ?? 0 : banks.reduce((n, b) => n + b.total, 0);
  async function begin(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const questions = await api('/quiz', {
        method: 'POST',
        body: {
          bankId: bankId || null,
          count: Number(count)
        }
      });
      await saveSettings({
        ...user.settings,
        quizCount: Number(count),
        shuffleOptions: shuffle
      });
      onStart({
        random: true,
        mode: 'all',
        bank: banks.find(b => b.id === bankId) || null,
        questions,
        shuffleOptions: shuffle
      });
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return <><div className="page-heading">
    <h1>随机测验</h1>
  </div><form className="quiz-setup glass" onSubmit={begin}>
    <div className="setup-icon"><Shuffle size={27} /></div>
    <h2>设置本次测验</h2>
    <p className="muted-text">随机抽取题目，每题只出现一次。作答结果同步到练习记录和错题集。</p>
    <label>抽题范围<select value={bankId} onChange={e => setBankId(e.target.value)}>
      <option value="">全部题库（{banks.reduce((n, b) => n + b.total, 0)} 题）</option>
      {banks.map(b => <option key={b.id} value={b.id}>{b.name}（{b.total} 题）</option>)}
    </select></label>
    <label>本次测验题量<input type="number" min="1" max={Math.min(500, available) || 1} required value={count} onChange={e => setCount(e.target.value)} /><small>当前可抽取 {available} 道，单次最多 500 道。</small></label>
    <div className="preset-counts">
      {[5, 10, 20, 50].filter(n => n <= available).map(n => <button type="button" key={n} className={Number(count) === n ? 'active' : ''} onClick={() => setCount(n)}>{n} 题</button>)}
      {available > 0 && available <= 500 && <button type="button" onClick={() => setCount(available)}>全部 {available} 题</button>}
    </div>
    <div className="setting-row">
      <div><strong>选项顺序打乱</strong><p>单选、多选、判断和连线选项随机排列，排序题以随机顺序开始。</p></div>
      <Toggle label="选项顺序打乱" value={shuffle} onChange={setShuffle} />
    </div>
    <button className="primary full" disabled={busy || !available || !Number.isInteger(Number(count)) || Number(count) < 1 || Number(count) > Math.min(500, available)}>{busy ? <Loader2 size={17} className="spin" /> : <Play size={17} />}开始随机测验</button>
  </form></>;
}
