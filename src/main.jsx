import { AlertCircle, ArrowDownToLine, BookOpen, Bookmark, CheckCheck, CheckCircle2, ChevronRight, Flame, LayoutGrid, LogOut, Menu, Play, Plus, RotateCcw, Search, Settings, Shuffle, Target, Upload, X } from 'lucide-react';
import Auth from './Auth';
import { BankCard, RenameBank, Stat, Weekly } from './HomeDashboard';
import Collection from './Collection';
import ImportPage from './ImportPage';
import { Logo, Modal, Spinner } from './ui';
import Practice from './Practice';
import QuestionManager from './QuestionManager';
import QuizSetup from './QuizSetup';
import SettingsPage from './SettingsPage';
import { api, download } from './api';
import useInstallPrompt from './useInstallPrompt';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useCallback, useEffect, useState } from 'react';
import './styles.css';
import './theme-preview.css';
import './practice-layout.css';
// The manifest's app shortcuts open /?view=<page>. There is no router, so the
// value is read once at startup and the query is dropped again, keeping the
// URL consistent with start_url for the next launch.
const SHORTCUT_PAGES = ['home', 'banks', 'quiz', 'bookmarked', 'wrong', 'import', 'settings'];
function readStartPage() {
  try {
    const view = new URLSearchParams(window.location.search).get('view');
    if (!SHORTCUT_PAGES.includes(view)) return 'home';
    window.history.replaceState({}, '', window.location.pathname);
    return view;
  } catch {
    return 'home';
  }
}
const startPage = readStartPage();

