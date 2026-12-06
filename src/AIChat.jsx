import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import RichText from './RichText';
import { Loader2, Quote, Send, Sparkles, Trash2, X } from 'lucide-react';
import { api } from './api';
import TextArea from './TextArea';

// One thread per question bank: the user keeps asking as they move between the
// bank's questions, and the server sends the bank's questions along as context.
//
// Laid out as a chat card: the thread scrolls, the box to type in stays pinned
// to the bottom, the student's messages sit on the right and the AI's on the
// left. Above the box, on the right, two shortcuts:
//   quote        — 「引用当前题目」: a chip above the box; the next message is
//                  sent as being about this question (quote.prefix).
//   quickAction  — 「解析当前题目」: sends a ready-made request right away.
//
// Scrolling: opening a thread shows its end. Sending a message brings that
// message to the top of the list and keeps it there when the reply arrives,
// so the reply is read from its beginning instead of from its last line.
// Right after sending there is nothing below the question but the "thinking"
// bubble, too little to scroll it up that far, so an empty spacer at the end
// of the list makes up the difference; it shrinks to nothing once the reply
// is long enough to fill the space itself.
const MAX_MESSAGE = 2000;
export default function AIChat({
  bankId,
  bankName,
  questionId,
  notify,
  quote,
  quickAction,
  attemptId,
  optionLabels
}) {
  const [messages, setMessages] = useState(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [quoted, setQuoted] = useState(false);
  const [spacer, setSpacer] = useState(0);
  const listRef = useRef(null);
  const inputRef = useRef(null);
  // 'end' to show the end of the thread, a message index to bring that message
  // to the top, null to leave the scroll position alone.
  const anchor = useRef(null);
  useEffect(() => {
    if (!bankId) return undefined;
    let live = true;
    setMessages(null);
    api('/ai/chat/' + bankId).then(data => {
      if (!live) return;
      anchor.current = 'end';
      setMessages(data.messages);
    }).catch(() => {
      if (live) setMessages([]);
    });
    return () => {
      live = false;
    };
  }, [bankId]);
  // A quote belongs to the question it was taken from.
  useEffect(() => setQuoted(false), [questionId]);
  useLayoutEffect(() => {
    const list = listRef.current;
    const target = anchor.current;
    if (!list || target === null || !messages) return;
    if (target === 'end') {
      if (spacer) {
        setSpacer(0);
        return;
      }
      list.scrollTop = list.scrollHeight;
      anchor.current = null;
      return;
    }
    const element = list.querySelector(`[data-index="${target}"]`);
    if (!element) return;
    const style = getComputedStyle(list);
    const padding = parseFloat(style.paddingTop) || 0;
    const rowGap = parseFloat(style.rowGap) || 0;
    // Where the message sits in the scrolled content, and how much content
    // there would be without the spacer (which also brings one row gap).
    const top = element.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
    const content = list.scrollHeight - (spacer ? spacer + rowGap : 0);
    const missing = top - padding + list.clientHeight - content;
    const wanted = missing > rowGap ? Math.ceil(missing - rowGap) : 0;
    if (Math.abs(wanted - spacer) > 1) {
      setSpacer(wanted);
      return;
    }
    list.scrollTop = top - padding;
  }, [messages, sending, spacer]);
  if (!bankId) return null;
  async function send(preset) {
    const typed = preset === undefined;
    const text = (typed ? draft : preset).trim();
    if (!text || sending) return;
    const message = typed && quoted && quote ? quote.prefix + text : text;
    // The server takes at most MAX_MESSAGE characters, quote included.
    if (message.length > MAX_MESSAGE) {
      notify(`加上引用后超过 ${MAX_MESSAGE} 字，请删减一些，或取消引用。`, 'error');
      return;
    }
    setSending(true);
    // Show the question straight away and bring it to the top of the list;
    // the server returns the whole thread.
    const index = messages?.length ?? 0;
    anchor.current = index;
    setMessages(current => [...(current ?? []), {
      role: 'user',
      content: message,
      pending: true
    }]);
    if (typed) {
      setDraft('');
      setQuoted(false);
    }
    try {
      const data = await api('/ai/chat', {
        method: 'POST',
        body: {
          bankId,
          questionId: questionId ?? null,
          message,
          // The answer on screen, so the AI talks about what the user sees.
          ...(attemptId ? {
            attemptId
          } : {}),
          // The letters on screen, so 「我选的 B」 means the same option to the AI.
          ...(optionLabels ? {
            optionLabels
          } : {})
        }
      });
      // Keep the question at the top while the reply appears under it.
      const last = data.messages.map(m => m.role).lastIndexOf('user');
      anchor.current = last >= 0 ? last : null;
      setMessages(data.messages);
    } catch (error) {
      // Back to the end of the thread: this also drops the spacer that made
      // room for the message that was never sent.
      anchor.current = 'end';
      setMessages(current => (current ?? []).filter(m => !m.pending));
      if (typed) {
        setDraft(text);
        if (message !== text) setQuoted(true);
      }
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
      anchor.current = null;
      setSpacer(0);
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
    {messages === null ? <div className="ai-chat-loading"><Loader2 size={16} className="spin" />正在载入对话…</div> : empty ? <div className="ai-chat-empty">还没有提问。点输入框右上方的「{quote ? '引用当前题目' : quickAction?.label ?? '解析当前题目'}」，或者直接问「这道题为什么选 B」「这个题库里哪些题考了索引」「帮我总结这章重点」。</div> : messages.map((m, i) => <div key={i} data-index={i} className={'ai-chat-message ' + (m.role === 'user' ? 'user' : 'assistant')}>
      {m.role !== 'user' && <span className="ai-chat-avatar" aria-label="AI">AI</span>}
      <div className="ai-chat-bubble"><RichText source="ai" text={m.content} /></div>
    </div>)}
    {sending && <div className="ai-chat-message assistant pending">
      <span className="ai-chat-avatar" aria-label="AI">AI</span>
      <div className="ai-chat-bubble"><p><Loader2 size={15} className="spin" />正在思考…</p></div>
    </div>}
    {spacer > 0 && <div className="ai-chat-spacer" aria-hidden="true" style={{
        height: spacer
      }} />}
  </div>
  <div className="ai-chat-footer">
    {(quote || quickAction) && <div className="ai-chat-quick">
      {quickAction?.disabled && <span className="ai-chat-quick-hint">{quickAction.hint}</span>}
      <div className="ai-chat-quick-buttons">
        {quote && <button type="button" className="ai-chat-quick-button" aria-pressed={quoted} disabled={sending} onClick={() => {
            setQuoted(on => !on);
            inputRef.current?.focus();
          }}>
          <Quote size={14} />
          引用当前题目
        </button>}
        {quickAction && <button type="button" className="ai-chat-quick-button" disabled={sending || quickAction.disabled} title={quickAction.disabled ? quickAction.hint : undefined} onClick={() => send(quickAction.message)}>
          <Sparkles size={14} />
          {quickAction.label}
        </button>}
      </div>
    </div>}
    {quoted && quote && <div className="ai-chat-quote">
      <Quote size={13} aria-hidden="true" />
      <span className="ai-chat-quote-text">引用：{quote.label}</span>
      <button type="button" className="ai-chat-quote-remove" aria-label="取消引用" disabled={sending} onClick={() => {
          setQuoted(false);
          // The chip (and this button) goes away: keep the keyboard in the box.
          inputRef.current?.focus();
        }}>
        <X size={14} />
      </button>
    </div>}
    <div className="ai-chat-compose">
      <TextArea ref={inputRef} value={draft} rows={2} maxLength={quoted && quote ? MAX_MESSAGE - quote.prefix.length : MAX_MESSAGE} placeholder={quoted ? '就引用的这道题提问，Enter 发送，Shift+Enter 换行' : '就当前题目或整个题库提问，Enter 发送，Shift+Enter 换行'} disabled={sending} onChange={e => setDraft(e.target.value)} onKeyDown={e => {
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
