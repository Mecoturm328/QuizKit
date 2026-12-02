import { ArrowRight, Loader2, ShieldCheck } from 'lucide-react';
import { Logo } from './ui';
import { api } from './api';
import { useState } from 'react';
export default function Auth({
  onLogin,
  notify
}) {
  // 默认显示登录：已有账号的人是绝大多数，注册只在第一次用得到。
  const [register, setRegister] = useState(false),
    [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    const data = Object.fromEntries(new FormData(e.target));
    try {
      onLogin(await api('/auth/' + (register ? 'register' : 'login'), {
        method: 'POST',
        body: data
      }));
    } catch (err) {
      notify(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return <div className="auth-page">
    <div className="auth-intro"><Logo /><h1>智能刷题系统</h1></div>
    <form className="auth-card glass" onSubmit={submit}>
      <h2>{register ? '创建你的学习空间' : '欢迎回来'}</h2>
      <p>{register ? '注册账号后即可管理题库和练习记录。' : '登录后继续练习。'}</p>
      {register && <label>怎么称呼你<input name="displayName" placeholder="你的名字" maxLength={30} required autoComplete="nickname" /></label>}
      <label>账号<input name="username" placeholder="字母、数字或下划线，至少 3 位" minLength={3} maxLength={40} required autoComplete="username" /></label>
      <label>密码<input name="password" type="password" placeholder="至少 8 位" minLength={8} maxLength={128} required autoComplete={register ? 'new-password' : 'current-password'} /></label>
      <button className="primary full" disabled={busy}>{busy ? <Loader2 className="spin" size={18} /> : <ArrowRight size={18} />} {register ? '创建并开始学习' : '登录学习空间'}</button>
      <button type="button" className="text-button full" onClick={() => setRegister(!register)}>
        {register ? '已有账号？登录' : '还没有账号？创建学习空间'}
      </button>
      <div className="privacy-note"><ShieldCheck size={14} /> 题库与学习记录保存在你的部署中</div>
    </form>
  </div>;
}
