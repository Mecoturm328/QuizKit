import React, { useEffect, useRef, useState } from 'react';
import RichText from './RichText';
import { Loader2, Send, Sparkles, Trash2 } from 'lucide-react';
import { api } from './api';

// One thread per question bank: the user keeps asking as they move between the
// bank's questions, and the server sends the bank's questions along as context.
//
// Laid out as a chat card: the thread scrolls, the box to type in stays pinned
// to the bottom, the student's messages sit on the right and the AI's on the
// left. quickAction is a ready-made message ("发送题目并解析") offered just
// above the box.
export default function AIChat({
  bankId,
  bankName,
  questionId,
  notify,
  quickAction
}) {
  const [messages, setMessages] = useState(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const listRef = useRef(null);
  useEffect(() => {
    if (!bankId) return undefined;
    let live = true;
    setMessages(null);
    api('/ai/chat/' + bankId).then(data => {
      if (live) setMessages(data.messages);
    }).catch(() => {
      if (live) setMessages([]);
    });
    return () => {
      live = false;
    };
  }, [bankId]);
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages, sending]);
  if (!bankId) return null;
  async function send(preset) {
    const typed = preset === undefined;
    const message = (typed ? draft : preset).trim();
    if (!message || sending) return;
    setSending(true);
    // Show the question straight away; the server returns the whole thread.
    setMessages(current => [...(current ?? []), {
      role: 'user',
      content: message,
      pending: true
    }]);
    if (typed) setDraft('');
    try {
      const data = await api('/ai/chat', {
        method: 'POST',
        body: {
          bankId,
          questionId: questionId ?? null,
          message
        }
      });
      setMessages(data.messages);
    } catch (error) {
      setMessages(current => (current ?? []).filter(m => !m.pending));
      if (typed) setDraft(message);
      notify(error.message, 'error');
    } finally {
      setSending(false);
    }
  }
  async function clear() {
    try {
      const data = await api('/ai/chat/' + bankId, {
        method: 'DELETE'
      });
      setMessages(data.messages);
      notify('已清空本题库的对话');
    } catch (error) {
      notify(error.message, 'error');
    }
  }
  const empty = messages && messages.length === 0;
  return <section className="ai-chat">
  <div className="ai-chat-head">
    <p className="ai-chat-scope">对话按题库保存，换题继续同一段上下文；AI 可以查看「{bankName}」里的题目。</p>
    {messages?.length > 0 && <button type="button" className="text-button" disabled={sending} onClick={clear}><Trash2 size={14} />清空对话</button>}
  </div>
  <div className="ai-chat-list" ref={listRef} role="log" aria-live="polite">
    {messages === null ? <div className="ai-chat-loading"><Loader2 size={16} className="spin" />正在载入对话…</div> : empty ? <div className="ai-chat-empty">还没有提问。点输入框右上方的「{quickAction?.label ?? '发送题目并解析'}」，或者直接问「这道题为什么选 B」「这个题库里哪些题考了索引」「帮我总结这章重点」。</div> : messages.map((m, i) => <div key={i} className={'ai-chat-message ' + (m.role === 'user' ? 'user' : 'assistant')}>
      {m.role !== 'user' && <span className="ai-chat-avatar" aria-label="AI">AI</span>}
      <div className="ai-chat-bubble"><RichText source="ai" text={m.content} /></div>
    </div>)}
    {sending && <div className="ai-chat-message assistant pending">
      <span className="ai-chat-avatar" aria-label="AI">AI</span>
      <div className="ai-chat-bubble"><p><Loader2 size={15} className="spin" />正在思考…</p></div>
    </div>}
  </div>
  <div className="ai-chat-footer">
    {quickAction && <div className="ai-chat-quick">
      {quickAction.disabled && <span className="ai-chat-quick-hint">{quickAction.hint}</span>}
      <button type="button" className="ai-chat-quick-button" disabled={sending || quickAction.disabled} onClick={() => send(quickAction.message)}>
        <Sparkles size={14} />
        {quickAction.label}
      </button>
    </div>}
    <div className="ai-chat-compose">
      <textarea value={draft} rows={2} maxLength={2000} placeholder="就当前题目或整个题库提问，Enter 发送，Shift+Enter 换行" disabled={sending} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void send();
          }
        }} />
      <button type="button" className="primary" disabled={sending || !draft.trim()} onClick={() => send()}>{sending ? <Loader2 size={16} className="spin" /> : <Send size={16} />}发送</button>
    </div>
  </div>
 </section>;
}
