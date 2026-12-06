import { ALargeSmall, ArrowDownToLine, Check, CheckCircle2, Eye, EyeOff, Laptop, Link2, Loader2, Moon, ShieldAlert, ShieldCheck, SlidersHorizontal, Smartphone, Sparkles, Sun, Target } from 'lucide-react';
import { Modal, Spinner, Toggle } from './ui';
import { api } from './api';
import useInstallPrompt from './useInstallPrompt';
import { useEffect, useState } from 'react';
// 「学习与错题」是延迟保存的表单，这些字段由它自己掌握，外部变化不得覆盖用户
// 正在输入的内容。
const FORM_KEYS = ['removeAfter', 'dailyGoal', 'quizCount', 'shuffleOptions', 'confirmBeforeSubmit', 'wrongIncludesBookmarked'];
export default function SettingsPage({
  user,
  saveSettings,
  notify
}) {
  const {
    canInstall,
    installed,
    install
  } = useInstallPrompt();
  const [config, setConfig] = useState(null),
    [key, setKey] = useState(''),
    [showKey, setShowKey] = useState(false),
    [busy, setBusy] = useState(false),
    [testing, setTesting] = useState(false),
    [prefs, setPrefs] = useState(user.settings),
    [savingPrefs, setSavingPrefs] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false);
  const load = () => api('/ai/config').then(setConfig).catch(e => notify(e.message, 'error'));
  useEffect(() => {
    load();
  }, []);
  // 主题和字号点一下就保存，会给 user.settings 换一个新对象。原来这里整体替换
  // prefs，于是下面「学习与错题」表单里还没提交的输入会被悄悄还原——用户以为改了，
  // 实际保存回去的是旧值。改成分开同步：表单自己的字段只在服务端的值真的变了时才
  // 回填，其余字段（主题、字号、显示练习进度，以及以后新增的）照常合并进来，
  // 保证提交整个 prefs 时不会把别处改过的设置写回旧值。
  const formValues = FORM_KEYS.map(key => user.settings[key]);
  const formSignature = JSON.stringify(formValues);
  useEffect(() => {
    setPrefs(current => {
      const merged = {
        ...current
      };
      for (const [key, value] of Object.entries(user.settings)) if (!FORM_KEYS.includes(key)) merged[key] = value;
      return merged;
    });
  }, [user.settings]);
  useEffect(() => {
    setPrefs(current => ({
      ...current,
      ...Object.fromEntries(FORM_KEYS.map((key, index) => [key, formValues[index]]))
    }));
  }, [formSignature]);
  async function saveAI(e) {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/ai/config', {
        method: 'PUT',
        body: {
          baseUrl: config.base_url,
          model: config.model,
          apiKey: key || undefined,
          maxTokens: Number(config.max_tokens),
          temperature: Number(config.temperature)
        }
      });
      setKey('');
      await load();
      notify('AI 配置已加密保存');
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return <><div className="page-heading">
    <div><h1>偏好设置</h1></div>
  </div><div className="settings-layout"><div><section className="settings-card glass"><div className="section-heading">
    <h2><Sun size={20} />外观</h2>
  </div><p>设置网站显示主题。</p><div className="theme-choices">{[['light', '亮色', Sun], ['dark', '暗色', Moon], ['system', '跟随系统', Laptop]].map(([key, label, Icon]) => <button className={user.settings.theme === key ? 'selected' : ''} key={key} onClick={() => saveSettings({
              ...user.settings,
              theme: key
            }).catch(e => notify(e.message, 'error'))}>
    <div className={'theme-preview ' + key}><div /><span /><i /></div>
    <span>
      <Icon size={16} />
      {label}
      {user.settings.theme === key && <CheckCircle2 size={16} />}
    </span>
  </button>)}</div></section><section className="settings-card glass"><div className="section-heading">
    <h2><ALargeSmall size={20} />字号</h2>
  </div><p>设置网站的文字大小。</p><div className="font-choices">{[[1, '跟随系统'], [0.875, '小'], [1.125, '大'], [1.25, '特大']].map(([value, label]) => <button type="button" key={label} className={(user.settings.fontScale ?? 1) === value ? 'selected' : ''} aria-pressed={(user.settings.fontScale ?? 1) === value} onClick={() => saveSettings({
              ...user.settings,
              fontScale: value
            }).catch(e => notify(e.message, 'error'))}>
    <span className="font-sample" style={{
                fontSize: 15 * value + 'px'
              }} aria-hidden="true">Aa</span>
    <span>
      {label}
      {(user.settings.fontScale ?? 1) === value && <CheckCircle2 size={16} />}
    </span>
  </button>)}</div><div className="setting-note"><SlidersHorizontal size={16} />「跟随系统」沿用浏览器和手机系统的文字大小设置。其余档位在系统字号的基础上继续放大或缩小，不会覆盖你在系统里调大的字。</div></section><section className="settings-card glass"><div className="section-heading">
    <h2><Smartphone size={20} />安装到设备</h2>
  </div><p className="setting-hint">安装后从主屏幕或桌面直接打开，没有浏览器地址栏，和原生应用一样。题目与进度仍然保存在服务器，换设备登录即可继续。</p>{installed ? <div className="setting-note"><CheckCircle2 size={16} />已经以应用方式运行。</div> : !window.isSecureContext ? <>
        {/* 浏览器只在 HTTPS（或本机 localhost）上提供安装，HTTP 地址上安装按钮和菜单项都不会出现。
            这里按当前地址直接说明，而不是列出照做也找不到的步骤。 */}
        <div className="setting-note setting-note-warn"><ShieldAlert size={16} />当前通过 HTTP 访问（{window.location.host}），浏览器不允许把网站安装成应用，菜单里也不会出现「安装应用」。需要给网站配置 HTTPS 后，这里才会出现「安装到设备」：部署在有公网 IP 的 Linux 服务器上时，管理员先放行 TCP 80、443，再在 QuizKit 目录运行 sh deploy/enable-https.sh，它会用「公网IP.sslip.io」自动申请证书。</div>
        <div className="setting-note"><SlidersHorizontal size={16} />配好 HTTPS 之前，可以先放一个快捷方式：电脑版 Chrome 菜单 →「投放、保存和分享」→「创建快捷方式」，勾选「在窗口中打开」；手机 Chrome 菜单 →「添加到主屏幕」；iPhone Safari：分享 →「添加到主屏幕」。快捷方式打开的仍是网页，不能离线使用。</div>
      </> : <>{canInstall && <button type="button" className="secondary" onClick={async () => {
              const outcome = await install();
              if (outcome === 'accepted') notify('已安装到设备');
            }}><ArrowDownToLine size={16} />安装到设备</button>}<div className="setting-note"><SlidersHorizontal size={16} />Android Chrome / Edge：菜单 →「安装应用」或「添加到主屏幕」。iPhone Safari：分享 →「添加到主屏幕」。电脑版 Chrome / Edge：地址栏右侧的安装图标。</div><div className="setting-note"><ShieldCheck size={16} />浏览器只对 HTTPS 站点（以及本机 localhost）提供安装，内网 HTTP 地址不会出现安装入口。</div></>}</section><form className="settings-card glass" onSubmit={async e => {
          e.preventDefault();
          setSavingPrefs(true);
          try {
            await saveSettings(prefs);
            notify('学习偏好已保存');
          } catch (err) {
            notify(err.message, 'error');
          } finally {
            setSavingPrefs(false);
          }
        }}><h2><Target size={20} />学习与错题</h2><div className="setting-row"><div>
          <strong>错题自动移出</strong>
          <p>连续答对达到次数后移出；再次答错会重新计数。</p>
        </div><select aria-label="错题移出次数" value={prefs.removeAfter} onChange={e => setPrefs({
              ...prefs,
              removeAfter: Number(e.target.value)
            })}>
          {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 15, 20].map(n => <option key={n} value={n}>{n ? `连续答对 ${n} 次` : '不自动移出'}</option>)}
        </select></div><div className="setting-row"><div>
              <strong>错题集包含收藏题目</strong>
              <p>收藏过的题也列进错题集，错题复习时一起练；取消收藏后移出。</p>
            </div><Toggle label="错题集包含收藏题目" value={Boolean(prefs.wrongIncludesBookmarked)} onChange={v => setPrefs({
              ...prefs,
              wrongIncludesBookmarked: v
            })} /></div><div className="setting-row"><div>
              <strong>每日练习目标</strong>
              <p>设置每日目标题量。</p>
            </div><div className="input-unit"><input aria-label="每日练习目标" type="number" min="1" max="500" value={prefs.dailyGoal} onChange={e => setPrefs({
                ...prefs,
                dailyGoal: Number(e.target.value)
              })} /><span>题</span></div></div><div className="setting-row"><div>
                <strong>提交答案前确认</strong>
                <p>关闭后，单选题和是非题点击选项即提交并显示答案；其他题型仍需手动提交。</p>
              </div><Toggle label="提交答案前确认" value={prefs.confirmBeforeSubmit !== false} onChange={v => setPrefs({
              ...prefs,
              confirmBeforeSubmit: v
            })} /></div><div className="setting-row"><div>
              <strong>选项顺序打乱</strong>
              <p>新一轮练习生效；上一题 / 下一题会保留本轮顺序。</p>
            </div><Toggle label="选项顺序打乱" value={Boolean(prefs.shuffleOptions)} onChange={v => setPrefs({
              ...prefs,
              shuffleOptions: v
            })} /></div><div className="setting-row"><div>
              <strong>随机测验默认题量</strong>
              <p>每次开始前也可以单独调整。</p>
            </div><div className="input-unit"><input aria-label="随机测验默认题量" type="number" min="1" max="500" required value={prefs.quizCount ?? 20} onChange={e => setPrefs({
                ...prefs,
                quizCount: Number(e.target.value)
              })} /><span>题</span></div></div><div className="setting-note"><SlidersHorizontal size={16} />答对自动下一题可在各题库的「···」菜单中单独设置。</div><button className="secondary" disabled={savingPrefs}>{savingPrefs ? <Loader2 size={16} className="spin" /> : <Check size={16} />}保存学习偏好</button></form></div><form className="settings-card glass ai-settings" onSubmit={saveAI}><div className="section-heading">
                <h2><Sparkles size={20} />AI 服务</h2>
                <span className={'tag ' + (config?.configured ? '' : 'neutral')}>
                  {config?.configured ? '已配置' : '待配置'}
                </span>
              </div><p>连接支持 OpenAI 兼容接口的模型服务，用于生成解析和主观题评分。画图评分需选择支持图片输入的模型。</p>{!config ? <Spinner /> : <><label>API 地址<input type="url" required value={config.base_url} onChange={e => setConfig({
              ...config,
              base_url: e.target.value
            })} placeholder="https://api.example.com/v1" /><small>支持 HTTP / HTTPS、内网地址及自定义端口，按服务要求包含 /v1。Docker 访问宿主机可用 host.docker.internal。</small></label><label>模型名称<input required value={config.model} onChange={e => setConfig({
              ...config,
              model: e.target.value
            })} placeholder="填写服务商提供的模型 ID" /></label><label>API 密钥（可选）<div className="password-input">
              <input type={showKey ? 'text' : 'password'} value={key} onChange={e => setKey(e.target.value)} placeholder={config.has_key ? '已保存 · 留空保留现有密钥' : '无鉴权的本地服务可留空'} autoComplete="off" />
              <button type="button" aria-label={showKey ? '隐藏密钥' : '显示密钥'} onClick={() => setShowKey(!showKey)}>
                {showKey ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div><small>密钥加密保存在数据库，不会返回到浏览器。</small></label><div className="form-grid"><label>最大输出 tokens<input type="number" min="128" max="32768" required value={config.max_tokens} onChange={e => setConfig({
                ...config,
                max_tokens: e.target.value
              })} /></label><label>Temperature<input type="number" min="0" max="2" step="0.1" required value={config.temperature} onChange={e => setConfig({
                ...config,
                temperature: e.target.value
              })} /></label></div><div className="setting-note">
                <ShieldCheck size={17} />
                <span>建议整理长文档时提高 token 上限。调用费用由你配置的模型服务商收取。</span>
              </div><div className="ai-actions"><button className="primary" disabled={busy}>{busy ? <Loader2 className="spin" size={16} /> : <Check size={16} />}保存配置</button><button type="button" className="secondary" disabled={testing || !config.configured || busy} onClick={async () => {
              setTesting(true);
              try {
                await api('/ai/test', {
                  method: 'POST'
                });
                notify('已保存的 AI 配置连接成功');
              } catch (e) {
                notify(e.message, 'error');
              } finally {
                setTesting(false);
              }
            }}>{testing ? <Loader2 className="spin" size={16} /> : <Link2 size={16} />}测试已保存配置</button></div>{config.configured && <button type="button" className="text-button red-text" onClick={() => setConfirmDelete(true)}>清除 AI 配置与密钥</button>}</>}</form></div>{confirmDelete && <Modal title="清除 AI 配置？" onClose={() => setConfirmDelete(false)}><p>密钥、模型和参数将从数据库中删除。已有题库和学习记录会保留。</p><div className="modal-actions"><button className="secondary" onClick={() => setConfirmDelete(false)}>取消</button><button className="danger" onClick={async () => {
          try {
            await api('/ai/config', {
              method: 'DELETE'
            });
            setKey('');
            await load();
            setConfirmDelete(false);
            notify('AI 配置已清除');
          } catch (e) {
            notify(e.message, 'error');
          }
        }}>清除配置</button></div></Modal>}</>;
}
