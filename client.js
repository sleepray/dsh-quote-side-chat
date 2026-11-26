window.__ModuleLoader__.load({
  id: 'dsh-quote-side-chat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React

    const API = '/quote-chat/api/'

    /* ------------------------------------------------------------------ */
    /* helpers                                                             */
    /* ------------------------------------------------------------------ */

    async function call(method, payload) {
      try {
        const res = await fetch(`${API}${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
        })
        const body = await res.json()
        return body
      } catch (error) {
        return { ok: false, error: { code: 'network', message: String(error) } }
      }
    }

    function currentSessionId(ctx) {
      try {
        const bound = ctx.uiSession?.adapter?.current?.getSnapshot?.()?.key
        if (typeof bound === 'string' && bound !== '') return bound
      } catch {
        /* older line */
      }
      try {
        return ctx.sessions.list.getSnapshot().current
      } catch {
        return undefined
      }
    }

    function composeMessage(quotes, text) {
      const parts = []
      quotes.forEach((quote, index) => {
        const body = (quote.text ?? '').trim()
        if (body === '') return
        const reply = (quote.reply ?? '').trim()
        parts.push(`> [引用 ${index + 1}] ${body}`)
        if (reply !== '') parts.push(`↳ 回复：${reply}`)
        parts.push('')
      })
      const free = (text ?? '').trim()
      if (free !== '') parts.push(free)
      return parts.join('\n').trim()
    }

    function uid() {
      return `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
    }

    /* ------------------------------------------------------------------ */
    /* styles                                                              */
    /* ------------------------------------------------------------------ */

    const CSS = `
[data-qsc] { --qsc-accent: var(--dsw-alias-state-business-primary, #2b6bff); }
[data-qsc] .qsc-tray {
  margin: 0 0 8px; border: 1px solid var(--dsw-alias-border-l2, #e3e8f2);
  background: var(--dsw-alias-bg-layer-2, #fbfcff); border-radius: 14px; overflow: hidden;
}
[data-qsc] .qsc-head {
  display: flex; align-items: center; gap: 7px; padding: 8px 10px 6px;
  font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #8b929e);
}
[data-qsc] .qsc-head b { font-size: 12px; color: var(--dsw-alias-label-primary, #16181d); font-weight: 600; }
[data-qsc] .qsc-count {
  font-variant-numeric: tabular-nums; font-size: 11px; font-weight: 700;
  color: var(--qsc-accent); background: color-mix(in srgb, var(--qsc-accent) 12%, transparent);
  border-radius: 999px; padding: 1px 6px;
}
[data-qsc] .qsc-head-actions { margin-left: auto; display: flex; gap: 2px; }
[data-qsc] .qsc-icon {
  width: 22px; height: 22px; border: 0; background: transparent; border-radius: 6px; cursor: pointer;
  color: var(--dsw-alias-label-tertiary, #8b929e); display: inline-flex; align-items: center; justify-content: center;
}
[data-qsc] .qsc-icon:hover { background: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05)); }

[data-qsc] .qsc-item { padding: 8px 9px 9px 10px; border-top: 1px solid var(--dsw-alias-border-l1, #eef1f6); }
[data-qsc] .qsc-quote {
  display: flex; gap: 8px; align-items: flex-start;
  background: color-mix(in srgb, var(--qsc-accent) 6%, transparent);
  border-left: 3px solid color-mix(in srgb, var(--qsc-accent) 35%, transparent);
  border-radius: 0 8px 8px 0; padding: 6px 8px;
}
[data-qsc] .qsc-num {
  flex: none; width: 17px; height: 17px; border-radius: 5px; margin-top: 1px;
  background: color-mix(in srgb, var(--qsc-accent) 14%, transparent); color: var(--qsc-accent);
  font-size: 10px; font-weight: 700; display: flex; align-items: center; justify-content: center;
  font-variant-numeric: tabular-nums;
}
[data-qsc] .qsc-text {
  flex: 1 1 auto; min-width: 0; font-size: 12px; line-height: 1.55;
  color: var(--dsw-alias-label-primary, #39445a);
  display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden;
}
[data-qsc] .qsc-meta { font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b929e); margin-top: 2px; }
[data-qsc] .qsc-x {
  flex: none; border: 0; background: transparent; cursor: pointer; padding: 0 2px; line-height: 1;
  color: var(--dsw-alias-label-tertiary, #8b929e); font-size: 14px;
}
[data-qsc] .qsc-x:hover { color: var(--dsw-alias-state-error-primary, #b3261e); }

[data-qsc] .qsc-reply {
  margin: 6px 0 0 25px; width: calc(100% - 25px); box-sizing: border-box;
  border: 1px dashed var(--dsw-alias-border-l2, #d8dfeb); border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #fff); padding: 6px 8px; resize: none;
  font: inherit; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-primary, #23262d);
}
[data-qsc] .qsc-reply::placeholder { color: var(--dsw-alias-label-tertiary, #a2a9b5); }
[data-qsc] .qsc-reply:focus {
  outline: none; border-style: solid; border-color: var(--qsc-accent);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--qsc-accent) 14%, transparent);
}
[data-qsc] .qsc-foot {
  display: flex; align-items: center; gap: 8px; padding: 7px 10px;
  border-top: 1px dashed var(--dsw-alias-border-l1, #e6eaf2);
  font-size: 10.5px; color: var(--dsw-alias-label-tertiary, #8b929e);
}
[data-qsc] .qsc-send-hint { margin-left: auto; color: var(--qsc-accent); display: inline-flex; gap: 4px; align-items: center; }
[data-qsc] .qsc-send {
  border: 0; cursor: pointer; border-radius: 8px; padding: 4px 10px; font-size: 11.5px; font-weight: 600;
  background: var(--qsc-accent); color: #fff;
}
[data-qsc] .qsc-send:disabled { opacity: .45; cursor: default; }

[data-qsc] .qsc-toolbar {
  position: fixed; z-index: 60; transform: translate(-50%, -100%);
  display: flex; align-items: center; gap: 2px; padding: 4px;
  background: #1c1f26; border-radius: 10px; box-shadow: 0 10px 26px rgba(16,24,40,.28);
}
[data-qsc] .qsc-tb {
  border: 0; cursor: pointer; background: transparent; color: #d6dbe4;
  font-size: 12px; padding: 5px 9px; border-radius: 7px; white-space: nowrap;
}
[data-qsc] .qsc-tb:hover { background: #2a2f38; color: #fff; }
[data-qsc] .qsc-tb.primary { background: var(--qsc-accent); color: #fff; font-weight: 500; }
[data-qsc] .qsc-tb.primary:hover { filter: brightness(1.08); }

[data-qsc] .qsc-side {
  position: fixed; right: 16px; bottom: 88px; width: 360px; height: 58vh; z-index: 55;
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1, #fff); border: 1px solid var(--dsw-alias-border-l2, #e3e8f2);
  border-radius: 14px; box-shadow: 0 18px 48px rgba(16,24,40,.22);
}
[data-qsc] .qsc-side-head {
  display: flex; align-items: center; gap: 8px; padding: 9px 11px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, #eef1f6); font-size: 12.5px; font-weight: 600;
  color: var(--dsw-alias-label-primary, #16181d);
}
[data-qsc] .qsc-dot { width: 6px; height: 6px; border-radius: 50%; background: #9aa3b2; }
[data-qsc] .qsc-dot.on { background: var(--qsc-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--qsc-accent) 16%, transparent); }
[data-qsc] .qsc-side-body { flex: 1 1 auto; overflow: auto; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
[data-qsc] .qsc-msg { font-size: 12.5px; line-height: 1.6; color: var(--dsw-alias-label-primary, #23262d); white-space: pre-wrap; }
[data-qsc] .qsc-msg.me { align-self: flex-end; background: var(--dsw-alias-bg-layer-2, #eef1f6); border-radius: 10px 10px 3px 10px; padding: 6px 9px; max-width: 85%; }
[data-qsc] .qsc-msg.ai { align-self: stretch; }
[data-qsc] .qsc-msg.empty { color: var(--dsw-alias-label-tertiary, #8b929e); font-size: 12px; }
[data-qsc] .qsc-side-foot { border-top: 1px solid var(--dsw-alias-border-l1, #eef1f6); padding: 8px; display: flex; gap: 6px; }
[data-qsc] .qsc-side-input {
  flex: 1 1 auto; resize: none; border: 1px solid var(--dsw-alias-border-l2, #d8dfeb); border-radius: 9px;
  padding: 7px 9px; font: inherit; font-size: 12.5px; color: var(--dsw-alias-label-primary, #23262d);
  background: var(--dsw-alias-bg-layer-1, #fff); min-height: 34px; max-height: 120px;
}
[data-qsc] .qsc-side-input:focus { outline: none; border-color: var(--qsc-accent); }
[data-qsc] .qsc-bring {
  align-self: flex-start; border: 1px solid var(--dsw-alias-border-l2, #d8dfeb); background: transparent;
  color: var(--qsc-accent); border-radius: 6px; padding: 3px 8px; font-size: 11px; cursor: pointer;
}
`

    /* ------------------------------------------------------------------ */
    /* component                                                           */
    /* ------------------------------------------------------------------ */

    function QuoteDock(props) {
      const ctx = props.ctx
      const [quotes, setQuotes] = useState([])
      const [selection, setSelection] = useState(null)
      const [busy, setBusy] = useState(false)
      const [focusId, setFocusId] = useState(null)
      const [sideOpen, setSideOpen] = useState(false)
      const [sideChildId, setSideChildId] = useState(null)
      const [sideLog, setSideLog] = useState([])
      const [sideInput, setSideInput] = useState('')
      const [sideRunning, setSideRunning] = useState(false)
      const replyRefs = useRef(new Map())
      const toolbarRef = useRef(null)
      const [toolbarOffset, setToolbarOffset] = useState({ x: 0, y: 0 })

      /* ---- selection toolbar ---- */
      useEffect(() => {
        const compute = () => {
          const sel = window.getSelection()
          if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
            setSelection(null)
            return
          }
          const text = sel.toString().trim()
          if (text === '') {
            setSelection(null)
            return
          }
          const node = sel.anchorNode
          const element = node && node.nodeType === 1 ? node : node?.parentElement
          if (element && element.closest('input, textarea, [contenteditable="true"], [data-qsc]')) {
            setSelection(null)
            return
          }
          const rect = sel.getRangeAt(0).getBoundingClientRect()
          if (!rect || (rect.width === 0 && rect.height === 0)) {
            setSelection(null)
            return
          }
          setSelection({ text, x: rect.left + rect.width / 2, y: rect.top - 8 })
        }
        const onUp = () => window.setTimeout(compute, 0)
        document.addEventListener('mouseup', onUp)
        document.addEventListener('selectionchange', compute)
        return () => {
          document.removeEventListener('mouseup', onUp)
          document.removeEventListener('selectionchange', compute)
        }
      }, [])

      /**
       * A transformed (or filtered) ancestor turns `position: fixed` into a
       * containing block, so viewport coordinates drift. Measure the real
       * origin with a throwaway 0/0 placement and compensate. Layout effects
       * run before paint, so nothing flickers.
       */
      useLayoutEffect(() => {
        const node = toolbarRef.current
        if (node === null) return
        const saved = { left: node.style.left, top: node.style.top, transform: node.style.transform }
        node.style.transform = 'none'
        node.style.left = '0px'
        node.style.top = '0px'
        const rect = node.getBoundingClientRect()
        node.style.left = saved.left
        node.style.top = saved.top
        node.style.transform = saved.transform
        setToolbarOffset((current) =>
          Math.abs(current.x - rect.left) < 1 && Math.abs(current.y - rect.top) < 1
            ? current
            : { x: rect.left, y: rect.top },
        )
      }, [selection, toolbarOffset.x, toolbarOffset.y])

      const addQuote = useCallback((text) => {
        const value = (text ?? '').trim()
        if (value === '') return
        const id = uid()
        setQuotes((prev) => [...prev, { id, text: value, reply: '' }])
        setFocusId(id)
        setSelection(null)
        window.getSelection()?.removeAllRanges()
      }, [])

      useEffect(() => {
        if (focusId === null) return
        const node = replyRefs.current.get(focusId)
        if (node) {
          node.focus()
          node.scrollIntoView({ block: 'nearest' })
        }
        setFocusId(null)
      }, [focusId, quotes.length])

      const removeQuote = (id) => setQuotes((prev) => prev.filter((q) => q.id !== id))
      const patchReply = (id, reply) =>
        setQuotes((prev) => prev.map((q) => (q.id === id ? { ...q, reply } : q)))

      const canSend = quotes.length > 0

      /** The host composer draft, so the tray can send it together with the quotes. */
      const readDraft = useCallback(() => {
        const sessionId = currentSessionId(ctx)
        if (sessionId === undefined) return { sessionId, input: undefined, draft: '' }
        try {
          const scope = ctx.sessions.scope(sessionId)
          const input = scope === undefined ? undefined : ctx.conversation.input.for(scope)
          const draft = input === undefined ? '' : (input.state.getSnapshot().draft ?? '')
          return { sessionId, input, draft }
        } catch {
          return { sessionId, input: undefined, draft: '' }
        }
      }, [ctx])

      const send = useCallback(async () => {
        if (busy || !canSend) return
        const { sessionId, input, draft } = readDraft()
        if (sessionId === undefined) return
        const composed = composeMessage(quotes, draft)
        setBusy(true)
        const result = await call('send', { sessionId, quotes, text: draft })
        setBusy(false)
        if (result.ok && result.value?.delivered) {
          setQuotes([])
          try {
            input?.setDraft('')
          } catch {
            /* draft cleanup is best effort */
          }
          return
        }
        // Fallback: hand the composed text to the composer draft so it is not lost.
        try {
          if (input !== undefined) {
            input.setDraft(draft === '' ? composed : `${draft}\n\n${composed}`)
            setQuotes([])
          }
        } catch {
          /* leave the tray intact when neither path works */
        }
      }, [busy, canSend, quotes, readDraft])

      useEffect(() => {
        const onKey = (event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && canSend) {
            event.preventDefault()
            void send()
          }
          if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
            const text = window.getSelection()?.toString().trim() ?? ''
            if (text !== '') {
              event.preventDefault()
              addQuote(text)
            }
          }
        }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [addQuote, canSend, send])

      /* ---- side chat ---- */
      const askSide = useCallback(
        async (text) => {
          const value = (text ?? '').trim()
          if (value === '') return
          const parentSessionId = currentSessionId(ctx)
          if (parentSessionId === undefined) return
          setSideLog((prev) => [...prev, { role: 'me', text: value }])
          setSideOpen(true)
          if (sideChildId === null) {
            const result = await call('side.start', { parentSessionId, text: value })
            if (result.ok && result.value?.childId) setSideChildId(result.value.childId)
            return
          }
          await call('side.ask', { childId: sideChildId, text: value })
        },
        [ctx, sideChildId],
      )

      useEffect(() => {
        if (!sideOpen || sideChildId === null) return
        let alive = true
        const tick = async () => {
          const result = await call('side.state', { childId: sideChildId })
          if (!alive || !result.ok) return
          const { running, text } = result.value ?? {}
          setSideRunning(Boolean(running))
          if (typeof text === 'string' && text !== '') {
            setSideLog((prev) => {
              const next = prev.slice()
              const last = next[next.length - 1]
              if (last && last.role === 'ai' && last.text === text) return prev
              if (last && last.role === 'ai') {
                next[next.length - 1] = { role: 'ai', text }
              } else {
                next.push({ role: 'ai', text })
              }
              return next
            })
          }
        }
        void tick()
        const timer = window.setInterval(tick, 1200)
        return () => {
          alive = false
          window.clearInterval(timer)
        }
      }, [sideChildId, sideOpen])

      /* ---- render ---- */
      const lastAssistant = useMemo(() => {
        for (let i = sideLog.length - 1; i >= 0; i -= 1) {
          if (sideLog[i].role === 'ai') return sideLog[i].text
        }
        return ''
      }, [sideLog])

      const toolbar =
        selection === null
          ? null
          : h(
              'div',
              {
                className: 'qsc-toolbar',
                ref: toolbarRef,
                style: { left: selection.x - toolbarOffset.x, top: selection.y - toolbarOffset.y },
              },
              h(
                'button',
                { type: 'button', className: 'qsc-tb primary', onMouseDown: (e) => e.preventDefault(), onClick: () => addQuote(selection.text) },
                '引用到主对话 ⌘⇧C',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'qsc-tb',
                  onMouseDown: (e) => e.preventDefault(),
                  onClick: () => {
                    void askSide(selection.text)
                    setSelection(null)
                    window.getSelection()?.removeAllRanges()
                  },
                },
                '在侧聊里问',
              ),
            )

      const sidePanel = !sideOpen
        ? null
        : h(
            'div',
            { className: 'qsc-side' },
            h(
              'div',
              { className: 'qsc-side-head' },
              h('span', { className: sideRunning ? 'qsc-dot on' : 'qsc-dot' }),
              '边做边聊',
              h(
                'button',
                { type: 'button', className: 'qsc-icon', style: { marginLeft: 'auto' }, onClick: () => setSideOpen(false) },
                '×',
              ),
            ),
            h(
              'div',
              { className: 'qsc-side-body' },
              sideLog.length === 0
                ? h('div', { className: 'qsc-msg empty' }, '主对话在跑的时候，这里可以随便问，答案不会进主对话。')
                : sideLog.map((entry, index) =>
                    entry.role === 'me'
                      ? h('div', { key: `m${index}`, className: 'qsc-msg me' }, entry.text)
                      : h('div', { key: `a${index}`, className: 'qsc-msg ai' }, entry.text),
                  ),
              lastAssistant !== ''
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'qsc-bring',
                      onClick: () => {
                        addQuote(lastAssistant)
                        setSideOpen(false)
                      },
                    },
                    '引用到主对话',
                  )
                : null,
            ),
            h(
              'div',
              { className: 'qsc-side-foot' },
              h('textarea', {
                className: 'qsc-side-input',
                placeholder: '问点别的… ⌘↵ 发送',
                value: sideInput,
                onChange: (e) => setSideInput(e.target.value),
                onKeyDown: (e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    const value = sideInput
                    setSideInput('')
                    void askSide(value)
                  }
                },
              }),
            ),
          )

      return h(
        'div',
        { 'data-qsc': '' },
        h('style', null, CSS),
        toolbar,
        sidePanel,
        quotes.length === 0
          ? null
          : h(
              'div',
              { className: 'qsc-tray' },
              h(
                'div',
                { className: 'qsc-head' },
                h('b', null, '本次引用'),
                h('span', { className: 'qsc-count' }, String(quotes.length)),
                h('span', null, '每条可单独回复 · 一起发送'),
                h(
                  'span',
                  { className: 'qsc-head-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'qsc-icon',
                      title: '清空',
                      onClick: () => setQuotes([]),
                    },
                    '⌫',
                  ),
                ),
              ),
              quotes.map((quote, index) =>
                h(
                  'div',
                  { className: 'qsc-item', key: quote.id },
                  h(
                    'div',
                    { className: 'qsc-quote' },
                    h('span', { className: 'qsc-num' }, String(index + 1)),
                    h(
                      'div',
                      { style: { flex: '1 1 auto', minWidth: 0 } },
                      h('div', { className: 'qsc-text' }, quote.text),
                      h('div', { className: 'qsc-meta' }, quote.source ?? '选中文字'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'qsc-x',
                        title: '移除这条引用',
                        onClick: () => removeQuote(quote.id),
                      },
                      '×',
                    ),
                  ),
                  h('textarea', {
                    ref: (node) => {
                      if (node) replyRefs.current.set(quote.id, node)
                      else replyRefs.current.delete(quote.id)
                    },
                    className: 'qsc-reply',
                    rows: 1,
                    placeholder: '针对这段说点什么…（可留空，只作为上下文）',
                    value: quote.reply,
                    onChange: (e) => patchReply(quote.id, e.target.value),
                    onKeyDown: (e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault()
                        void send()
                      }
                      if (e.key === 'Tab' && !e.shiftKey) {
                        const next = quotes[index + 1]
                        if (next) {
                          e.preventDefault()
                          replyRefs.current.get(next.id)?.focus()
                        }
                      }
                    },
                  }),
                ),
              ),
              h(
                'div',
                { className: 'qsc-foot' },
                h('span', null, '⌘⇧C 继续添加'),
                h('span', null, 'Tab 下一条'),
                h(
                  'span',
                  { className: 'qsc-send-hint' },
                  `${quotes.length} 条引用将随消息发出`,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'qsc-send',
                    disabled: !canSend || busy,
                    onClick: () => void send(),
                  },
                  busy ? '发送中…' : '一起发送',
                ),
              ),
            ),
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            {
              name: 'conversation.composer.dock',
              id: 'quote-side-chat',
              order: 10,
              inject: () => ({ ctx }),
            },
            QuoteDock,
          ),
        )
      },
    }
  },
})