// The chosen scale lives on the server, but it only arrives with /api/me — a
// few frames after first paint. Without a hint the whole page renders at the
// system size and then jumps for anyone not on 跟随系统, so the last applied
// value is also kept per browser and put on the root before React renders.
// The hint is not per account: with two accounts in one browser the first paint
// can use the other one's scale for a frame, and the server's value corrects it.
const FONT_SCALE_KEY = 'quizkit:font-scale';
function applyFontScale(scale) {
  document.documentElement.style.setProperty('--font-scale', String(scale));
  try {
    localStorage.setItem(FONT_SCALE_KEY, String(scale));
  } catch {
    /* storage unavailable; the scale still applies for this visit */
  }
}
try {
  const remembered = Number(localStorage.getItem(FONT_SCALE_KEY));
  if (remembered >= 0.8 && remembered <= 1.5) document.documentElement.style.setProperty('--font-scale', String(remembered));
} catch {
  /* storage unavailable; first paint simply uses the system size */
}
const navItems = [['home', '学习空间', LayoutGrid], ['banks', '我的题库', BookOpen], ['quiz', '随机测验', Shuffle], ['bookmarked', '我的收藏', Bookmark], ['import', '导入题目', Upload]];
function App() {
  const [activeTheme, setActiveTheme] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const [isMobile, setIsMobile] = useState(() => matchMedia('(max-width: 760px)').matches);
  useEffect(() => {
    const media = matchMedia('(max-width: 760px)');
    const update = () => setIsMobile(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const [user, setUser] = useState(null),
    [boot, setBoot] = useState(true),
    [page, setPageState] = useState(startPage),
    [banks, setBanks] = useState([]),
    [stats, setStats] = useState(null),
    [toast, setToast] = useState(null),
    [practice, setPractice] = useState(null),
    [mobileNav, setMobileNav] = useState(false),
    [query, setQuery] = useState(''),
    [bankMenu, setBankMenu] = useState(null),
    [deleteBank, setDeleteBank] = useState(null),
    [renameBank, setRenameBank] = useState(null),
    [managedBank, setManagedBank] = useState(null),
    [collectionBank, setCollectionBank] = useState(null),
    [editorDirty, setEditorDirty] = useState(false),
    [pendingPage, setPendingPage] = useState(null);
  // 页面切换渐变。支持 View Transitions 的浏览器由它在新旧页面之间交叉淡化
  // （样式见 styles.css 的 ::view-transition）；不支持时 .content 按页面重新挂载
  // 并淡入；系统设置了减少动态效果就直接切换。
  const setPage = useCallback(next => {
    if (!document.startViewTransition || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setPageState(next);
      return;
    }
    document.startViewTransition(() => flushSync(() => setPageState(next)));
  }, []);
  useEffect(() => {
    window.scrollTo({
      top: 0,
      behavior: 'instant'
    });
  }, [page]);
  const notify = useCallback((message, kind = 'success') => setToast({
    message,
    kind,
    id: Date.now()
  }), []);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(() => {
    api('/me').then(setUser).catch(e => {
      if (e.status !== 401) notify(e.message, 'error');
    }).finally(() => setBoot(false));
  }, []);
  const refresh = useCallback(async () => {
    try {
      const [b, s] = await Promise.all([api('/banks'), api('/stats')]);
      setBanks(b);
      setStats(s);
    } catch (e) {
      notify(e.message, 'error');
    }
  }, [notify]);
  useEffect(() => {
    if (user) refresh();
  }, [user?.id, refresh]);
  // The stylesheet reads --font-scale off the root element; 1 leaves the
  // browser's own font size alone, which is what 「跟随系统」 means.
  useEffect(() => applyFontScale(user?.settings.fontScale ?? 1), [user?.settings.fontScale]);
  useEffect(() => {
    const mode = user?.settings.theme || 'system',
      media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      const theme = mode === 'system' ? media.matches ? 'dark' : 'light' : mode;
      document.documentElement.dataset.theme = theme;
      setActiveTheme(theme);
    };
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [user?.settings.theme]);
  const navigate = p => {
    setCollectionBank(null);
    setPage(p);
    setQuery('');
    setMobileNav(false);
    setPractice(null);
    setBankMenu(null);
  };
  const go = p => {
    if (editorDirty) {
      setPendingPage(p);
      return;
    }
    navigate(p);
  };
  const openBankWrong = bank => {
    navigate('wrong');
    setCollectionBank(bank);
  };
  const start = (bank = null, mode = 'all', first = null) => {
    setPractice({
      bank,
      mode,
      first,
      shuffleOptions: user.settings.shuffleOptions
    });
    setPage('practice');
    setMobileNav(false);
  };
  const saveSettings = async settings => {
    const before = user.settings.wrongIncludesBookmarked === true;
    const data = await api('/settings', {
      method: 'PUT',
      body: settings
    });
    setUser(u => ({
      ...u,
      settings: data
    }));
    // The 错题集 counts (badge, bank cards, 错题复习) are computed with this
    // setting, so they change with it wherever it was saved.
    if (data.wrongIncludesBookmarked === true !== before) void refresh();
  };
  async function autoNext(bank, value) {
    try {
      await api('/banks/' + bank.id, {
        method: 'PATCH',
        body: {
          autoNext: value
        }
      });
      setBanks(bs => bs.map(b => b.id === bank.id ? {
        ...b,
        auto_next: value
      } : b));
      notify(value ? '已开启答对后自动下一题' : '已切换为手动查看结果');
    } catch (e) {
      notify(e.message, 'error');
    }
  }
  const {
    canInstall,
    install
  } = useInstallPrompt();
  const totalWrong = banks.reduce((n, b) => n + b.wrong, 0);
  // The bank whose questions were answered most recently, so the home page's
  // primary button resumes where the user left off instead of always opening
  // the oldest bank. last_practiced_at is an ISO-8601 UTC string, so comparing
  // the strings orders them correctly.
  const recentBank = banks.reduce((latest, b) => b.last_practiced_at && (!latest || b.last_practiced_at > latest.last_practiced_at) ? b : latest, null);
  const continueBank = recentBank || banks[0] || null;
  if (boot) return <Spinner text="正在打开你的学习空间…" />;
  return <><div className="ambient ambient-one" /><div className="ambient ambient-two" />{!user ? <Auth onLogin={setUser} notify={notify} /> : <div className="app-shell"><aside inert={isMobile && !mobileNav} className={'sidebar ' + (mobileNav ? 'visible' : '')}><Logo /><button className="mobile-close icon-button" onClick={() => setMobileNav(false)} aria-label="收起导航">
    <X />
  </button><div className="workspace-label">我的工作台</div><nav>
    {navItems.map(([key, label, Icon]) => <button key={key} className={page === key || key === 'banks' && (page === 'manage' || page === 'wrong' && collectionBank) ? 'active' : ''} aria-label={label} title={label} onClick={() => go(key)}>
      <Icon size={19} />
      <span>{label}</span>
      {key === 'wrong' && totalWrong > 0 && <em>{totalWrong}</em>}
    </button>)}
  </nav><div className="sidebar-bottom">{canInstall && <button className="settings-nav install-nav" aria-label="安装到设备" onClick={async () => {
            const outcome = await install();
            if (outcome === 'accepted') notify('已安装到设备，可从主屏幕直接打开');
          }}>
    <ArrowDownToLine size={19} />
    <span>安装到设备</span>
  </button>}<button className={'settings-nav ' + (page === 'settings' ? 'active' : '')} aria-label="偏好设置" onClick={() => go('settings')}>
    <Settings size={19} />
    <span>偏好设置</span>
  </button><div className="profile"><span className="avatar">
    {user.name.slice(0, 1)}
  </span><div>
    <strong>{user.name}</strong>
  </div><button className="icon-button" aria-label="退出登录" title="退出登录" onClick={async () => {
              if (editorDirty) {
                notify('请先保存或取消当前题目编辑', 'error');
                return;
              }
              try {
                await api('/auth/logout', {
                  method: 'POST'
                });
                setUser(null);
                go('home');
              } catch (e) {
                notify(e.message, 'error');
              }
            }}>
    <LogOut size={16} />
  </button></div></div></aside><div className={'nav-backdrop' + (mobileNav ? ' visible' : '')} aria-hidden="true" onClick={() => setMobileNav(false)} /><main className={'main ' + (page === 'practice' ? 'is-practicing' : '')}><button className="mobile-nav-trigger glass" aria-label="打开导航" aria-expanded={mobileNav} onClick={() => setMobileNav(true)}>
              <Menu size={21} />
            </button><div key={page} className={'content ' + (page === 'practice' ? 'practice-content' : '')}>
 {['home', 'banks'].includes(page) && <><div className="page-heading">
   <h1>{page === 'home' ? '学习空间' : '我的题库'}</h1>
   <div className="heading-actions">
     <button className="secondary" onClick={() => go('import')}><Plus size={17} />导入题库</button>
     <button className="primary" onClick={() => go('quiz')}><Shuffle size={17} />随机测验</button>
   </div>
 </div>
 {page === 'home' && <><section className="study-actions glass">
   <div>
     <h2>开始练习</h2>
     <p>{banks.length} 个题库 · {banks.reduce((n, b) => n + b.total, 0)} 道题目{recentBank ? ' · 上次练习：' + recentBank.name : ''}</p>
   </div>
   <div className="heading-actions">
     <button className="secondary" disabled={!totalWrong} onClick={() => start(null, 'wrong')}><RotateCcw size={16} />错题复习</button>
     <button className="primary" onClick={() => continueBank ? start(continueBank) : go('import')}>
       <Play size={16} />
       {recentBank ? '继续练习' : '顺序练习'}
     </button>
   </div>
 </section><div className="stats-grid">
   <Stat icon={CheckCheck} color="mint" label="累计练习" value={stats?.total ?? 0} unit="题" />
   <Stat icon={Target} color="blue" label="答题正确率" value={stats?.total ? Math.round(stats.correct / stats.total * 100) : '—'} unit={stats?.total ? '%' : ''} />
   <Stat icon={Flame} color="peach" label="今日练习" value={stats?.today ?? 0} unit={'/ ' + user.settings.dailyGoal} />
   <Stat icon={RotateCcw} color="purple" label="待巩固错题" value={totalWrong} unit="题" action={() => go('wrong')} />
 </div></>}
 <div className={"library-layout " + (page === 'banks' ? 'full-library' : '')}><section className="library"><div className="section-heading">
   <h2>我的题库 <span className="count-pill">{banks.length}</span></h2>
   {page === 'home' ? <button className="text-button" onClick={() => go('banks')}>查看全部 <ChevronRight size={14} /></button> : <label className="search">
     <Search size={16} />
     <input value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索题库…" />
   </label>}
 </div><div className="bank-grid">{banks.filter(b => b.name.includes(query)).map(bank => <BankCard key={bank.id} bank={bank} start={() => start(bank)} onWrong={() => openBankWrong(bank)} menu={bankMenu === bank.id} onMenu={() => setBankMenu(bankMenu === bank.id ? null : bank.id)} autoNext={v => autoNext(bank, v)} onManage={() => {
                    setManagedBank(bank);
                    go('manage');
                  }} onRename={() => {
                    setRenameBank(bank);
                    setBankMenu(null);
                  }} onDelete={() => {
                    setDeleteBank(bank);
                    setBankMenu(null);
                  }} onExport={async withRecords => {
                    try {
                      const data = await api('/banks/' + bank.id + '/export' + (withRecords ? '' : '?records=0'));
                      const left = [data.recordsOmitted && `${data.recordsOmitted} 道题的答题记录格式过旧`, data.attemptsTrimmed && `最早的 ${data.attemptsTrimmed} 次作答超出导入上限`, data.imagesOmitted && '文件过大，作答时上传的图片'].filter(Boolean);
                      if (left.length) notify(left.join('；') + '，没有放进导出文件', 'error');
                      download(data, bank.name + (withRecords ? '（含答题记录）' : '') + '.json');
                      setBankMenu(null);
                    } catch (e) {
                      notify(e.message, 'error');
                    }
                  }} />)}<button className="new-bank-card" onClick={() => go('import')}>
                    <span><Plus size={22} /></span>
                    <strong>导入新题库</strong>
                    <p>固定格式直接导入，无需 AI</p>
                    <small>PDF · Word · Excel · 更多</small>
                  </button></div></section>{page === 'home' && <aside className="insights">
                    <Weekly stats={stats} />
                  </aside>}</div></>}
 {['wrong', 'bookmarked'].includes(page) && <Collection key={page + ':' + (collectionBank?.id || 'all')} bank={collectionBank} mode={page} totalWrong={collectionBank ? banks.find(b => b.id === collectionBank.id)?.wrong ?? 0 : totalWrong} user={user} start={start} go={go} notify={notify} refresh={refresh} saveSettings={saveSettings} />}
 {page === 'quiz' && <QuizSetup banks={banks} user={user} notify={notify} saveSettings={saveSettings} onStart={config => {
            setPractice(config);
            setPage('practice');
          }} />}
 {page === 'practice' && practice && <Practice isMobile={isMobile} config={practice} banks={banks} user={user} notify={notify} onExit={() => {
            if (practice.mode === 'wrong' && practice.bank) openBankWrong(practice.bank); else go(practice.random ? 'quiz' : practice.mode === 'all' ? 'banks' : practice.mode);
            refresh();
          }} refresh={refresh} autoNext={autoNext} saveSettings={saveSettings} />}
 {page === 'import' && <ImportPage notify={notify} onSaved={() => {
            refresh();
            go('banks');
          }} goSettings={() => go('settings')} />}
 {page === 'manage' && managedBank && <QuestionManager bank={managedBank} onBack={() => go('banks')} notify={notify} refresh={refresh} Modal={Modal} onDirtyChange={setEditorDirty} />}
 {page === 'settings' && <SettingsPage user={user} saveSettings={saveSettings} notify={notify} />}
</div></main></div>}
 {toast && <div role="status" className={'toast ' + toast.kind}>
   {toast.kind === 'error' ? <AlertCircle size={18} /> : <CheckCircle2 size={18} />}
   <span>{toast.message}</span>
   <button aria-label="关闭提示" onClick={() => setToast(null)}><X size={16} /></button>
 </div>}
 {pendingPage && <Modal title="离开题目编辑？" onClose={() => setPendingPage(null)}><p>当前修改尚未保存，离开后将丢失。</p><div className="modal-actions"><button className="secondary" onClick={() => setPendingPage(null)}>继续编辑</button><button className="danger" onClick={() => {
          setEditorDirty(false);
          navigate(pendingPage);
          setPendingPage(null);
        }}>放弃修改并离开</button></div></Modal>}
 {renameBank && <RenameBank bank={renameBank} onClose={() => setRenameBank(null)} onSave={async name => {
      try {
        const saved = await api('/banks/' + renameBank.id, {
          method: 'PATCH',
          body: {
            name
          }
        });
        setBanks(bs => bs.map(b => b.id === saved.id ? {
          ...b,
          name: saved.name
        } : b));
        setRenameBank(null);
        notify('题库已重命名');
      } catch (e) {
        notify(e.message, 'error');
      }
    }} />}
 {deleteBank && <Modal title="删除这个题库？" onClose={() => setDeleteBank(null)}><p>「{deleteBank.name}」中的题目、练习记录和错题记录将一并删除。此操作无法撤销。</p><div className="modal-actions"><button className="secondary" onClick={() => setDeleteBank(null)}>取消</button><button className="danger" onClick={async () => {
          try {
            await api('/banks/' + deleteBank.id, {
              method: 'DELETE'
            });
            setDeleteBank(null);
            refresh();
            notify('题库已删除');
          } catch (e) {
            notify(e.message, 'error');
          }
        }}>确认删除</button></div></Modal>}
 </>;
}
document.documentElement.classList.toggle('view-transitions', typeof document.startViewTransition === 'function');
// Only in a production build: a service worker in front of the dev server
// would serve stale modules and break hot reload.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  const register = () => navigator.serviceWorker.register('/sw.js').catch(error => console.warn('Service Worker 注册失败，离线与安装功能不可用：', error.message));
  // Registering after load keeps it off the critical path, but a module that
  // finishes executing after load has already fired would never see the event.
  if (document.readyState === 'complete') register(); else window.addEventListener('load', register, {
    once: true
  });
}
const root = import.meta.hot?.data.root || createRoot(document.getElementById('root'));
root.render(<App />);
if (import.meta.hot) import.meta.hot.dispose(data => {
  data.root = root;
});
