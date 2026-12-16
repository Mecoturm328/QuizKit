import { AlertCircle, ArrowDown, ArrowRight, ArrowUp, BookOpen, Bookmark, Check, CheckCheck, CheckCircle2, ChevronLeft, ChevronRight, Clock, GripVertical, LayoutGrid, Loader2, RotateCcw, Settings, Sparkles, X } from 'lucide-react';
import { Empty, Spinner, Toggle } from './ui';
import PracticeAccuracy from './PracticeAccuracy';
import AIChat from './AIChat';
import PracticeSheet from './PracticeSheet';
import PracticeSidebar from './PracticeSidebar';
import QuestionProgress from './QuestionProgress';
import QuestionPrompt from './QuestionPrompt';
import QuestionPeek from './QuestionPeek';
import RichText from './RichText';
import ReferenceContent from './ReferenceContent';
import StudyAnswer from './StudyAnswer';
import SubjectiveAnswer from './SubjectiveAnswer';
import { api, typeLabels } from './api';
import { analysisRequest, autoNextApplies, barAnimationKey, blankEnterAction, blankEnterHint, canRetryQuestion, quoteRequest, removedNotice, initialAnswer, practiceSummary, prepareQuestion, questionGroups, restartQuestionType, shouldSubmitOnSelect } from './practice-utils.mjs';
import { isSubjective } from '../server/questions.mjs';
import { newAttemptId } from './uuid.mjs';
import { readAnswerImage } from './answer-images.mjs';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import usePracticeNavigation from './usePracticeNavigation';
export default function Practice({
  config,
  banks,
  user,
  notify,
  onExit,
  refresh,
  autoNext,
  isMobile,
  saveSettings
}) {
  const [mobilePanel, setMobilePanel] = useState(null);
  const [analysisOpen, setAnalysisOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false),
    [savingPreference, setSavingPreference] = useState(false);
  const progressScroll = useRef(0),
    practiceLayout = useRef(null);
  const [restartType, setRestartType] = useState('');
  const showProgress = user.settings.showPracticeProgress !== false;
  async function updatePreference(key, value) {
    setSavingPreference(true);
    try {
      await saveSettings({
        ...user.settings,
        [key]: value
      });
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      setSavingPreference(false);
    }
  }
  const [reference, setReference] = useState(null);
  const [answerImages, setAnswerImagesState] = useState([]),
    [grading, setGrading] = useState(false),
    [gradingError, setGradingError] = useState('');
  const [memorizing, setMemorizing] = useState(false);
  function changeMode(value) {
    if (busy || aiBusy) return;
    setMemorizing(value);
    setHoldAuto(value || Boolean(result));
    setMobilePanel(null);
  }
  useEffect(() => {
    if (!isMobile) setMobilePanel(null);
    if (isMobile) setAnalysisOpen(false);
  }, [isMobile]);
  function openPanel(panel) {
    setHoldAuto(true);
    setMobilePanel(panel);
  }
  const [questions, setQuestions] = useState(null),
    [index, setIndex] = useState(0),
    [answer, setAnswerState] = useState(null),
    [result, setResult] = useState(null),
    [busy, setBusy] = useState(false),
    [aiBusy, setAiBusy] = useState(false),
    [analysis, setAnalysis] = useState(null),
    [selectedLeft, setSelectedLeft] = useState(null),
    [finished, setFinished] = useState(false),
    [session, setSession] = useState([]),
    [holdAuto, setHoldAuto] = useState(false);
  const attempt = useRef(null),
    generation = useRef(0),
    records = useRef({}),
    submitting = useRef(false),
    analyzing = useRef(new Set()),
    positionWrites = useRef(Promise.resolve()),
    barAnimation = useRef({
      questionId: null,
      mode: null,
      key: 0
    });
  const [activeQuestionId, setActiveQuestionId] = useState(null);
  // The analysis belongs to the question it was generated for, so the panel
  // closes when the question changes. Declared after activeQuestionId: a
  // dependency referenced above its own declaration is a temporal dead zone
  // error that only shows up at runtime.
  useEffect(() => setAnalysisOpen(false), [activeQuestionId]);
  const [loadError, setLoadError] = useState('');
  const q = questions?.[index];
  // 等接口回来时用：页面这时显示的是哪道题（闭包里的 q 是发请求那一刻的）。
  const shownQuestion = useRef(null);
  shownQuestion.current = q?.id;
  const bank = banks.find(b => b.id === q?.bankId);
  const subjective = isSubjective(q?.type);
  const activeAuto = autoNextApplies({
    enabled: bank?.auto_next,
    mode: config.mode,
    memorizing,
    subjective
  });
  // Opening the settings panel pauses auto-advance so the question cannot jump
  // away while the dialog is up. Closing it has to release that pause again:
  // without this, turning on 答对自动下一题 in the panel did nothing until the
  // page was reloaded. A result already on screen keeps the pause, because the
  // reader is still looking at it.
  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    setHoldAuto(Boolean(result));
  }, [result]);
  // Same contract for the desktop analysis dialog: opening it pauses
  // auto-advance, so closing it has to lift that pause again.
  const closeAnalysis = useCallback(() => {
    setAnalysisOpen(false);
    setHoldAuto(Boolean(result));
  }, [result]);
  const submitOnSelect = shouldSubmitOnSelect(q?.type, user.settings.confirmBeforeSubmit);
  const resumeBank = config.mode === 'all' && !config.random && config.bank?.id;
  // 错题复习保留每题上次的作答，直到在这里重新作答（服务端记下错题复习自己的重置点，
  // 不影响按题库练习）。
  const reviewWrong = config.mode === 'wrong' && !config.random && !config.questions;
  const retryable = !memorizing && canRetryQuestion({
    mode: config.mode,
    random: config.random,
    resumeBank
  });
  const summary = practiceSummary(questions, records.current);
  useEffect(() => {
    let live = true;
    const request = resumeBank ? api('/banks/' + resumeBank + '/practice') : reviewWrong ? api('/wrong/practice' + (config.bank ? '?bank=' + config.bank.id : '')) : config.questions ? Promise.resolve({
      questions: config.questions
    }) : api('/questions?mode=' + config.mode + (config.bank ? '&bank=' + config.bank.id : '')).then(questions => ({
      questions
    }));
    request.then(data => {
      if (!live) return;
      const prepared = data.questions.map(item => prepareQuestion(item, config.shuffleOptions));
      records.current = Object.fromEntries(prepared.map(item => [item.id, data.records?.[item.id] || {
        answer: initialAnswer(item),
        attemptId: newAttemptId(),
        result: null,
        analysis: null
      }]));
      setSession(prepared.filter(item => records.current[item.id].result).map(item => ({
        id: item.id,
        correct: records.current[item.id].result.correct
      })));
      setQuestions(prepared);
      const savedIndex = prepared.findIndex(item => item.id === (config.first || data.questionId));
      const firstUnanswered = prepared.findIndex(item => !records.current[item.id].result);
      setIndex(savedIndex >= 0 ? savedIndex : Math.max(0, firstUnanswered));
    }).catch(e => {
      if (live) setLoadError(e.message);
    });
    return () => {
      live = false;
      generation.current++;
    };
  }, [config]);
  // 换题时在这次渲染里就换上新题的作答状态（React 会丢掉这次的输出、用新状态重渲染，
  // 不会先提交一版）。以前放在 layout effect 里，中间那一版只能整页换成加载提示，
  // 顶栏、侧栏和手机底栏每次切题都被拆掉重建，底栏的展开动画跟着重播。
  if (q && activeQuestionId !== q.id) {
    const saved = records.current[q.id];
    setMobilePanel(null);
    setAnswerState(saved.answer);
    setResult(saved.result);
    setAnalysis(saved.analysis);
    setReference(saved.reference || null);
    setAnswerImagesState(saved.answerImages || saved.result?.submittedImages || []);
    setGradingError(saved.gradingError || '');
    setGrading(false);
    setBusy(false);
    setAiBusy(false);
    setHoldAuto(Boolean(saved.result));
    setSelectedLeft(null);
    setActiveQuestionId(q.id);
  }
  useLayoutEffect(() => {
    if (!q) return;
    generation.current++;
    attempt.current = records.current[q.id].attemptId;
    // 顶栏、侧栏和手机底栏切题时不重建，点过的按钮（进度里的题号、关掉设置后焦点回到的
    // 「设置」）会一直拿着焦点；焦点在题目区外的按钮上时，方向键和 ⌘/Ctrl+Enter 都不生效，
    // 回车还会再点一次那个按钮。切到新题时把它放开，键盘操作回到新题上。
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused.matches('button,a,summary,[role="button"]') && focused.closest('.practice-top,.practice-layout,.mobile-answer-bar') && !focused.closest('.practice-main')) focused.blur();
    if (resumeBank) positionWrites.current = positionWrites.current.then(() => api('/banks/' + resumeBank + '/practice-position', {
      method: 'PUT',
      body: {
        questionId: q.id
      },
      keepalive: true
    })).catch(e => notify('浏览位置保存失败：' + e.message, 'error'));
  }, [q?.id]);
  useEffect(() => {
    practiceLayout.current?.querySelector('.practice-main')?.scrollTo({
      top: 0,
      behavior: 'instant'
    });
  }, [activeQuestionId]);
  function freshSubjectiveAttempt() {
    if (subjective && !result) {
      const id = newAttemptId();
      records.current[q.id].attemptId = id;
      attempt.current = id;
      records.current[q.id].gradingError = '';
      setGradingError('');
    }
  }
  function setAnswer(value) {
    const next = typeof value === 'function' ? value(answer) : value;
    if (next !== answer) freshSubjectiveAttempt();
    records.current[q.id].answer = next;
    setAnswerState(next);
  }
  function setAnswerImages(images) {
    freshSubjectiveAttempt();
    records.current[q.id].answerImages = images;
    setAnswerImagesState(images);
  }
  async function addAnswerImages(files) {
    if (submitting.current || result) return;
    const gen = generation.current;
    submitting.current = true;
    setBusy(true);
    try {
      if (answerImages.length + files.length > 4) throw new Error('作答图片最多4张，请先移除多余图片');
      const additions = await Promise.all(files.map(readAnswerImage));
      if (gen === generation.current) setAnswerImages([...answerImages, ...additions]);
    } catch (e) {
      if (gen === generation.current) setGradingError(e.message || '图片读取失败，请重新选择');
    } finally {
      submitting.current = false;
      if (gen === generation.current) setBusy(false);
    }
  }
  async function gradeAnswer() {
    if (memorizing || !subjective || submitting.current || result || !(answer?.trim() || answerImages.length)) return;
    const gen = generation.current,
      questionId = q.id;
    submitting.current = true;
    setBusy(true);
    setGrading(true);
    setGradingError('');
    setHoldAuto(true);
    try {
      const r = await api('/ai/grade', {
        method: 'POST',
        body: {
          questionId,
          attemptId: attempt.current,
          revision: q.revision,
          answer: answer || '',
          answerImages
        }
      });
      if (gen !== generation.current) return;
      records.current[questionId].result = r;
      records.current[questionId].gradingError = '';
      setResult(r);
      setSession(previous => [...previous.filter(item => item.id !== questionId), {
        id: questionId,
        correct: r.correct
      }]);
      refresh();
    } catch (e) {
      if (gen === generation.current) {
        const message = e.message + '（评分成功后才会计入练习记录，可重试或自评。）';
        records.current[questionId].gradingError = message;
        setGradingError(message);
      }
    } finally {
      submitting.current = false;
      if (gen === generation.current) {
        setBusy(false);
        setGrading(false);
      }
    }
  }
  const next = useCallback(() => {
    if (index + 1 >= (questions?.length || 0)) {
      setFinished(true);
      refresh();
    } else setIndex(i => i + 1);
  }, [index, questions?.length, refresh]);
  useEffect(() => {
    if (activeQuestionId === q?.id && result?.correct && activeAuto && !holdAuto) {
      const timer = setTimeout(next, 800);
      return () => clearTimeout(timer);
    }
  }, [activeQuestionId, q?.id, result, activeAuto, holdAuto, next]);
  const canSubmit = q && (typeof answer === 'string' ? Boolean(answer) : Array.isArray(answer) ? answer.length > 0 && answer.every(x => x.trim()) : answer && Object.keys(answer).length === q.options.length);
  async function submit(value = answer, selfAssessment) {
    if (memorizing || !q || submitting.current || records.current[q.id]?.result || !(subjective ? Boolean(reference) && typeof selfAssessment === 'boolean' : submitOnSelect ? typeof value === 'string' && q.options.some(o => o.id === value) : canSubmit)) return;
    submitting.current = true;
    setBusy(true);
    const gen = generation.current;
    try {
      const r = await api('/answers', {
        method: 'POST',
        body: {
          questionId: q.id,
          attemptId: attempt.current,
          revision: q.revision,
          answer: value,
          ...(subjective ? {
            selfAssessment,
            answerImages
          } : {})
        }
      });
      if (gen !== generation.current) return;
      records.current[q.id].result = r;
      setResult(r);
      setSession(previous => [...previous.filter(item => item.id !== q.id), {
        id: q.id,
        correct: r.correct
      }]);
      refresh();
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      submitting.current = false;
      if (gen === generation.current) setBusy(false);
    }
  }
  async function restartTypePractice(type) {
    if (busy || aiBusy || submitting.current) return;
    const reset = restartQuestionType(questions, records.current, type);
    if (reset.firstIndex < 0) return;
    setHoldAuto(true);
    setBusy(true);
    submitting.current = true;
    try {
      if (resumeBank) await api('/banks/' + resumeBank + '/practice-restart', {
        method: 'POST',
        body: {
          type
        }
      }); else if (reviewWrong) await api('/wrong/restart', {
        method: 'POST',
        body: {
          questionIds: reset.questionIds
        }
      });
      generation.current++;
      records.current = reset.records;
      const resetIds = new Set(reset.questionIds);
      setSession(previous => previous.filter(item => !resetIds.has(item.id)));
      setMemorizing(false);
      setFinished(false);
      setMobilePanel(null);
      setSettingsOpen(false);
      if (reset.firstIndex === index) {
        const saved = reset.records[q.id];
        attempt.current = saved.attemptId;
        setAnswerState(saved.answer);
        setResult(null);
        setAnalysis(null);
        setReference(null);
        setAnswerImagesState([]);
        setGradingError('');
        setSelectedLeft(null);
      } else setIndex(reset.firstIndex);
      notify(`已重新开始${type === null ? '全部题目' : typeLabels[type]}，共 ${reset.questionIds.length} 题；历史记录已保留`);
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  async function retryQuestion() {
    if (submitting.current) return;
    if (reviewWrong) {
      // 错题复习里先让服务端记下重置点，再清掉这题：之后交的答案一定晚于重置点，
      // 下次打开错题复习时这题是空的；失败就保持原样。等接口时先停住自动下一题
      // （刚答对时 0.8 秒的计时器不看 busy），回来时题目已经换了就不动页面。
      const id = q.id;
      setHoldAuto(true);
      submitting.current = true;
      setBusy(true);
      try {
        await api('/wrong/restart', {
          method: 'POST',
          body: {
            questionIds: [id]
          }
        });
      } catch (e) {
        notify(e.message, 'error');
        return;
      } finally {
        submitting.current = false;
        setBusy(false);
      }
      if (shownQuestion.current !== id) return;
    }
    setHoldAuto(false);
    const saved = {
      answer: initialAnswer(q),
      attemptId: newAttemptId(),
      result: null,
      analysis: null
    };
    records.current[q.id] = saved;
    attempt.current = saved.attemptId;
    setAnswerState(saved.answer);
    setResult(null);
    setAnalysis(null);
    setReference(null);
    setAnswerImagesState([]);
    setGradingError('');
    setSelectedLeft(null);
    setSession(previous => previous.filter(item => item.id !== q.id));
  }
  async function revealReference() {
    if (submitting.current || reference || result) return;
    submitting.current = true;
    setBusy(true);
    const gen = generation.current;
    try {
      const data = await api('/questions/' + q.id + '/reference', {
        method: 'POST',
        body: {
          revision: q.revision
        }
      });
      if (gen === generation.current) {
        records.current[q.id].reference = data;
        setReference(data);
        setHoldAuto(true);
      }
    } catch (e) {
      notify(e.message, 'error');
    } finally {
      submitting.current = false;
      if (gen === generation.current) setBusy(false);
    }
  }
  function selectOption(id) {
    if (submitting.current || records.current[q.id]?.result) return;
    const value = q.type === 'multiple' ? answer.includes(id) ? answer.filter(a => a !== id) : [...answer, id] : id;
    setAnswer(value);
    if (submitOnSelect) void submit(value);
  }
  function move(from, to) {
    if (result || to < 0 || to >= answer.length) return;
    const a = [...answer],
      item = a.splice(from, 1)[0];
    a.splice(to, 0, item);
    setAnswer(a);
  }
  function formatAnswer(a) {
    if (subjective) return result?.aiGrading ? '参考答案见下方解析；本题由 AI 评分。' : '参考答案见下方解析；本题结果由你自评。';
    if (q.type === 'order') return a.map(id => q.options.find(o => o.id === id)?.text).join(' → ');
    if (q.type === 'blank') return a.map((v, i) => `第 ${i + 1} 空：${v.split('|').join(' / ')}`).join('；');
    if (q.type === 'match') return Object.entries(a).map(([l, r]) => `${q.options.find(o => o.id === l)?.text} → ${q.right.find(o => o.id === r)?.text}`).join('；');
    return (Array.isArray(a) ? a : [a]).map(id => `${q.optionLabels[id]}. ${q.options.find(o => o.id === id)?.text}`).join(q.type === 'order' ? ' → ' : '；');
  }
  const {
    surfaceProps: navigationProps,
    navigate: navigatePractice,
    transitioning: navigationAnimating,
    peeking
  } = usePracticeNavigation({
    questionId: q?.id,
    questionIndex: index,
    blocked: busy || aiBusy || settingsOpen || analysisOpen || Boolean(mobilePanel) || finished,
    isMobile,
    enabled: Boolean(q) && activeQuestionId === q.id && !busy && !aiBusy && !settingsOpen && !analysisOpen && !mobilePanel && !finished,
    canPrevious: index > 0,
    canNext: index < (questions?.length || 0) - 1,
    canSubmit: !memorizing && !subjective && !result && Boolean(canSubmit),
    questionType: q?.type,
    onNavigationStart: () => setHoldAuto(true),
    onPrevious: () => setIndex(i => Math.max(0, i - 1)),
    onNext: () => setIndex(i => Math.min((questions?.length || 1) - 1, i + 1)),
    onSubmit: () => void submit()
  });
  if (loadError) return <Empty icon={AlertCircle} title="无法加载练习" detail={loadError} action={<button className="secondary" onClick={onExit}>返回</button>} />;
  if (questions === null) return <Spinner text="正在准备你的练习…" />;
  if (!questions.length) return <Empty icon={CheckCheck} title="这里暂时没有待练习的题目" detail="可以去题库开启一轮新的学习。" action={<button className="primary" onClick={onExit}>返回题库</button>} />;
  // Wait for this question’s saved answer/result before rendering a different answer shape.
  if (activeQuestionId !== q?.id) return <Spinner text="正在准备题目…" />;
  if (finished && memorizing) return <div className="complete-card glass">
    <div className="completion-icon"><BookOpen size={38} /></div>
    <h1>本轮背题浏览结束</h1>
    <p>本轮共 {questions.length} 题，背题浏览不计入答题正确率和错题记录。</p>
    <div className="completion-actions">
      <button className="secondary" onClick={() => setFinished(false)}>继续背题</button>
      <button className="primary" onClick={onExit}>返回题库</button>
    </div>
  </div>;
  if (finished) return <div className="complete-card glass"><div className="completion-icon">
    <CheckCheck size={38} />
  </div><h1>
    {config.random ? '测验结果' : '本轮练习结果'}
  </h1><p>共 {questions.length} 题，已答 {session.length} 题，答对 {session.filter(s => s.correct).length} 题，未答 {questions.length - session.length} 题。</p><div className="complete-stats">
    <span><strong>{session.length}</strong>已答题数</span>
    <span><strong>{Math.round(session.filter(s => s.correct).length / questions.length * 100)}%</strong>本轮得分率</span>
  </div><div className="completion-actions"><button className="secondary" onClick={() => {
        setFinished(false);
        setHoldAuto(true);
      }}>查看题目</button><button className="primary" onClick={onExit}>返回 <ArrowRight size={17} /></button></div></div>;
  const analyzeMessage = analysisRequest(q, {
    number: index + 1,
    result,
    answerText: result ? formatAnswer(answer) : '',
    shuffleOptions: config.shuffleOptions
  });
  // The bottom bar's middle action; a new key replays its stretch-in when it changes.
  // ⌘ on Apple keyboards, Ctrl elsewhere; both work (navigation-utils accepts either).
  const submitShortcut = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent) ? '⌘ Enter' : 'Ctrl + Enter';
  const barMode = memorizing ? 'study' : result ? 'analysis' : subjective ? 'subjective' : submitOnSelect ? 'tap' : 'submit';
  // 底栏中间按钮只在同一道题里换状态（提交后变成「AI 解析」、进入背题）时重新展开一次；
  // 切题时直接换内容，底栏本身不动。同样的输入算出同样的 key，重复渲染也不会多加。
  const barKey = barAnimationKey(barAnimation.current, q.id, barMode);
  const aiPanel = <AIChat bankId={bank?.id} bankName={bank?.name} questionId={q?.id} attemptId={result ? attempt.current : undefined} optionLabels={['single', 'multiple', 'boolean'].includes(q?.type) ? q.optionLabels : undefined} notify={notify} quote={q ? quoteRequest(q, {
    number: index + 1
  }) : null} quickAction={{
    label: '解析当前题目',
    message: analyzeMessage,
    disabled: !result,
    hint: '作答后可用：先自己做，再看解析'
  }} />;
  const aiAvailable = !memorizing && (!subjective || result);
  const aiLaunch = <button type="button" className="ai-launch" aria-haspopup="dialog" aria-expanded={analysisOpen} onClick={() => {
    setHoldAuto(true);
    setAnalysisOpen(true);
  }}>
    <Sparkles size={16} />AI 解析
  </button>;
  const progressPanel = <div className="glass practice-navigation">
  <div className="practice-progress-heading">
    <h3>练习进度</h3>
    <PracticeAccuracy summary={summary} />
  </div>
  <div className="practice-totals">
    <strong>共 {summary.total} 题</strong>
    <span>已答 {summary.answered} · 未答 {summary.unanswered}</span>
  </div>
  <div className="practice-progress-body">
    <dl className="practice-stat-cards" aria-label="本轮统计">
      <div className="practice-stat" data-tone="right">
        <dt>正确率</dt>
        <dd>{summary.correctRate == null ? '—' : summary.correctRate + '%'}</dd>
      </div>
      <div className="practice-stat" data-tone="wrong">
        <dt>错误率</dt>
        <dd>{summary.wrongRate == null ? '—' : summary.wrongRate + '%'}</dd>
      </div>
      <div className="practice-stat" data-tone="right">
        <dt>答对</dt>
        <dd>{summary.correct}<small>题</small></dd>
      </div>
      <div className="practice-stat" data-tone="wrong">
        <dt>答错</dt>
        <dd>{summary.wrong}<small>题</small></dd>
      </div>
    </dl>
    <QuestionProgress questions={questions} records={records.current} index={index} busy={busy || aiBusy} onRestartType={restartTypePractice} scrollPositionRef={progressScroll} onNavigate={i => {
        setIndex(i);
        setMobilePanel(null);
      }} />
  </div>
  <div className="dot-legend">
    <span><i className="legend-right" />答对</span>
    <span><i className="legend-wrong" />答错</span>
    <span><i />未作答</span>
  </div>
 </div>;
  const preferencesPanel = <div className="practice-preferences">
  <div className="preference-mode">
    <h3>练习模式</h3>
    <div className="practice-mode-buttons" role="group" aria-label="练习模式">
      <button aria-pressed={!memorizing} className={!memorizing ? 'active' : ''} disabled={busy || aiBusy} onClick={() => changeMode(false)}>刷题模式</button>
      <button aria-pressed={memorizing} className={memorizing ? 'active' : ''} disabled={busy || aiBusy} onClick={() => changeMode(true)}>背题模式</button>
    </div>
  </div>
  <fieldset disabled={savingPreference}>
   <div className="setting-row">
     <div><strong>显示练习进度</strong><p>显示题号导航及顶部进度条。</p></div>
     <Toggle value={showProgress} onChange={value => updatePreference('showPracticeProgress', value)} label="显示练习进度" />
   </div>
   <div className="setting-row">
     <div><strong>提交答案前确认</strong><p>关闭后，单选和判断题点选即提交。</p></div>
     <Toggle value={user.settings.confirmBeforeSubmit !== false} onChange={value => updatePreference('confirmBeforeSubmit', value)} label="提交答案前确认" />
   </div>
  </fieldset>
  {bank && <div className="setting-row">
    <div>
      <strong>答对自动下一题</strong>
      {!config.bank && <p>当前题库：{bank.name}</p>}
      <p>
        {memorizing ? '背题模式下暂停自动跳题。' : config.mode === 'bookmarked' ? '收藏复习时暂停自动跳题。' : '答对后停留 0.8 秒；答错与主观题手动继续。'}
      </p>
    </div>
    <Toggle value={Boolean(bank.auto_next)} onChange={value => autoNext(bank, value)} label="答对自动下一题" />
  </div>}
  <div className="restart-type-preference">
    <h3>按题型重新作答</h3>
    <p>
      {reviewWrong ? '清掉错题复习里所选题型（或全部题目）上次的作答；历史记录、错题和收藏保留，按题库练习不受影响。' : '重新开始本轮所选题型；其他题型进度、历史记录、错题和收藏保留。'}
    </p>
    <div className="restart-type-controls">
      <select aria-label="重新作答的题型" value={restartType || q.type} disabled={busy || aiBusy} onChange={e => setRestartType(e.target.value)}>
        {questionGroups(questions, records.current).map(group => <option key={group.type} value={group.type}>{typeLabels[group.type]}（{group.total} 题）</option>)}
      </select>
      <button className="secondary" disabled={busy || aiBusy} onClick={() => restartTypePractice(restartType || q.type)}><RotateCcw size={15} />重新作答</button>
      {reviewWrong && <button className="secondary" disabled={busy || aiBusy} onClick={() => restartTypePractice(null)}><RotateCcw size={15} />全部重新作答</button>}
    </div>
  </div>
  <p className="preference-save-status" role="status">
    {savingPreference ? '正在保存…' : '显示与作答偏好自动保存；模式仅用于本轮。'}
  </p>
 </div>;
  return <><div className="practice-top">
  <button className="text-button practice-exit" onClick={onExit} aria-label="退出练习">
    <ChevronLeft size={20} />
    <span>{isMobile ? '退出' : '退出练习'}</span>
  </button>
  <span className="practice-bank-name">
    {config.random ? '随机测验' : config.mode === 'wrong' ? config.bank ? config.bank.name + ' · 错题' : '错题巩固' : config.mode === 'bookmarked' ? '收藏复习' : bank?.name}
  </span>
  <div className="practice-top-actions">
   {isMobile && showProgress ? <button className="mobile-progress-trigger" aria-label={`打开答题卡，当前第 ${index + 1} 题，共 ${questions.length} 题`} onClick={() => openPanel('progress')}>
     <LayoutGrid size={16} />
     <span>{index + 1}<small> / {questions.length}</small></span>
   </button> : <span className="practice-position">
     {index + 1}
     <small> / {questions.length}</small>
   </span>}
   <button className="secondary practice-settings-trigger" aria-label="练习设置" aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => {
          setHoldAuto(true);
          setSettingsOpen(true);
        }}><Settings size={17} /><span>设置</span></button>
  </div>
 </div>
 {showProgress && <div className="progress-track session-progress"><span style={{
        width: `${(index + 1) / questions.length * 100}%`
      }} /></div>}
 <div ref={practiceLayout} className={'practice-layout ' + (!showProgress ? 'progress-hidden' : '')}><div className="practice-main" key={q.id} {...navigationProps}><section className={'quiz-card glass question-type-' + q.type}><div className="quiz-toolbar"><div className="question-tags">
   <span className="tag">{typeLabels[q.type]}</span>
   <span className="tag neutral">{q.difficulty}</span>
   <span>{q.tag}</span>
 </div><button className={'icon-button ' + (q.bookmarked ? 'bookmarked' : '')} aria-label={q.bookmarked ? '取消收藏' : '收藏题目'} onClick={async () => {
              try {
                await api('/questions/' + q.id + '/bookmark', {
                  method: 'PUT',
                  body: {
                    bookmarked: !q.bookmarked
                  }
                });
                setQuestions(qs => qs.map(item => item.id === q.id ? {
                  ...item,
                  bookmarked: !item.bookmarked
                } : item));
              } catch (e) {
                notify(e.message, 'error');
              }
            }}>
   <Bookmark size={20} fill={q.bookmarked ? 'currentColor' : 'none'} />
 </button></div><div className="question-index">QUESTION {String(index + 1).padStart(2, '0')}</div><QuestionPrompt question={q} /><p className="quiz-instruction">{memorizing ? '背题模式 · 对照正确答案、解析与参考图记忆' : {
              single: '选择一个你认为正确的答案',
              multiple: '选择所有正确选项，全部选对才计为正确',
              boolean: '判断以下描述是否正确',
              blank: '依次填写空白处的答案，英文不区分大小写',
              order: '拖动卡片调整顺序，也可以使用上下箭头',
              match: '先点选左侧，再选择右侧，建立一一对应的连线',
              definition: '写出定义和关键特征，提交 AI 评分或自行评价',
              short: '组织要点作答，提交 AI 评分或自行评价',
              drawing: '上传作答图或完整描述图表，提交 AI 评分或自行评价'
            }[q.type]}</p>{!isMobile && !memorizing && !result && ['single', 'multiple', 'boolean'].includes(q.type) && <p className="keyboard-hint" aria-hidden="true">
     <kbd>↑</kbd><kbd>↓</kbd> 选择选项 · {submitOnSelect ? <><kbd>Enter</kbd> 提交</> : <><kbd>Enter</kbd> {q.type === 'multiple' ? '勾选' : '选中'} · <kbd>
       {submitShortcut}
     </kbd> 提交</>}
   </p>}
 {memorizing ? <StudyAnswer key={q.id + ':' + q.revision} question={q} shuffleOptions={config.shuffleOptions} /> : <>
 {['single', 'multiple', 'boolean'].includes(q.type) && <div className={'answer-options ' + (q.type === 'boolean' ? 'boolean-options' : '')}>{q.options.map(o => {
                const selected = Array.isArray(answer) ? answer.includes(o.id) : answer === o.id;
                const correct = result && (Array.isArray(result.answer) ? result.answer.includes(o.id) : result.answer === o.id);
                return <button key={o.id} disabled={Boolean(result) || busy} className={'answer-option ' + (selected ? 'selected ' : '') + (result ? correct ? 'correct' : selected ? 'incorrect' : 'muted' : '')} aria-pressed={result ? undefined : selected} onClick={() => selectOption(o.id)}>
                  <span className={'option-letter ' + (q.type === 'multiple' ? 'square' : '')}>
                    {result && correct ? <Check size={18} /> : result && selected ? <X size={18} /> : q.optionLabels[o.id]}
                  </span>
                  <span>{o.text}</span>
                  {selected && !result && <span className="selection-dot" />}
                </button>;
              })}</div>}
 {subjective && <SubjectiveAnswer key={q.id} question={q} answer={answer} images={answerImages} result={result} reference={reference} busy={busy} grading={grading} error={gradingError} onAnswer={setAnswer} onAddImages={addAnswerImages} onRemoveImage={i => setAnswerImages(answerImages.filter((_, j) => i !== j))} onGrade={gradeAnswer} onReveal={revealReference} onAssess={value => submit(answer, value)} onRetry={isMobile && retryable ? retryQuestion : null} includeBookmarked={user.settings.wrongIncludesBookmarked === true} />}
 {q.type === 'blank' && <div className="blank-fields">
   {(answer || []).map((value, i) => <label key={i}>第 {i + 1} 空<input value={value} placeholder="在这里填写答案" enterKeyHint={blankEnterHint(answer, i)} disabled={Boolean(result) || busy} onChange={e => setAnswer(answer.map((v, j) => j === i ? e.target.value : v))} onKeyDown={e => {
                  // 回车：还有空没填就跳到下一个空，都填好了就提交（手机键盘的「完成」也一样）。
                  // 输入法正在选字时的回车只是上屏；⌘/Ctrl + Enter 交给页面的快捷键处理。
                  if (e.key !== 'Enter' || e.repeat || e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
                  e.preventDefault();
                  const action = blankEnterAction(answer, i);
                  if (action.submit) void submit(); else e.currentTarget.closest('.blank-fields')?.querySelectorAll('input')[action.focus]?.focus();
                }} /></label>)}
 </div>}
 {q.type === 'order' && <div className="order-options">{(answer || []).map((id, i) => <div className="order-item" key={id} draggable={!result && !busy} onDragStart={e => e.dataTransfer.setData('text/plain', String(i))} onDragOver={e => e.preventDefault()} onDrop={e => {
                e.preventDefault();
                const from = Number(e.dataTransfer.getData('text/plain'));
                if (Number.isInteger(from) && from >= 0 && from < answer.length) move(from, i);
              }}><GripVertical size={18} /><span className="order-index">
                {i + 1}
              </span><strong>
                {q.options.find(o => o.id === id)?.text}
              </strong><div>
                <button className="icon-button" disabled={!!result || busy || i === 0} aria-label={'上移' + q.options.find(o => o.id === id)?.text} onClick={() => move(i, i - 1)}>
                  <ArrowUp size={17} />
                </button>
                <button className="icon-button" disabled={!!result || busy || i === answer.length - 1} aria-label={'下移' + q.options.find(o => o.id === id)?.text} onClick={() => move(i, i + 1)}>
                  <ArrowDown size={17} />
                </button>
              </div></div>)}</div>}
 {q.type === 'match' && <div className="matching"><svg className="matching-lines" viewBox={`0 0 100 ${q.options.length * 64}`} preserveAspectRatio="none" aria-hidden="true">
   {Object.entries(answer || {}).map(([l, r]) => <line key={l} x1="43" y1={q.options.findIndex(o => o.id === l) * 64 + 26} x2="57" y2={q.right.findIndex(o => o.id === r) * 64 + 26} stroke="var(--accent)" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />)}
 </svg><div className="match-column">
   {q.options.map(o => <button key={o.id} disabled={!!result || busy} className={(selectedLeft === o.id ? 'selected ' : '') + (answer?.[o.id] ? 'connected' : '')} onClick={() => setSelectedLeft(o.id)}>
     {o.text}
     <span>{answer?.[o.id] ? <Check size={13} /> : <span className="connect-dot" />}</span>
   </button>)}
 </div><div className="match-column">{q.right.map(o => <button key={o.id} disabled={!!result || busy || !selectedLeft} className={Object.values(answer || {}).includes(o.id) ? 'connected' : ''} onClick={() => {
                  setAnswer({
                    ...Object.fromEntries(Object.entries(answer || {}).filter(([l, r]) => l !== selectedLeft && r !== o.id)),
                    [selectedLeft]: o.id
                  });
                  setSelectedLeft(null);
                }}><span>
                  {Object.values(answer || {}).includes(o.id) ? <Check size={13} /> : <span className="connect-dot" />}
                </span>{o.text}</button>)}</div></div>}
 </>}
 {!isMobile && <><div className="quiz-controls"><div className="question-pagination">
   <button className="secondary" disabled={index === 0 || busy} onClick={() => setIndex(i => i - 1)}><ChevronLeft size={16} />上一题</button>
   <span>{index + 1} / {questions.length}</span>
   <button className="secondary" disabled={index === questions.length - 1 || busy} onClick={() => setIndex(i => i + 1)}>下一题<ChevronRight size={16} /></button>
 </div><div className="submit-row"><span>
   {config.shuffleOptions ? '本轮选项已打乱' : '本轮选项按原顺序'}
 </span>{memorizing ? <span className="submitted-status">背题浏览 · 不计分</span> : !result ? subjective ? <span className="submitted-status">
   {grading ? 'AI 正在评分…' : '填写答案或上传图片后，可提交 AI 评分，也可自评'}
 </span> : submitOnSelect ? <span className="submitted-status" role="status">
   {busy && <Loader2 size={17} className="spin" />}
   {busy ? '正在提交答案…' : '点击选项即提交并查看答案'}
 </span> : <button className="primary" disabled={!canSubmit || busy} onClick={() => submit()} title={`提交答案（${submitShortcut}）`} aria-keyshortcuts="Meta+Enter Control+Enter">{busy ? <Loader2 size={17} className="spin" /> : <Check size={17} />}提交答案，查看对错</button> : <span className={'submitted-status ' + (result.correct ? 'right' : 'wrong')}>{result.correct ? <CheckCircle2 size={16} /> : <AlertCircle size={16} />}已提交 · {subjective ? result.aiGrading ? `AI ${result.aiGrading.score} 分 · ${result.correct ? '已掌握' : '需复习'}` : result.correct ? '自评已掌握' : '自评需复习' : result.correct ? '正确' : '错误'}</span>}{result && retryable && <button className="secondary" disabled={busy || aiBusy} onClick={retryQuestion}><RotateCcw size={15} />重新作答</button>}{index === questions.length - 1 && <button className="secondary" disabled={busy} onClick={() => {
                  setFinished(true);
                  refresh();
                }}>查看本轮结果</button>}</div></div></>}
 {!memorizing && result && !subjective && (isMobile ? <div className="mobile-feedback" role="status"><div className={'mobile-feedback-line ' + (result.correct ? 'right' : 'wrong')}>
   {result.correct ? <CheckCircle2 size={18} /> : <AlertCircle size={18} />}
   <strong>{result.correct ? '答对了' : '答错了'}</strong>
   {['single', 'multiple', 'boolean'].includes(q.type) && <span>正确答案 {(Array.isArray(result.answer) ? result.answer : [result.answer]).map(id => q.optionLabels[id]).join('、')}</span>}
   {activeAuto && result.correct && !holdAuto ? <button className="text-button" onClick={() => setHoldAuto(true)}>暂停跳题</button> : retryable && <button className="text-button" disabled={busy || aiBusy} onClick={retryQuestion}><RotateCcw size={14} />重答</button>}
 </div>{!['single', 'multiple', 'boolean'].includes(q.type) && <details className="mobile-correct-answer" onToggle={e => {
              if (e.currentTarget.open) setHoldAuto(true);
            }}>
   <summary>查看正确答案</summary>
   <p>{formatAnswer(result.answer)}</p>
 </details>}</div> : <div className="quiz-bottom">
              <div className={'answer-result ' + (result.correct ? 'right' : 'wrong')} role="status">
                <div>
                  {result.correct ? <CheckCircle2 size={22} /> : <AlertCircle size={22} />}
                  <strong>{result.correct ? '回答正确' : '回答错误'}</strong>
                </div>
                <p>
                  {!result.correct ? '已收录到错题集。' : result.removed ? removedNotice(q.bookmarked, user.settings.wrongIncludesBookmarked === true) : result.wrong ? `连续答对 ${result.streak} 次。` : ''}
                </p>
                {activeAuto && result.correct && !holdAuto && <button className="text-button auto-next-pause" onClick={() => setHoldAuto(true)}><Clock size={15} />即将自动下一题 · 点击暂停</button>}
                <div className="correct-answer"><span>正确答案</span>{formatAnswer(result.answer)}</div>
              </div>
            </div>)}{!memorizing && result && <ReferenceContent reference={result} />}</section>
 {aiAvailable && !isMobile && !showProgress && <div className="ai-launch-inline">
   {aiLaunch}
 </div>}</div>
 {peeking && <QuestionPeek side="previous" question={questions[index - 1]} number={index} record={questions[index - 1] && records.current[questions[index - 1].id]} memorizing={memorizing} />}
 {peeking && <QuestionPeek side="next" question={questions[index + 1]} number={index + 2} record={questions[index + 1] && records.current[questions[index + 1].id]} memorizing={memorizing} />}
 {!isMobile && showProgress && <PracticeSidebar>
   {progressPanel}
   {aiAvailable && aiLaunch}
 </PracticeSidebar>}</div>
 {!isMobile && analysisOpen && <PracticeSheet className="analysis-sheet ai-sheet" resizeKey="analysis" title="AI 解析" onClose={closeAnalysis}>
   {aiPanel}
 </PracticeSheet>}
 {settingsOpen && <PracticeSheet className="practice-preferences-sheet" title="练习设置" onClose={closeSettings}>
   {preferencesPanel}
 </PracticeSheet>}
 {isMobile && <><div className="mobile-answer-bar" aria-label="答题操作" inert={navigationAnimating || undefined}><button className="secondary" disabled={index === 0 || busy} onClick={() => navigatePractice('previous')} aria-label="上一题">
   <ChevronLeft size={18} />
   <span>上一题</span>
 </button><div className="mobile-bar-action" key={barKey}>{memorizing ? <span className="mobile-answer-hint">背题中 · 不计分</span> : result ? <button className="primary ai-launch-mobile" onClick={() => {
            openPanel('analysis');
          }}>
   <Sparkles size={17} />
   <span>AI 解析</span>
 </button> : subjective ? <button className="primary" disabled={busy} onClick={() => {
            if (answer?.trim() || answerImages.length) void gradeAnswer(); else if (reference) openPanel('analysis'); else void revealReference();
          }}>
          {grading ? <Loader2 className="spin" size={17} /> : <Sparkles size={17} />}
          <span>
            {grading ? '评分中' : answer?.trim() || answerImages.length ? 'AI 评分' : reference ? 'AI 解析' : '查看答案'}
          </span>
        </button> : submitOnSelect ? <span className="mobile-answer-hint" role="status">
          {busy ? <><Loader2 size={16} className="spin" />提交中</> : '点选即作答'}
        </span> : <button className="primary" disabled={!canSubmit || busy} onClick={() => submit()}>
          {busy ? <Loader2 size={17} className="spin" /> : <Check size={17} />}
          <span>{busy ? '提交中' : '提交答案'}</span>
        </button>}</div><button className="secondary" disabled={busy} onClick={() => {
          if (index === questions.length - 1) {
            setFinished(true);
            refresh();
          } else navigatePractice('next');
        }} aria-label={index === questions.length - 1 ? '完成练习' : '下一题'}>
          <span>{index === questions.length - 1 ? '完成' : '下一题'}</span>
          <ChevronRight size={18} />
        </button></div>{mobilePanel && <PracticeSheet className={mobilePanel === 'analysis' ? 'ai-sheet' : ''} title={mobilePanel === 'progress' ? '练习进度' : 'AI 解析'} onClose={() => setMobilePanel(null)}>{mobilePanel === 'progress' ? <>{progressPanel}<button className="secondary full" disabled={busy} onClick={() => {
            setMobilePanel(null);
            setFinished(true);
            refresh();
          }}>查看本轮结果</button></> : aiPanel}</PracticeSheet>}</>}
 </>;
}
