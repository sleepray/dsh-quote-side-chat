/**
 * dsh-quote-side-chat —— 浏览器侧。
 *
 * 挂载点（全部走宿主公开的扩展席位，不读写宿主私有 DOM 结构）：
 *   - conversation.input.dock               引用托盘，位于输入框卡片上方
 *   - conversation.input.right              输入框工具行里的「引用 N · 回复 M」胶囊
 *   - conversation.chat.text-interaction    选区工具条（宿主负责定位与收起）
 *   - conversation.user.text.node           已发送消息里成对渲染「引用 + 回复」
 *   - sidebar.right.pane.tab                右侧栏「边做边聊」标签页
 *
 * 发送：托盘内容 + 输入框草稿拼成一条文本，经宿主输入框自己的 setDraft + submit 发出，
 * 模型、权限、运行中排队都沿用宿主行为。
 */
window.__ModuleLoader__.load({
  id: 'dsh-quote-side-chat',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } = React

    /** 宿主聊天正文用的 Markdown 组件；拿不到时侧聊回答退回纯文本。 */
    let MarkdownText = null
    try {
      MarkdownText = require('@deepseek-ai/dsh-client-ui-primitives')?.MarkdownText ?? null
    } catch {
      MarkdownText = null
    }

    const PACKAGE = 'dsh-quote-side-chat'
    const NS = 'quoteSideChat'
    const INTERACTION_ID = 'dsh-quote-side-chat'
    const TAB_ID = 'dsh-quote-side-chat/side'
    const TAB_KIND = 'dsh-quote-side-chat.side'
    const TEXT_RULE_ID = 'qscQuote'
    const API = 'api/quote-chat'
    const STORAGE_PREFIX = 'dsh-qsc:v2:'
    const MAX_QUOTES = 20
    const MAX_CHARS = 32000
    const LONG_SELECTION = 2000
    /** 回答中时的轮询间隔；同时用来拉边生成边显示的增量文字。 */
    const POLL_MS = 500
    const PENDING_TIMEOUT_MS = 20000

    /* ------------------------------------------------------------------ */
    /* 文案                                                                */
    /* ------------------------------------------------------------------ */

    const zh = {
      tb_count: '已引用 {n} 条',
      tb_quote: '引用到主对话',
      tb_ask: '在侧聊里问',
      tb_copy: '复制',
      tray_title: '本次引用',
      tray_sub: '每条可单独回复 · 一起发送',
      tray_subCollapsed: '{n} 条有回复',
      tray_collapse: '折叠',
      tray_expand: '展开',
      tray_more: '还有 {n} 条 · 展开',
      tray_clear: '清空',
      tray_remove: '移除这条引用（连同回复）',
      tray_reply: '回复',
      tray_placeholder: '针对这段说点什么…（可留空，只作为上下文）',
      tray_hintAdd: '⌘⇧C 继续添加',
      tray_hintTab: 'Tab 跳到下一条回复框',
      tray_hintSend: '⌘↵ / Enter 一起发出',
      tray_send: '{q} 条引用 + {r} 条回复将一起发出',
      tray_sendNoReply: '{q} 条引用将一起发出',
      tray_sending: '正在发送…',
      tray_busy: '输入框正忙，稍后再发',
      tray_overLimit: '已超过建议上限（{max} 条 / 32k 字），仍可发送，但模型可能抓不住重点',
      tray_attach: '图片已加到这条引用，发送时随消息一起发出',
      tray_attachFail: '图片没加上：{reason}',
      tray_attachBtn: '添加图片',
      tray_longSel: '这段选区有 {n} 字，超过 2000 字，建议只引关键部分',
      tray_locateFail: '没在当前对话里找到原文',
      src_para: '第 {n} 段',
      src_main: '主对话',
      src_side: '侧聊 · {time}',
      src_chars: '{n} 字',
      chip_label: '引用 {q} · 回复 {r}',
      chip_title: '本次引用托盘',
      msg_quote: '引用 {n}',
      msg_locate: '点击跳回原文',
      side_title: '边做边聊',
      side_mainRunning: '主对话运行中',
      side_mainIdle: '主对话空闲',
      side_desc: '独立会话，不打断主对话；结论可带回主对话',
      side_banner: '主对话正在执行 · 侧聊随手问随手答',
      side_you: '你',
      side_label: '侧聊',
      side_ask: '问',
      side_answered: '已回复',
      side_answering: '回答中',
      side_phaseForking: '正在从主对话分叉侧聊…（对话越长越久）',
      side_phaseSending: '正在发送…',
      side_phaseThinking: '模型正在阅读主对话…',
      side_phaseReasoning: '模型正在思考…（已思考 {n} 字）',
      side_elapsed: '{n} 秒',
      side_preparing: '准备中',
      side_modelLoading: '正在读取模型列表…',
      side_failed: '失败',
      side_noAnswer: '没有回答',
      side_summary: '摘要后带回',
      side_bring: '直接带回',
      side_copy: '复制',
      side_statTotal: '用时 {n}',
      side_statFirst: '首字 {n}',
      side_statCache: '缓存命中 {n}',
      side_statTitle: '用时：从发出提问到回答结束；首字：从发出提问到模型开始输出（含思考）；缓存命中：这次第一个请求里，提示词有多少比例直接读了缓存。命中率低通常就是等得久的原因。',
      side_copied: '已复制',
      side_retry: '重试',
      side_pendingTitle: '待发送',
      side_pendingSub: '不会进入主对话',
      side_canContinue: '可继续',
      side_placeholder: '问点别的…',
      side_lookup: '需要时从工作区 / 主会话查信息',
      side_lookupHint: '打开后侧聊可只读查看工作区文件与主会话，会慢一点、贵一点',
      side_send: '发送（Enter）',
      side_stop: '停止',
      side_footer: '侧聊 {n} 条 · {state}',
      side_reset: '新开侧聊',
      side_empty: '主对话在跑的时候，这里可以随便问，答案不会进主对话；想用就「带回」到引用托盘。',
      side_context: '针对主对话里的这段',
      side_removeContext: '移除这段',
      side_summaryPrompt: '请把下面这段压缩成 1–3 句要点，方便引用回主对话。只输出要点本身：',
      side_summarizing: '正在摘要，完成后自动带回引用托盘…',
      side_brought: '已带回引用托盘',
      side_hostStale: '插件的 host 侧还是旧版本（侧聊不会继承主对话）。请重启 DeepSeek Harness，刷新窗口只更新浏览器侧',
      side_reforked: '以下从主对话的最新内容重新分叉',
      side_modelFollow: '跟随主对话',
      side_modelFollowNamed: '跟随主对话（{name}）',
      side_effort: '推理',
      side_effortDefault: '默认',
      side_modelTitle: '侧聊用的模型，不影响主对话和全局默认。换成和主对话不同的模型或推理等级后，用不上主对话的提示缓存，长对话的第一问会明显变慢',
    }

    const en = {
      tb_count: '{n} quoted',
      tb_quote: 'Quote to main chat',
      tb_ask: 'Ask in side chat',
      tb_copy: 'Copy',
      tray_title: 'Quotes',
      tray_sub: 'Reply to each · send together',
      tray_subCollapsed: '{n} with replies',
      tray_collapse: 'Collapse',
      tray_expand: 'Expand',
      tray_more: '{n} more · expand',
      tray_clear: 'Clear',
      tray_remove: 'Remove this quote and its reply',
      tray_reply: 'Reply',
      tray_placeholder: 'Say something about this part… (optional, context only)',
      tray_hintAdd: '⌘⇧C add more',
      tray_hintTab: 'Tab next reply',
      tray_hintSend: '⌘↵ / Enter send all',
      tray_send: '{q} quotes + {r} replies go out together',
      tray_sendNoReply: '{q} quotes go out together',
      tray_sending: 'Sending…',
      tray_busy: 'The composer is busy, try again shortly',
      tray_overLimit: 'Over the suggested limit ({max} quotes / 32k chars). You can still send.',
      tray_attach: 'Image attached to this quote; it goes out with the message',
      tray_attachFail: 'Could not add the image: {reason}',
      tray_attachBtn: 'Add image',
      tray_longSel: 'This selection has {n} characters (over 2000). Consider quoting only the key part.',
      tray_locateFail: 'Could not find the original text in this conversation',
      src_para: 'Para {n}',
      src_main: 'Main chat',
      src_side: 'Side chat · {time}',
      src_chars: '{n} chars',
      chip_label: 'Quotes {q} · Replies {r}',
      chip_title: 'Quote tray',
      msg_quote: 'Quote {n}',
      msg_locate: 'Jump to the original text',
      side_title: 'Side chat',
      side_mainRunning: 'Main turn running',
      side_mainIdle: 'Main chat idle',
      side_desc: 'Separate session; never interrupts the main chat. Bring answers back as quotes.',
      side_banner: 'Main chat is working · ask here meanwhile',
      side_you: 'You',
      side_label: 'Side chat',
      side_ask: 'Q',
      side_answered: 'Answered',
      side_answering: 'Answering',
      side_phaseForking: 'Forking the main chat… (longer chats take longer)',
      side_phaseSending: 'Sending…',
      side_phaseThinking: 'The model is reading the main chat…',
      side_phaseReasoning: 'The model is thinking… ({n} chars so far)',
      side_elapsed: '{n}s',
      side_preparing: 'Preparing',
      side_modelLoading: 'Loading models…',
      side_failed: 'Failed',
      side_noAnswer: 'No answer',
      side_summary: 'Summarize & bring back',
      side_bring: 'Bring back',
      side_copy: 'Copy',
      side_statTotal: '{n} total',
      side_statFirst: 'first output {n}',
      side_statCache: 'cache hit {n}',
      side_statTitle: 'Total: from sending the question to the end of the answer. First output: until the model started producing output (including reasoning). Cache hit: the share of the first request\'s prompt served from the prompt cache; a low rate usually explains a long wait.',
      side_copied: 'Copied',
      side_retry: 'Retry',
      side_pendingTitle: 'Draft',
      side_pendingSub: 'stays out of the main chat',
      side_canContinue: 'Ready',
      side_placeholder: 'Ask something else…',
      side_lookup: 'Look up workspace / main session when needed',
      side_lookupHint: 'Lets the side chat read workspace files and the main session, read-only. Slower and costlier.',
      side_send: 'Send (Enter)',
      side_stop: 'Stop',
      side_footer: '{n} side messages · {state}',
      side_reset: 'New side chat',
      side_empty: 'Ask anything here while the main turn runs. Answers stay out of the main chat until you bring them back.',
      side_context: 'About this part of the main chat',
      side_removeContext: 'Remove',
      side_summaryPrompt: 'Compress the following into 1–3 key points to quote back into the main chat. Output only the points:',
      side_summarizing: 'Summarizing; it will land in the quote tray when done…',
      side_brought: 'Added to the quote tray',
      side_hostStale: 'The plugin host half is outdated (side chat will not inherit the main chat). Restart DeepSeek Harness; reloading the window only updates the browser half.',
      side_reforked: 'Re-forked from the latest main chat below',
      side_modelFollow: 'Follow main chat',
      side_modelFollowNamed: 'Follow main chat ({name})',
      side_effort: 'Reasoning',
      side_effortDefault: 'Default',
      side_modelTitle: 'Model for the side chat only; the main chat and global default stay unchanged. A model or reasoning level different from the main chat cannot reuse its prompt cache, so the first question in a long chat gets much slower',
    }

    function format(template, params) {
      if (params === undefined) return template
      return template.replace(/\{(\w+)\}/g, (_, name) => (params[name] === undefined ? '' : String(params[name])))
    }

    /** apply() 里换成宿主 locale；未绑定或缺词时回落内置中文。 */
    let tr = (key, params) => format(zh[key] ?? key, params)
    let pluginCtx = null

    /** apply() 时保存的宿主服务，供组件里打开侧栏使用。 */
    const host = { sidebarRight: undefined }

    /* ------------------------------------------------------------------ */
    /* 工具函数                                                            */
    /* ------------------------------------------------------------------ */

    async function call(op, payload) {
      try {
        const res = await fetch(API, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ ...(payload ?? {}), op }),
        })
        const text = await res.text()
        try {
          return JSON.parse(text)
        } catch {
          return { ok: false, error: { code: `http-${res.status}`, message: text.slice(0, 200) || `HTTP ${res.status}` } }
        }
      } catch (error) {
        return { ok: false, error: { code: 'network', message: String(error) } }
      }
    }

    function uid() {
      return `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
    }

    function charCount(text) {
      return Array.from(String(text ?? '').replace(/\s+/g, '')).length
    }

    function clock(time) {
      const d = new Date(time ?? Date.now())
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
    }

    function hasText(value) {
      return String(value ?? '').trim() !== ''
    }

    /** 引用来源的短标签，同时用于托盘元信息与消息里的「[引用 N · 来源]」。 */
    function sourceLabel(source) {
      if (!source) return ''
      if (source.kind === 'side') return tr('src_side', { time: clock(source.time) })
      if (typeof source.paragraph === 'number') return tr('src_para', { n: source.paragraph })
      return ''
    }

    /**
     * 拼出最终发送的文本。
     * 每条引用：「> [引用 N · 来源] 原文」逐行加 > 前缀；有回复时紧跟「↳ 回复：…」，续行用「↳ 」。
     * 回复为空的那条只作为上下文。最后附上输入框里的整体要求。
     */
    function composeMessage(quotes, text) {
      const blocks = []
      let n = 0
      for (const quote of quotes) {
        const body = String(quote.text ?? '').trim()
        if (body === '') continue
        n += 1
        const label = sourceLabel(quote.source)
        const lines = body.split('\n')
        const out = [`> [引用 ${n}${label === '' ? '' : ` · ${label}`}] ${lines[0]}`]
        for (const line of lines.slice(1)) out.push(line.trim() === '' ? '>' : `> ${line}`)
        const reply = String(quote.reply ?? '').trim()
        if (reply !== '') {
          const replyLines = reply.split('\n')
          out.push(`↳ 回复：${replyLines[0]}`)
          for (const line of replyLines.slice(1)) out.push(`↳ ${line}`)
        }
        blocks.push(out.join('\n'))
      }
      const free = String(text ?? '').trim()
      if (free !== '') blocks.push(free)
      return blocks.join('\n\n')
    }

    /**
     * 从 from 起找下一条引用块，供 user-text 规则使用。
     * 本插件格式「> [引用 N · 来源] … / ↳ 回复」拆出序号、来源与回复；
     * 普通 Markdown 引用（宿主 message-quotes 被关掉后留下的旧消息）按无序号引用块显示。
     */
    const QUOTE_HEAD = /^> \[引用 (\d+)((?: · [^\]\n]*)?)\] ?/u
    const QUOTE_LINE = /^>(?: |$)/gmu
    function matchQuoteBlock(text, from) {
      QUOTE_LINE.lastIndex = from
      const found = QUOTE_LINE.exec(text)
      if (found === null) return undefined
      const lineEnd0 = text.indexOf('\n', found.index)
      const firstLine = text.slice(found.index, lineEnd0 === -1 ? text.length : lineEnd0)
      const head = QUOTE_HEAD.exec(firstLine) ?? Object.assign([''], { index: found.index, plain: true })
      head.index = found.index
      if (head.plain) head[0] = firstLine.startsWith('> ') ? '> ' : '>'
      const start = head.index
      let cursor = start
      const quoteLines = []
      const replyLines = []
      let first = true
      while (cursor < text.length) {
        const lineEnd = text.indexOf('\n', cursor)
        const end = lineEnd === -1 ? text.length : lineEnd
        const line = text.slice(cursor, end)
        if (first) {
          quoteLines.push(line.slice(head[0].length))
          first = false
        } else if (replyLines.length === 0 && (line === '>' || line.startsWith('> ')) && !/^> \[引用 \d+/u.test(line)) {
          quoteLines.push(line === '>' ? '' : line.slice(2))
        } else if (!head.plain && line.startsWith('↳ ')) {
          replyLines.push(replyLines.length === 0 ? line.replace(/^↳ (回复：)?/u, '') : line.slice(2))
        } else {
          break
        }
        cursor = lineEnd === -1 ? text.length : lineEnd + 1
      }
      // 块以块级元素展示，自带间距；把紧跟的空行一并吞掉，避免 pre-wrap 下再多出空白行。
      let stop = cursor
      while (stop < text.length && text[stop] === '\n') stop += 1
      return {
        id: TEXT_RULE_ID,
        start,
        end: stop,
        data: {
          index: head.plain ? 0 : Number(head[1]),
          label: head.plain ? '' : head[2].replace(/^ · /u, ''),
          quote: quoteLines.join('\n'),
          reply: replyLines.join('\n'),
        },
      }
    }

    const BLOCK_SELECTOR = 'p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th'

    /** 在当前对话正文里找到原文，滚过去并闪一下。 */
    function locateOriginal(text) {
      const probe = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 24)
      if (probe === '') return false
      for (const node of document.querySelectorAll('[data-text-interaction-source]')) {
        if (!node.textContent.replace(/\s+/g, ' ').includes(probe)) continue
        let target = node
        for (const block of node.querySelectorAll(BLOCK_SELECTOR)) {
          if (block.textContent.replace(/\s+/g, ' ').includes(probe)) {
            target = block
            break
          }
        }
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
        target.classList.remove('qsc-flash')
        void target.offsetWidth
        target.classList.add('qsc-flash')
        window.setTimeout(() => target.classList.remove('qsc-flash'), 1600)
        return true
      }
      return false
    }

    /** 读当前选区所在段落序号（相对它所在的那条消息）。 */
    function describeSelection() {
      try {
        const sel = window.getSelection()
        if (!sel || sel.rangeCount === 0) return {}
        const node = sel.getRangeAt(0).startContainer
        const element = node.nodeType === 1 ? node : node.parentElement
        const source = element?.closest('[data-text-interaction-source]')
        const block = element?.closest(BLOCK_SELECTOR)
        if (!source || !block || !source.contains(block)) return {}
        const index = Array.from(source.querySelectorAll(BLOCK_SELECTOR)).indexOf(block)
        return index >= 0 ? { paragraph: index + 1 } : {}
      } catch {
        return {}
      }
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        return false
      }
    }

    function findComposerCard(from) {
      for (let node = from; node; node = node.parentElement) {
        const card = node.querySelector?.('[data-composer-card]')
        if (card) return card
      }
      return null
    }

    /* ------------------------------------------------------------------ */
    /* 按会话隔离的状态（内存 + sessionStorage）                            */
    /* ------------------------------------------------------------------ */

    const states = new Map()
    const listeners = new Map()

    function emptySide() {
      return {
        childId: null,
        lookup: false,
        draft: '',
        context: null,
        exchanges: [],
        previous: [],
        history: [],
        model: null,
        effort: '',
        preparing: null,
        live: null,
        pending: [],
        running: false,
        notice: null,
        autoBring: null,
      }
    }

    function emptyState() {
      return { quotes: [], collapsed: false, notice: null, focusId: null, side: emptySide() }
    }

    function loadState(sessionId) {
      const base = emptyState()
      try {
        const raw = window.sessionStorage.getItem(STORAGE_PREFIX + sessionId)
        if (!raw) return base
        const saved = JSON.parse(raw)
        return {
          ...base,
          quotes: Array.isArray(saved.quotes) ? saved.quotes.filter((q) => q && typeof q.text === 'string') : [],
          collapsed: saved.collapsed === true,
          side: {
            ...base.side,
            childId: typeof saved.childId === 'string' ? saved.childId : null,
            lookup: saved.lookup === true,
            draft: typeof saved.sideDraft === 'string' ? saved.sideDraft : '',
            previous: Array.isArray(saved.previous) ? saved.previous.filter((id) => typeof id === 'string') : [],
            model: saved.model && typeof saved.model.provider === 'string' && typeof saved.model.model === 'string'
              ? { provider: saved.model.provider, model: saved.model.model }
              : null,
            effort: typeof saved.effort === 'string' ? saved.effort : '',
          },
        }
      } catch {
        return base
      }
    }

    function persist(sessionId, state) {
      try {
        window.sessionStorage.setItem(STORAGE_PREFIX + sessionId, JSON.stringify({
          quotes: state.quotes,
          collapsed: state.collapsed,
          childId: state.side.childId,
          lookup: state.side.lookup,
          sideDraft: state.side.draft,
          previous: state.side.previous,
          model: state.side.model,
          effort: state.side.effort,
        }))
      } catch {
        /* 存储不可用时只保留内存状态 */
      }
    }

    function getState(sessionId) {
      let state = states.get(sessionId)
      if (state === undefined) {
        state = loadState(sessionId)
        states.set(sessionId, state)
      }
      return state
    }

    /** updater 必须是纯函数：不要在里面再调 setState。 */
    function setState(sessionId, updater) {
      const prev = getState(sessionId)
      const next = updater(prev)
      if (next === prev) return
      states.set(sessionId, next)
      persist(sessionId, next)
      for (const listener of [...(listeners.get(sessionId) ?? [])]) listener()
    }

    function patchSide(sessionId, patch) {
      setState(sessionId, (s) => ({ ...s, side: { ...s.side, ...(typeof patch === 'function' ? patch(s.side) : patch) } }))
    }

    function subscribe(sessionId, listener) {
      let set = listeners.get(sessionId)
      if (set === undefined) {
        set = new Set()
        listeners.set(sessionId, set)
      }
      set.add(listener)
      return () => set.delete(listener)
    }

    function useSessionState(sessionId) {
      const sub = useCallback((listener) => subscribe(sessionId, listener), [sessionId])
      const snap = useCallback(() => getState(sessionId), [sessionId])
      return useSyncExternalStore(sub, snap)
    }

    /* ------------------------------------------------------------------ */
    /* 动作                                                                */
    /* ------------------------------------------------------------------ */

    function addQuote(sessionId, text, source) {
      const value = String(text ?? '').trim()
      if (value === '') return
      const id = uid()
      const chars = charCount(value)
      setState(sessionId, (s) => ({
        ...s,
        collapsed: false,
        focusId: id,
        notice: chars > LONG_SELECTION ? tr('tray_longSel', { n: chars }) : null,
        quotes: [...s.quotes, { id, text: value, reply: '', source: source ?? { kind: 'main' }, chars }],
      }))
    }

    function openSideTab(sessionId) {
      try {
        host.sidebarRight?.openTabIn(sessionId, TAB_KIND)
      } catch {
        /* 右侧栏不可用时状态仍保留 */
      }
    }

    function askInSide(sessionId, selection) {
      patchSide(sessionId, { context: hasText(selection) ? String(selection).trim() : null })
      prepareSide(sessionId)
      openSideTab(sessionId)
      window.setTimeout(() => {
        document.querySelector(`[data-qsc-side-input="${CSS.escape(sessionId)}"]`)?.focus()
      }, 150)
    }

    /**
     * 在侧聊里问一句。
     * @param {string} sessionId 主对话会话 id
     * @param {string} question 发给侧聊的完整问题（已含引用上下文）
     * @param {{ kind?: 'summary', autoBring?: boolean }} [options]
     */
    async function sendSide(sessionId, question, options = {}) {
      const text = String(question ?? '').trim()
      if (text === '') return
      const before = getState(sessionId).side
      const base = before.exchanges.length + before.pending.length
      const pendingId = uid()
      const summary = options.kind === 'summary'
      patchSide(sessionId, (side) => ({
        running: true,
        notice: options.autoBring ? tr('side_summarizing') : null,
        autoBring: options.autoBring ? { index: base, source: { kind: 'side', time: Date.now() } } : side.autoBring,
        pending: [...side.pending, {
          id: pendingId, question: text, base, time: Date.now(), summary, failed: null, kind: options.kind,
          phase: side.childId === null ? 'forking' : 'sending',
        }],
      }))
      // 预分叉还没完成就先等它，避免同时分叉两次
      const preparing = getState(sessionId).side.preparing
      if (preparing) await preparing.promise.catch(() => {})
      const { lookup, model, effort } = getState(sessionId).side
      const oldChild = getState(sessionId).side.childId
      const body = { parentSessionId: sessionId, text, lookup, kind: options.kind, model: model ?? undefined, effort: effort || undefined }
      let result
      if (oldChild === null) {
        result = await call('side.start', body)
      } else {
        result = await call('side.ask', { ...body, childId: oldChild })
        // 宿主重启后侧聊会话不在内存里：重新分叉，旧会话的问答仍从磁盘读出来显示在上面
        if (!result.ok && result.error?.message === 'side-session-gone') result = await call('side.start', body)
      }
      if (result.ok) {
        const childId = result.value?.childId ?? oldChild
        const stale = !(result.value?.features ?? []).includes('fork')
        if (oldChild !== null && childId !== oldChild) archiveCurrent(sessionId, oldChild, childId)
        patchSide(sessionId, (side) => ({
          childId,
          notice: stale ? tr('side_hostStale') : side.notice,
          pending: side.pending.map((p) => (p.id === pendingId ? { ...p, phase: 'thinking' } : p)),
        }))
        return
      }
      patchSide(sessionId, (side) => ({
        running: side.pending.some((p) => p.id !== pendingId && p.failed === null),
        autoBring: null,
        notice: null,
        pending: side.pending.map((p) => (p.id === pendingId ? { ...p, failed: result.error?.message ?? 'error' } : p)),
      }))
    }

    /**
     * 后台预分叉：用户点进侧聊输入框时就先分叉，打字的同时分叉也在进行。
     * 只在还没有侧聊会话时做；已有会话是否过期由 side.ask 判断。
     */
    function prepareSide(sessionId) {
      const side = getState(sessionId).side
      if (side.childId !== null || side.preparing !== null) return
      const promise = call('side.prepare', { parentSessionId: sessionId }).then((result) => {
        const childId = result.ok ? result.value?.childId : null
        patchSide(sessionId, (s) => ({ preparing: null, childId: s.childId ?? childId ?? null }))
      })
      patchSide(sessionId, { preparing: { promise } })
    }

    /** 换成新的分叉会话：当前问答挪进历史段，进行中的提问按新会话重新编号。 */
    function archiveCurrent(sessionId, oldChild, newChild) {
      patchSide(sessionId, (side) => {
        const shift = side.exchanges.length
        return {
          childId: newChild,
          previous: [...side.previous.filter((id) => id !== oldChild), oldChild],
          history: [...side.history.filter((seg) => seg.childId !== oldChild), { childId: oldChild, exchanges: side.exchanges }],
          exchanges: [],
          pending: side.pending.map((p) => ({ ...p, base: Math.max(0, p.base - shift) })),
          autoBring: side.autoBring ? { ...side.autoBring, index: Math.max(0, side.autoBring.index - shift) } : null,
        }
      })
    }

    /** 刷新后把之前分叉会话里的问答各读一次（只读，不轮询）。 */
    async function loadHistory(sessionId) {
      const side = getState(sessionId).side
      const missing = side.previous.filter((id) => !side.history.some((seg) => seg.childId === id))
      if (missing.length === 0) return
      const loaded = []
      for (const childId of missing) {
        const result = await call('side.state', { childId })
        loaded.push({ childId, exchanges: result.ok && Array.isArray(result.value?.exchanges) ? result.value.exchanges : [] })
      }
      patchSide(sessionId, (s) => {
        const all = [...s.history, ...loaded.filter((seg) => !s.history.some((x) => x.childId === seg.childId))]
        return { history: s.previous.map((id) => all.find((seg) => seg.childId === id)).filter(Boolean) }
      })
    }

    /** 模型目录全局只拉一次；主对话当前模型按会话拉。 */
    let modelCatalog = null
    const modelListeners = new Set()
    async function loadModels(sessionId) {
      const result = await call('side.models', { parentSessionId: sessionId })
      if (!result.ok) return
      modelCatalog = { groups: result.value?.groups ?? [], main: { ...(modelCatalog?.main ?? {}), [sessionId]: result.value?.main ?? null } }
      for (const fn of modelListeners) fn()
    }
    function useModels() {
      return useSyncExternalStore(
        (fn) => {
          modelListeners.add(fn)
          return () => modelListeners.delete(fn)
        },
        () => modelCatalog,
      )
    }

    function retryPending(sessionId, pendingId) {
      const item = getState(sessionId).side.pending.find((p) => p.id === pendingId)
      if (!item) return
      patchSide(sessionId, (side) => ({ pending: side.pending.filter((p) => p.id !== pendingId) }))
      void sendSide(sessionId, item.question, { kind: item.kind, autoBring: item.summary })
    }

    /** 摘要后带回：让侧聊用它继承的模型再压缩一次，完成后自动进托盘。 */
    function summarizeBack(sessionId, text) {
      const body = String(text ?? '').trim()
      if (body === '') return
      const prompt = `${tr('side_summaryPrompt')}\n${body.split('\n').map((l) => `> ${l}`).join('\n')}`
      void sendSide(sessionId, prompt, { kind: 'summary', autoBring: true })
    }

    async function refreshSide(sessionId) {
      const { childId } = getState(sessionId).side
      if (childId === null) return
      const result = await call('side.state', { childId })
      if (!result.ok) return
      const side = getState(sessionId).side
      if (side.childId !== childId) return
      const { running, exchanges } = result.value ?? {}
      const list = Array.isArray(exchanges) ? exchanges : side.exchanges
      const now = Date.now()
      const pending = side.pending
        .filter((p) => p.failed !== null || list.length <= p.base)
        .map((p) => (p.failed === null && !running && now - p.time > PENDING_TIMEOUT_MS ? { ...p, failed: tr('side_noAnswer') } : p))
      const stillRunning = Boolean(running) || pending.some((p) => p.failed === null)
      let autoBring = side.autoBring
      let notice = side.notice
      let bring = null
      if (autoBring !== null && !stillRunning) {
        const target = list[autoBring.index]
        if (target?.answer) {
          bring = { text: target.answer, source: autoBring.source }
          notice = tr('side_brought')
        } else {
          notice = null
        }
        autoBring = null
      }
      const live = running && result.value?.streaming ? result.value.streaming : null
      patchSide(sessionId, { exchanges: list, pending, running: stillRunning, autoBring, notice, live })
      if (bring !== null) addQuote(sessionId, bring.text, bring.source)
    }

    /* ------------------------------------------------------------------ */
    /* 样式（插件生命周期内挂在 document.head）                             */
    /* ------------------------------------------------------------------ */

    const CSS_TEXT = `
.qsc-root, .qsc-side, .qsc-tb, .qsc-msg-block, .qsc-chip {
  --qsc-accent: var(--dsw-alias-state-business-primary, #2b6bff);
  --qsc-fg: var(--dsw-alias-label-primary, #16181d);
  --qsc-fg2: var(--dsw-alias-label-secondary, #4a5160);
  --qsc-fg3: var(--dsw-alias-label-tertiary, #8b929e);
  --qsc-line: var(--dsw-alias-border-l1, #eef1f6);
  --qsc-line2: var(--dsw-alias-border-l2, #e3e8f2);
  --qsc-bg: var(--dsw-alias-bg-layer-1, #fff);
  --qsc-bg2: var(--dsw-alias-bg-layer-2, #fbfcff);
  --qsc-hover: var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,.05));
  --qsc-tint: color-mix(in srgb, var(--qsc-accent) 7%, transparent);
  --qsc-tint2: color-mix(in srgb, var(--qsc-accent) 14%, transparent);
}
/* 托盘外框照宿主排队条（QueueDock）的几何：与输入框卡片同宽居中，底边贴住卡片顶部。 */
.qsc-root {
  box-sizing: border-box; flex: none;
  width: calc(100% - var(--dsh-composer-side-clearance, 0px) * 2 - var(--dsh-composer-dock-inset, 0px) * 2);
  max-width: calc(var(--dsh-composer-card-max-width, 100%) - var(--dsh-composer-dock-inset, 0px) * 2);
  margin: 0 auto calc(0px - var(--dsh-composer-stack-gap, 6px) - 3px);
  padding: 0 var(--dsh-composer-dock-inset, 0px);
}
.qsc-icon-btn {
  width: 24px; height: 24px; border: 0; background: transparent; border-radius: 6px; cursor: pointer; padding: 0;
  color: var(--qsc-fg3); display: inline-flex; align-items: center; justify-content: center; flex: none;
}
.qsc-icon-btn:hover { background: var(--qsc-hover); color: var(--qsc-fg); }
.qsc-icon-btn.danger:hover { color: var(--dsw-alias-state-error-primary, #b3261e); }
.qsc-icon-btn:disabled { opacity: .4; cursor: default; }
.qsc-ic { width: 14px; height: 14px; flex: none; }

/* 托盘 */
.qsc-tray {
  border: 0.5px solid var(--qsc-line2); border-bottom: none; border-radius: var(--dsw-radius-lg, 14px) var(--dsw-radius-lg, 14px) 0 0;
  background: var(--dsw-specific-menu, var(--qsc-bg)); backdrop-filter: var(--dsw-menu-backdrop-filter, none); overflow: hidden;
  padding-bottom: 3px;
}
.qsc-head { display: flex; align-items: center; gap: 7px; padding: 9px 10px 7px 12px; font-size: 12px; color: var(--qsc-fg3); }
.qsc-head > .qsc-ic { color: var(--qsc-accent); }
.qsc-head b { font-size: 13px; color: var(--qsc-fg); font-weight: 600; }
.qsc-badge {
  font-variant-numeric: tabular-nums; font-size: 11px; font-weight: 700; line-height: 16px;
  color: var(--qsc-accent); background: var(--qsc-tint2); border-radius: 999px; padding: 0 6px;
}
.qsc-head-actions { margin-left: auto; display: flex; gap: 2px; }
.qsc-list { max-height: min(46vh, 420px); overflow-y: auto; overscroll-behavior: contain; }
.qsc-item { padding: 8px 12px 10px; }
.qsc-item + .qsc-item { border-top: 1px solid var(--qsc-line); }
.qsc-quote {
  display: flex; gap: 8px; align-items: flex-start; background: var(--qsc-tint);
  border-left: 3px solid color-mix(in srgb, var(--qsc-accent) 45%, transparent);
  border-radius: 0 8px 8px 0; padding: 7px 6px 7px 9px;
}
.qsc-num {
  flex: none; min-width: 18px; height: 18px; border-radius: 5px; margin-top: 1px; padding: 0 3px;
  background: var(--qsc-bg); color: var(--qsc-fg2); border: 1px solid var(--qsc-line2); box-sizing: border-box;
  font-size: 11px; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; font-variant-numeric: tabular-nums;
}
.qsc-quote-body { flex: 1 1 auto; min-width: 0; }
.qsc-text {
  font-size: 13px; line-height: 1.55; color: var(--qsc-fg); cursor: pointer; white-space: pre-wrap; word-break: break-word;
  display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden;
}
.qsc-text:hover { color: var(--qsc-accent); }
.qsc-meta { font-size: 11px; color: var(--qsc-fg3); margin-top: 2px; }
.qsc-images { display: flex; flex-wrap: wrap; gap: 6px; margin: 6px 0 0 30px; }
.qsc-thumb { position: relative; display: inline-flex; width: 48px; height: 48px; border-radius: 6px; overflow: hidden; border: 1px solid var(--qsc-line2); background: var(--qsc-bg); }
.qsc-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.qsc-thumb-x { position: absolute; top: 1px; right: 1px; width: 16px; height: 16px; padding: 0; display: inline-flex; align-items: center; justify-content: center; border: 0; border-radius: 50%; background: rgba(0,0,0,.55); color: #fff; cursor: pointer; }
.qsc-thumb-x:hover { background: rgba(0,0,0,.8); }
.qsc-reply-attach { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; padding: 0; margin-left: 4px; border: 0; border-radius: 6px; background: transparent; color: var(--qsc-fg3); cursor: pointer; }
.qsc-reply-attach:hover { background: var(--qsc-tint); color: var(--qsc-fg); }
.qsc-reply-row {
  margin: 6px 0 0 30px; display: flex; gap: 6px; align-items: flex-start; cursor: text;
  border: 1px dashed var(--qsc-line2); border-radius: 8px; background: var(--qsc-bg); padding: 6px 9px;
}
.qsc-reply-row.filled { border-style: solid; }
.qsc-reply-row:focus-within { border-style: solid; border-color: var(--qsc-accent); box-shadow: 0 0 0 3px var(--qsc-tint2); }
.qsc-reply-label { flex: none; font-size: 11px; line-height: 19px; color: var(--qsc-fg3); }
.qsc-reply-row:focus-within .qsc-reply-label { color: var(--qsc-accent); }
.qsc-reply {
  flex: 1 1 auto; min-width: 0; border: 0; outline: none; background: transparent; resize: none; padding: 0; margin: 0;
  font: inherit; font-size: 13px; line-height: 19px; color: var(--qsc-fg); height: 19px; max-height: 160px; overflow-y: auto;
}
.qsc-reply::placeholder { color: var(--qsc-fg3); }
.qsc-collapsed { padding: 0 12px 9px; display: flex; flex-direction: column; gap: 4px; }
.qsc-collapsed-row { display: flex; gap: 6px; align-items: center; font-size: 12px; color: var(--qsc-fg2); min-width: 0; }
.qsc-collapsed-row .txt { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.qsc-collapsed-more { border: 0; background: transparent; padding: 0; text-align: left; font-size: 11.5px; color: var(--qsc-accent); cursor: pointer; font-family: inherit; }
.qsc-notice {
  margin: 0 12px 8px; font-size: 11.5px; line-height: 1.5; color: var(--dsw-alias-state-warn-label, #9a6700);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #d29922) 12%, transparent); border-radius: 6px; padding: 4px 8px;
}
.qsc-foot {
  display: flex; align-items: center; gap: 6px; padding: 7px 12px; flex-wrap: wrap;
  border-top: 1px solid var(--qsc-line); font-size: 11.5px; color: var(--qsc-fg3);
}
.qsc-foot .sep { opacity: .6; }
.qsc-send {
  margin-left: auto; border: 0; background: transparent; cursor: pointer; padding: 2px 6px; border-radius: 6px; font-family: inherit;
  color: var(--qsc-accent); font-size: 12px; display: inline-flex; gap: 4px; align-items: center; font-weight: 500;
}
.qsc-send:hover { background: var(--qsc-tint); }
.qsc-send:disabled { opacity: .5; cursor: default; background: transparent; }

/* 输入框工具行胶囊 */
.qsc-chip {
  display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 9px; border-radius: 999px; cursor: pointer;
  border: 1px solid color-mix(in srgb, var(--qsc-accent) 30%, transparent); background: var(--qsc-tint); font-family: inherit;
  color: var(--qsc-accent); font-size: 12px; white-space: nowrap; font-variant-numeric: tabular-nums;
}
.qsc-chip:hover { background: var(--qsc-tint2); }

/* 选区工具条（深色浮条，明暗主题一致） */
.qsc-tb {
  display: flex; align-items: center; gap: 2px; padding: 4px; white-space: nowrap;
  background: #1c1f26; border-radius: 10px; box-shadow: 0 10px 26px rgba(16,24,40,.28); color: #d6dbe4;
}
.qsc-tb-count { font-size: 12px; color: #9aa3b2; padding: 0 8px 0 6px; border-right: 1px solid #343a45; margin-right: 2px; }
.qsc-tb-btn {
  border: 0; cursor: pointer; background: transparent; color: #d6dbe4; display: inline-flex; align-items: center; gap: 5px;
  font-size: 12.5px; padding: 5px 9px; border-radius: 7px; white-space: nowrap; font-family: inherit;
}
.qsc-tb-btn:hover { background: #2a2f38; color: #fff; }
.qsc-tb-btn.primary { background: var(--qsc-accent); color: #fff; font-weight: 500; }
.qsc-tb-btn.primary:hover { filter: brightness(1.08); }
.qsc-kbd { font-size: 10.5px; padding: 1px 5px; border-radius: 4px; background: rgba(255,255,255,.18); letter-spacing: .5px; }

/* 已发送消息里的引用块 */
.qsc-msg-block { display: block; margin: 2px 0 6px; white-space: normal; text-align: left; }
.qsc-msg-quote {
  display: flex; gap: 6px; align-items: baseline; background: var(--qsc-tint);
  border-left: 3px solid color-mix(in srgb, var(--qsc-accent) 45%, transparent); border-radius: 0 6px 6px 0;
  padding: 4px 8px; font-size: 13px; line-height: 1.55; color: var(--qsc-fg2); cursor: pointer;
}
.qsc-msg-quote:hover { color: var(--qsc-fg); }
.qsc-msg-tag { flex: none; font-size: 11px; color: var(--qsc-fg3); white-space: nowrap; }
.qsc-msg-text { white-space: pre-wrap; word-break: break-word; }
.qsc-msg-reply { display: flex; gap: 4px; padding: 3px 0 0 12px; color: var(--qsc-fg); white-space: pre-wrap; word-break: break-word; }
.qsc-msg-reply::before { content: '└'; color: var(--qsc-fg3); flex: none; }
@keyframes qsc-flash { 0%, 30% { background: color-mix(in srgb, var(--dsw-alias-state-business-primary, #2b6bff) 18%, transparent); } 100% { background: transparent; } }
.qsc-flash { animation: qsc-flash 1.6s ease-out; border-radius: 4px; }

/* 侧聊标签页 */
.qsc-side { position: relative; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--qsc-bg); color: var(--qsc-fg); font-size: 13px; }
.qsc-side-head { padding: 12px 14px 10px; border-bottom: 1px solid var(--qsc-line); }
.qsc-side-title { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 600; }
.qsc-side-title > .qsc-ic { color: var(--qsc-accent); width: 16px; height: 16px; }
.qsc-pill { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; font-weight: 500; border-radius: 999px; padding: 1px 8px; background: var(--qsc-bg2); color: var(--qsc-fg3); border: 1px solid var(--qsc-line); white-space: nowrap; }
.qsc-pill.on { background: var(--qsc-tint); color: var(--qsc-accent); border-color: transparent; }
.qsc-pill.ok { background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1a7f37) 12%, transparent); color: var(--dsw-alias-state-success-primary, #1a7f37); border-color: transparent; }
.qsc-pill.err { background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #b3261e) 10%, transparent); color: var(--dsw-alias-state-error-primary, #b3261e); border-color: transparent; }
.qsc-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.qsc-pill.on .qsc-dot { box-shadow: 0 0 0 3px var(--qsc-tint2); }
.qsc-side-desc { margin-top: 5px; display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--qsc-fg3); }
.qsc-side-body { flex: 1 1 auto; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.qsc-banner { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--qsc-accent); background: var(--qsc-tint); border-radius: 8px; padding: 7px 10px; }
.qsc-empty { font-size: 12.5px; line-height: 1.6; color: var(--qsc-fg3); padding: 8px 2px; }
.qsc-card { border: 1px solid var(--qsc-line2); border-radius: 12px; padding: 10px 12px; background: var(--qsc-bg); }
.qsc-card-head { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--qsc-fg3); }
.qsc-avatar { width: 18px; height: 18px; border-radius: 5px; background: var(--qsc-bg2); border: 1px solid var(--qsc-line); font-size: 10.5px; display: inline-flex; align-items: center; justify-content: center; color: var(--qsc-fg2); flex: none; }
.qsc-card-head .qsc-pill { margin-left: auto; }
.qsc-q { display: flex; gap: 7px; margin-top: 8px; font-size: 13px; line-height: 1.55; color: var(--qsc-fg); white-space: pre-wrap; word-break: break-word; }
.qsc-q-tag { flex: none; font-size: 11px; line-height: 20px; color: var(--qsc-fg3); }
.qsc-q-quote { display: block; color: var(--qsc-fg2); background: var(--qsc-tint); border-left: 2px solid color-mix(in srgb, var(--qsc-accent) 45%, transparent); padding: 2px 7px; margin: 2px 0 4px; border-radius: 0 5px 5px 0; }
.qsc-a { margin-top: 8px; font-size: 13px; line-height: 1.65; color: var(--qsc-fg); white-space: pre-wrap; word-break: break-word; user-select: text; }
.qsc-a.muted { color: var(--qsc-fg3); }
.qsc-a.md { white-space: normal; }
.qsc-a.md > :first-child { margin-top: 0; }
.qsc-a.md > :last-child { margin-bottom: 0; }
.qsc-card-actions { display: flex; align-items: center; gap: 6px; margin-top: 9px; }
.qsc-card-actions:empty { display: none; }
.qsc-timing { display: block; margin-top: 6px; font-size: 11.5px; line-height: 1.5; color: var(--qsc-fg3); font-variant-numeric: tabular-nums; cursor: default; }
.qsc-timing-low { color: var(--dsw-alias-state-warning-primary, #b26a00); }
.qsc-act {
  border: 1px solid var(--qsc-line2); background: var(--qsc-bg); color: var(--qsc-fg2); border-radius: 7px; padding: 3px 9px;
  font-size: 12px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; font-family: inherit;
}
.qsc-act:hover { border-color: color-mix(in srgb, var(--qsc-accent) 40%, transparent); color: var(--qsc-accent); }
.qsc-act.primary { background: var(--qsc-tint); color: var(--qsc-accent); border-color: transparent; }
.qsc-act.ghost { border-color: transparent; color: var(--qsc-fg3); margin-left: auto; }
.qsc-composer { border: 1px solid var(--qsc-line2); border-radius: 12px; padding: 10px 12px; background: var(--qsc-bg); display: flex; flex-direction: column; gap: 8px; }
.qsc-composer-head { display: flex; align-items: center; gap: 4px 6px; flex-wrap: wrap; font-size: 12px; color: var(--qsc-fg3); }
.qsc-composer-head b { color: var(--qsc-fg); font-weight: 600; font-size: 12.5px; }
.qsc-composer-head .qsc-pill { margin-left: auto; }
.qsc-context { display: flex; gap: 6px; align-items: flex-start; background: var(--qsc-tint); border-left: 2px solid color-mix(in srgb, var(--qsc-accent) 45%, transparent); border-radius: 0 6px 6px 0; padding: 4px 4px 4px 8px; font-size: 12px; color: var(--qsc-fg2); }
.qsc-composer-foot { display: flex; align-items: center; gap: 6px 8px; flex-wrap: wrap; min-width: 0; }
.qsc-composer-foot .qsc-check { margin-left: auto; }
.qsc-model { display: flex; gap: 6px; min-width: 0; flex: 1 1 auto; }
.qsc-select {
  appearance: none; -webkit-appearance: none; font: inherit; font-size: 11.5px; color: var(--qsc-fg2); cursor: pointer;
  border: 1px solid var(--qsc-line2); border-radius: 999px; background: var(--qsc-bg) no-repeat right 8px center / 8px 5px;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 5'%3E%3Cpath d='M1 1l3 3 3-3' fill='none' stroke='%238b929e' stroke-width='1.2'/%3E%3C/svg%3E");
  padding: 3px 22px 3px 10px; max-width: 190px; min-width: 0; flex: 0 1 auto;
  text-overflow: ellipsis; white-space: nowrap; overflow: hidden;
}
.qsc-select:hover { background-color: var(--qsc-hover); color: var(--qsc-fg); }
.qsc-select:focus-visible { outline: 2px solid var(--qsc-accent); outline-offset: 1px; }
.qsc-select.effort { max-width: 130px; flex: 0 0 auto; }
.qsc-caret { display: inline-block; width: 7px; height: 14px; margin-top: 4px; border-radius: 2px; background: var(--qsc-accent); animation: qsc-blink 1s steps(2, start) infinite; }
@keyframes qsc-blink { to { visibility: hidden; } }
.qsc-working { display: flex; align-items: center; gap: 8px; margin-top: 8px; font-size: 12.5px; color: var(--qsc-fg2); }
.qsc-working-time { color: var(--qsc-fg3); font-variant-numeric: tabular-nums; }
.qsc-spinner {
  width: 14px; height: 14px; flex: none; box-sizing: border-box; border-radius: 50%;
  border: 2px solid var(--qsc-tint2); border-top-color: var(--qsc-accent); animation: qsc-spin .8s linear infinite;
}
.qsc-spinner.small { width: 10px; height: 10px; border-width: 1.5px; }
@keyframes qsc-spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .qsc-spinner { animation-duration: 2.4s; } }
.qsc-select.loading { display: inline-flex; align-items: center; gap: 6px; cursor: default; background-image: none; padding-right: 10px; }
.qsc-divider { display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--qsc-fg3); margin: 4px 0; }
.qsc-divider::before, .qsc-divider::after { content: ''; flex: 1; border-top: 1px dashed var(--qsc-line2); }
.qsc-context .txt { flex: 1 1 auto; min-width: 0; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; }
.qsc-input-row { display: flex; gap: 8px; align-items: flex-end; border: 1px solid var(--qsc-line2); border-radius: 10px; padding: 7px 7px 7px 10px; }
.qsc-input-row:focus-within { border-color: var(--qsc-accent); box-shadow: 0 0 0 3px var(--qsc-tint2); }
.qsc-side-input {
  flex: 1 1 auto; min-width: 0; border: 0; outline: none; resize: none; background: transparent; padding: 3px 0; margin: 0;
  font: inherit; font-size: 13px; line-height: 20px; color: var(--qsc-fg); height: 26px; max-height: 160px; overflow-y: auto;
}
.qsc-side-input::placeholder { color: var(--qsc-fg3); }
.qsc-round {
  width: 28px; height: 28px; flex: none; border-radius: 8px; border: 0; cursor: pointer;
  background: var(--qsc-accent); color: #fff; display: inline-flex; align-items: center; justify-content: center;
}
.qsc-round:disabled { opacity: .4; cursor: default; }
.qsc-round.stop { background: var(--qsc-fg); color: var(--qsc-bg); }
.qsc-check { display: flex; gap: 7px; align-items: center; min-width: 0; font-size: 12px; color: var(--qsc-fg2); cursor: pointer; user-select: none; }
.qsc-check input { margin: 0; accent-color: var(--qsc-accent); }
.qsc-side-notice { font-size: 12px; color: var(--qsc-accent); }
.qsc-side-error { margin-top: 8px; font-size: 12px; color: var(--dsw-alias-state-error-primary, #b3261e); word-break: break-word; }
.qsc-side-foot { display: flex; align-items: center; gap: 6px; padding: 8px 14px; border-top: 1px solid var(--qsc-line); font-size: 11.5px; color: var(--qsc-fg3); }
.qsc-side-foot .qsc-icon-btn { margin-left: auto; }
.qsc-sel-bar { position: absolute; z-index: 5; transform: translate(-50%, calc(-100% - 6px)); }
`

    /* ------------------------------------------------------------------ */
    /* 图标                                                                */
    /* ------------------------------------------------------------------ */

    function icon(paths, size = 14) {
      return h('svg', {
        viewBox: '0 0 16 16', width: size, height: size, fill: 'none', stroke: 'currentColor',
        strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, className: 'qsc-ic',
      }, ...paths.map((d, i) => h('path', { key: i, d })))
    }
    const I = {
      quote: () => icon(['M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z']),
      chevronDown: () => icon(['M4 6l4 4 4-4']),
      chevronUp: () => icon(['M4 10l4-4 4 4']),
      trash: () => icon(['M3 4.5h10', 'M6.5 4.5V3h3v1.5', 'M4.5 4.5l.6 8.5h5.8l.6-8.5']),
      close: () => icon(['M4 4l8 8', 'M12 4l-8 8']),
      up: () => icon(['M8 13V3', 'M4 7l4-4 4 4']),
      copy: () => icon(['M5.5 5.5h7v7h-7z', 'M3.5 10.5v-7h7']),
      bring: () => icon(['M8 11V3', 'M5 6l3-3 3 3', 'M3 13h10']),
      sparkle: () => icon(['M8 2.5l1.2 3.3 3.3 1.2-3.3 1.2L8 11.5 6.8 8.2 3.5 7l3.3-1.2z']),
      info: () => icon(['M8 14A6 6 0 108 2a6 6 0 000 12z', 'M8 7.5v3.5', 'M8 5.2v.1']),
      chat: () => icon(['M2.5 3.5h8v6h-4.5l-2.5 2v-2h-1z', 'M10.5 6h3v5.5h-1v1.8l-2-1.8H7']),
      stop: () => icon(['M4.5 4.5h7v7h-7z'], 12),
      newChat: () => icon(['M3 3.5h10v9H3z', 'M8 6v4', 'M6 8h4']),
      image: () => icon(['M3 3.5h10v9H3z', 'M3 10l3-3 2.5 2.5L10 8l3 3', 'M11 6.2a.8 .8 0 1 0 0-1.6.8 .8 0 0 0 0 1.6']),
    }

    function autosize(node, base) {
      if (!node) return
      node.style.height = `${base}px`
      node.style.height = `${Math.max(base, node.scrollHeight)}px`
    }

    /* ------------------------------------------------------------------ */
    /* 托盘（conversation.input.dock）                                      */
    /* ------------------------------------------------------------------ */

    function QuoteTray(props) {
      const { sessionId, useInput, inputActions } = props
      const state = useSessionState(sessionId)
      const draft = useInput((s) => s.draft) ?? ''
      const phase = useInput((s) => s.phase) ?? 'plain'
      const rootRef = useRef(null)
      const replyRefs = useRef(new Map())
      const draftRef = useRef(draft)
      draftRef.current = draft
      const quotes = state.quotes
      const hasQuotes = quotes.length > 0
      const replies = quotes.filter((q) => hasText(q.reply)).length
      const totalChars = quotes.reduce((sum, q) => sum + (q.chars ?? charCount(q.text)), 0)
      const overLimit = quotes.length > MAX_QUOTES || totalChars > MAX_CHARS
      const busy = phase !== 'plain'

      const send = useCallback(() => {
        const current = getState(sessionId)
        if (current.quotes.length === 0) return
        if (phase !== 'plain') {
          setState(sessionId, (s) => ({ ...s, notice: tr('tray_busy') }))
          return
        }
        const imageFiles = current.quotes.flatMap((q) => (q.images ?? []).map((img) => img.file)).filter(Boolean)
        if (imageFiles.length > 0) {
          const conversation = pluginCtx?.get?.('conversation')
          const addAttachments = inputActions?.addAttachments
          if (conversation === undefined || typeof conversation.createDrafts !== 'function' || typeof addAttachments !== 'function') {
            setState(sessionId, (s) => ({ ...s, notice: tr('tray_attachFail', { reason: 'composer attachment API unavailable' }) }))
            return
          }
          try {
            const snapshot = pluginCtx.get('sessions')?.binding?.(sessionId)?.session?.getSnapshot?.()
            const ordinary = snapshot === undefined || snapshot.subagent === null
            const drafts = conversation.createDrafts(sessionId, imageFiles, ordinary)
            if (!addAttachments(drafts.map((d) => d.id))) {
              conversation.releaseDraftAttachments?.(drafts)
              setState(sessionId, (s) => ({ ...s, notice: tr('tray_attachFail', { reason: 'composer busy' }) }))
              return
            }
          } catch (error) {
            setState(sessionId, (s) => ({ ...s, notice: tr('tray_attachFail', { reason: error instanceof Error ? error.message : String(error) }) }))
            return
          }
        }
        const composed = composeMessage(current.quotes, draftRef.current)
        try {
          inputActions.setDraft(composed)
        } catch {
          return
        }
        for (const q of current.quotes) {
          for (const img of q.images ?? []) {
            try { URL.revokeObjectURL(img.url) } catch { /* 已释放 */ }
          }
        }
        setState(sessionId, (s) => ({ ...s, quotes: [], collapsed: false, notice: null }))
        // 等编辑器把新草稿提交进状态，再走宿主自己的提交流水线。
        window.requestAnimationFrame(() => {
          window.setTimeout(() => {
            try {
              inputActions.submit()
            } catch {
              /* 提交失败时拼好的文字留在输入框里，不会丢 */
            }
          }, 0)
        })
      }, [inputActions, phase, sessionId])
      const sendRef = useRef(send)
      sendRef.current = send

      // 托盘非空时接管本会话输入框的 Enter 与发送按钮：「引用 + 回复 + 草稿」作为一条消息发出。
      useEffect(() => {
        if (!hasQuotes) return undefined
        const card = findComposerCard(rootRef.current)
        if (card === null) return undefined
        const onKey = (event) => {
          if (event.key !== 'Enter' || event.shiftKey || event.altKey || event.isComposing || event.keyCode === 229) return
          const target = event.target
          if (!(target instanceof Element) || !target.closest('[contenteditable="true"]')) return
          if (document.querySelector('[data-trigger-menu]')) return
          if (draftRef.current.trim().startsWith('/')) return
          event.preventDefault()
          event.stopPropagation()
          sendRef.current()
        }
        const onClick = (event) => {
          const button = event.target instanceof Element ? event.target.closest('button[aria-busy]') : null
          if (!button || !card.contains(button) || button.disabled || button.querySelector('rect')) return
          event.preventDefault()
          event.stopPropagation()
          sendRef.current()
        }
        card.addEventListener('keydown', onKey, true)
        card.addEventListener('click', onClick, true)
        return () => {
          card.removeEventListener('keydown', onKey, true)
          card.removeEventListener('click', onClick, true)
        }
      }, [hasQuotes])

      // 新引用进栈 / 点胶囊后聚焦对应回复框。
      useEffect(() => {
        if (state.focusId === null) return
        const node = replyRefs.current.get(state.focusId)
        if (node) {
          node.focus()
          node.scrollIntoView({ block: 'nearest' })
        }
        setState(sessionId, (s) => (s.focusId === null ? s : { ...s, focusId: null }))
      }, [sessionId, state.focusId, state.collapsed])

      useLayoutEffect(() => {
        for (const node of replyRefs.current.values()) autosize(node, 19)
      }, [quotes, state.collapsed])

      // 先只存在引用里；真正加入宿主草稿附件放到发送那一刻，避免输入框下方重复显示。
      const attachImages = useCallback((files, quoteId) => {
        const list = Array.from(files || []).filter((f) => f && typeof f.type === 'string' && f.type.startsWith('image/'))
        if (list.length === 0) return
        const added = list.map((file) => ({
          id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          name: file.name || 'image',
          url: URL.createObjectURL(file),
          file,
        }))
        setState(sessionId, (s) => ({
          ...s,
          quotes: quoteId === undefined ? s.quotes : s.quotes.map((q) => (
            q.id === quoteId ? { ...q, images: [...(q.images ?? []), ...added] } : q)),
          notice: tr('tray_attach'),
        }))
      }, [sessionId])

      const pickImages = useCallback((quoteId) => {
        const input = document.createElement('input')
        input.type = 'file'
        input.accept = 'image/*'
        input.multiple = true
        input.style.display = 'none'
        input.addEventListener('change', () => {
          if (input.files && input.files.length > 0) attachImages(Array.from(input.files), quoteId)
          input.remove()
        })
        document.body.appendChild(input)
        input.click()
      }, [attachImages])



      if (!hasQuotes) return h('div', { ref: rootRef, hidden: true })

      const dropImages = (quote) => {
        for (const img of quote.images ?? []) {
          try { URL.revokeObjectURL(img.url) } catch { /* 已释放 */ }
        }
      }
      const removeQuote = (id) => {
        const target = getState(sessionId).quotes.find((q) => q.id === id)
        if (target) dropImages(target)
        setState(sessionId, (s) => ({ ...s, quotes: s.quotes.filter((q) => q.id !== id), notice: null }))
      }
      const removeImage = (quoteId, imageId) => {
        const target = getState(sessionId).quotes.find((q) => q.id === quoteId)?.images?.find((img) => img.id === imageId)
        if (target) {
          try { URL.revokeObjectURL(target.url) } catch { /* 已释放 */ }
        }
        setState(sessionId, (s) => ({
          ...s,
          quotes: s.quotes.map((q) => (q.id === quoteId ? { ...q, images: (q.images ?? []).filter((img) => img.id !== imageId) } : q)),
        }))
      }
      const patchReply = (id, reply) =>
        setState(sessionId, (s) => ({ ...s, quotes: s.quotes.map((q) => (q.id === id ? { ...q, reply } : q)) }))
      const toggle = () => setState(sessionId, (s) => ({ ...s, collapsed: !s.collapsed }))
      const clear = () => {
        for (const q of getState(sessionId).quotes) dropImages(q)
        setState(sessionId, (s) => ({ ...s, quotes: [], notice: null }))
      }
      const focusComposer = () => findComposerCard(rootRef.current)?.querySelector('[contenteditable="true"]')?.focus()

      const head = h('div', { className: 'qsc-head' },
        I.quote(),
        h('b', null, tr('tray_title')),
        h('span', { className: 'qsc-badge' }, String(quotes.length)),
        h('span', null, state.collapsed ? tr('tray_subCollapsed', { n: replies }) : tr('tray_sub')),
        h('span', { className: 'qsc-head-actions' },
          h('button', {
            type: 'button', className: 'qsc-icon-btn', onClick: toggle,
            title: state.collapsed ? tr('tray_expand') : tr('tray_collapse'),
            'aria-label': state.collapsed ? tr('tray_expand') : tr('tray_collapse'),
          }, state.collapsed ? I.chevronUp() : I.chevronDown()),
          h('button', { type: 'button', className: 'qsc-icon-btn danger', title: tr('tray_clear'), 'aria-label': tr('tray_clear'), onClick: clear }, I.trash())))

      const meta = (quote) => {
        const label = sourceLabel(quote.source)
        return [label === '' ? tr('src_main') : label, tr('src_chars', { n: quote.chars ?? charCount(quote.text) })].join(' · ')
      }

      const onQuoteClick = (quote) => {
        if (quote.source?.kind === 'side') {
          openSideTab(sessionId)
          return
        }
        if (!locateOriginal(quote.text)) setState(sessionId, (s) => ({ ...s, notice: tr('tray_locateFail') }))
      }

      const body = state.collapsed
        ? h('div', { className: 'qsc-collapsed' },
            quotes.slice(-2).map((quote) =>
              h('div', { key: quote.id, className: 'qsc-collapsed-row' },
                h('span', { className: 'qsc-num' }, String(quotes.indexOf(quote) + 1)),
                h('span', { className: 'txt' }, `${quote.text.replace(/\s+/g, ' ')}${hasText(quote.reply) ? `  ↳ ${quote.reply.trim()}` : ''}`))),
            quotes.length > 2
              ? h('button', { type: 'button', className: 'qsc-collapsed-more', onClick: toggle }, tr('tray_more', { n: quotes.length - 2 }))
              : null)
        : h('div', { className: 'qsc-list' },
            quotes.map((quote, index) =>
              h('div', { className: 'qsc-item', key: quote.id },
                h('div', { className: 'qsc-quote' },
                  h('span', { className: 'qsc-num' }, String(index + 1)),
                  h('div', { className: 'qsc-quote-body' },
                    h('div', { className: 'qsc-text', title: quote.text, onClick: () => onQuoteClick(quote) }, quote.text),
                    h('div', { className: 'qsc-meta' }, meta(quote))),
                  h('button', { type: 'button', className: 'qsc-icon-btn danger', title: tr('tray_remove'), 'aria-label': tr('tray_remove'), onClick: () => removeQuote(quote.id) }, I.close())),
                h('label', { className: hasText(quote.reply) ? 'qsc-reply-row filled' : 'qsc-reply-row' },
                  h('span', { className: 'qsc-reply-label' }, tr('tray_reply')),
                  h('textarea', {
                    ref: (node) => {
                      if (node) replyRefs.current.set(quote.id, node)
                      else replyRefs.current.delete(quote.id)
                    },
                    className: 'qsc-reply',
                    rows: 1,
                    placeholder: tr('tray_placeholder'),
                    value: quote.reply,
                    onChange: (e) => {
                      patchReply(quote.id, e.target.value)
                      autosize(e.target, 19)
                    },
                    onPaste: (e) => {
                      const data = e.clipboardData
                      if (!data) return
                      const files = []
                      for (const item of Array.from(data.items || [])) {
                        if (item.kind !== 'file') continue
                        const file = item.getAsFile()
                        if (file && typeof file.type === 'string' && file.type.startsWith('image/')) files.push(file)
                      }
                      if (files.length === 0) return
                      e.preventDefault()
                      attachImages(files, quote.id)
                    },
                    onKeyDown: (e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault()
                        send()
                        return
                      }
                      if (e.key !== 'Tab') return
                      if (!e.shiftKey) {
                        e.preventDefault()
                        const next = quotes[index + 1]
                        if (next) replyRefs.current.get(next.id)?.focus()
                        else focusComposer()
                      } else if (quotes[index - 1]) {
                        e.preventDefault()
                        replyRefs.current.get(quotes[index - 1].id)?.focus()
                      }
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'qsc-reply-attach',
                    title: tr('tray_attachBtn'),
                    'aria-label': tr('tray_attachBtn'),
                    onMouseDown: (e) => e.preventDefault(),
                    onClick: (e) => {
                      e.preventDefault()
                      e.stopPropagation()
                      pickImages(quote.id)
                    },
                  }, I.image())),
                (quote.images && quote.images.length > 0)
                  ? h('div', { className: 'qsc-images' },
                      quote.images.map((img) => h('span', { key: img.id, className: 'qsc-thumb' },
                        h('img', { src: img.url, alt: img.name || tr('tray_attachBtn'), draggable: false }),
                        h('button', {
                          type: 'button',
                          className: 'qsc-thumb-x',
                          title: tr('tray_remove'),
                          'aria-label': tr('tray_remove'),
                          onClick: (e) => {
                            e.preventDefault()
                            e.stopPropagation()
                            removeImage(quote.id, img.id)
                          },
                        }, I.close()))))
                  : null)))

      const notices = [state.notice, overLimit ? tr('tray_overLimit', { max: MAX_QUOTES }) : null].filter(Boolean)

      const onDragOver = (e) => {
        if (e.dataTransfer?.types?.includes('Files')) e.preventDefault()
      }
      const onDrop = (e) => {
        const files = Array.from(e.dataTransfer?.files || [])
        if (!files.some((f) => typeof f.type === 'string' && f.type.startsWith('image/'))) return
        e.preventDefault()
        const last = getState(sessionId).quotes.at(-1)
        attachImages(files, last?.id)
      }

      return h('div', { ref: rootRef, className: 'qsc-root', 'data-qsc-tray': '', onDragOver, onDrop },
        h('div', { className: 'qsc-tray' },
          head,
          body,
          notices.map((text) => h('div', { key: text, className: 'qsc-notice' }, text)),
          h('div', { className: 'qsc-foot' },
            h('span', null, tr('tray_hintAdd')),
            h('span', { className: 'sep' }, '·'),
            h('span', null, tr('tray_hintTab')),
            h('button', { type: 'button', className: 'qsc-send', disabled: busy, title: tr('tray_hintSend'), onClick: send },
              I.up(),
              busy ? tr('tray_sending') : replies > 0
                ? tr('tray_send', { q: quotes.length, r: replies })
                : tr('tray_sendNoReply', { q: quotes.length })))))
    }

    /* ------------------------------------------------------------------ */
    /* 输入框工具行胶囊（conversation.input.right）                          */
    /* ------------------------------------------------------------------ */

    function ComposerChip(props) {
      const { sessionId } = props
      const state = useSessionState(sessionId)
      if (state.quotes.length === 0) return null
      const replies = state.quotes.filter((q) => hasText(q.reply)).length
      return h('button', {
        type: 'button',
        className: 'qsc-chip',
        title: tr('chip_title'),
        onMouseDown: (e) => e.preventDefault(),
        onClick: () => {
          const target = state.quotes.find((q) => !hasText(q.reply)) ?? state.quotes[0]
          setState(sessionId, (s) => ({ ...s, collapsed: false, focusId: target.id }))
        },
      }, I.quote(), tr('chip_label', { q: state.quotes.length, r: replies }))
    }

    /* ------------------------------------------------------------------ */
    /* 选区工具条（conversation.chat.text-interaction）                      */
    /* ------------------------------------------------------------------ */

    function SelectionToolbar(props) {
      const { sessionId, readText, dismiss, clearSelection } = props
      const state = useSessionState(sessionId)
      const infoRef = useRef(null)
      if (infoRef.current === null) infoRef.current = describeSelection()

      const quote = useCallback(() => {
        const text = readText()
        if (!text) return
        addQuote(sessionId, text, { kind: 'main', ...infoRef.current })
        clearSelection()
        dismiss()
      }, [clearSelection, dismiss, readText, sessionId])

      useEffect(() => {
        const onKey = (event) => {
          if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'c') {
            event.preventDefault()
            event.stopPropagation()
            quote()
          }
        }
        document.addEventListener('keydown', onKey, true)
        return () => document.removeEventListener('keydown', onKey, true)
      }, [quote])

      const keep = (e) => e.preventDefault()
      return h('div', { className: 'qsc-tb', role: 'toolbar' },
        state.quotes.length > 0 ? h('span', { className: 'qsc-tb-count' }, tr('tb_count', { n: state.quotes.length })) : null,
        h('button', { type: 'button', className: 'qsc-tb-btn primary', onMouseDown: keep, onClick: quote },
          I.quote(), tr('tb_quote'), h('span', { className: 'qsc-kbd' }, '⌘⇧C')),
        h('button', {
          type: 'button',
          className: 'qsc-tb-btn',
          onMouseDown: keep,
          onClick: () => {
            const text = readText()
            clearSelection()
            dismiss()
            askInSide(sessionId, text)
          },
        }, tr('tb_ask')),
        h('button', {
          type: 'button',
          className: 'qsc-tb-btn',
          title: tr('tb_copy'),
          'aria-label': tr('tb_copy'),
          onMouseDown: keep,
          onClick: () => {
            const text = readText()
            if (text) void copyText(text)
            dismiss()
          },
        }, I.copy()))
    }

    /* ------------------------------------------------------------------ */
    /* 已发送消息里的引用块（conversation.user.text.node）                   */
    /* ------------------------------------------------------------------ */

    function QuoteMessageNode(props) {
      const data = props.node?.data ?? {}
      let tag = null
      if (data.index > 0) tag = data.label ? `${tr('msg_quote', { n: data.index })} · ${data.label}` : tr('msg_quote', { n: data.index })
      const jump = () => locateOriginal(data.quote)
      return h('span', { className: 'qsc-msg-block' },
        h('span', {
          className: 'qsc-msg-quote',
          title: tr('msg_locate'),
          role: 'button',
          tabIndex: 0,
          onClick: jump,
          onKeyDown: (e) => {
            if (e.key === 'Enter') jump()
          },
        },
        tag === null ? null : h('span', { className: 'qsc-msg-tag' }, tag),
        h('span', { className: 'qsc-msg-text' }, data.quote)),
        data.reply ? h('span', { className: 'qsc-msg-reply' }, data.reply) : null)
    }

    /* ------------------------------------------------------------------ */
    /* 侧聊标签页（sidebar.right.pane.tab）                                  */
    /* ------------------------------------------------------------------ */

    function QuestionText({ text }) {
      // 以「> 」起头的连续行是带过来的上下文，显示成引用样式；引导语「针对主对话里的这段：」不再重复显示。
      const segments = []
      for (const line of String(text ?? '').split('\n')) {
        const quoted = line.startsWith('> ') || line === '>'
        const last = segments[segments.length - 1]
        const value = quoted ? line.replace(/^> ?/u, '') : line
        if (last && last.quoted === quoted) last.lines.push(value)
        else segments.push({ quoted, lines: [value] })
      }
      const intro = `${tr('side_context')}：`
      return h('span', null, segments.map((seg, i) => {
        if (seg.quoted) return h('span', { key: i, className: 'qsc-q-quote' }, seg.lines.join('\n'))
        const body = seg.lines.filter((l) => l.trim() !== intro).join('\n').trim()
        return body === '' ? null : h('span', { key: i }, body)
      }))
    }

    /** Markdown 渲染出错时退回纯文本，不让整个侧聊标签页白屏。 */
    class MarkdownBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { failed: false }
      }

      static getDerivedStateFromError() {
        return { failed: true }
      }

      render() {
        return this.state.failed ? this.props.fallback : this.props.children
      }
    }

    function AnswerBody({ text, streaming = false }) {
      const labels = React.useMemo(() => ({
        code: {
          copyLabel: tr('side_copy'),
          copiedLabel: tr('side_copied'),
          toolbarLabels: { codeLabel: 'Code', wrapLabel: 'Wrap', unwrapLabel: 'Unwrap' },
        },
        footnotes: 'Footnotes',
      }), [])
      const plain = h('div', { className: 'qsc-a', 'data-qsc-answer': '' }, text)
      if (MarkdownText === null) return plain
      return h(MarkdownBoundary, { fallback: plain },
        h('div', { className: 'qsc-a md', 'data-qsc-answer': '' },
          h(MarkdownText, { text, streaming, labels, variant: 'compact' })))
    }

    /** 等待回答时的加载行：转圈 + 当前阶段 + 已等待秒数。 */
    function Working({ since, phase, reasoning = 0 }) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
      }, [])
      const label = phase === 'forking'
        ? tr('side_phaseForking')
        : phase === 'sending'
          ? tr('side_phaseSending')
          : reasoning > 0 ? tr('side_phaseReasoning', { n: reasoning }) : tr('side_phaseThinking')
      const seconds = typeof since === 'number' ? Math.max(0, Math.round((now - since) / 1000)) : null
      return h('div', { className: 'qsc-working', role: 'status' },
        h('span', { className: 'qsc-spinner', 'aria-hidden': true }),
        h('span', null, label),
        seconds !== null && seconds >= 1 ? h('span', { className: 'qsc-working-time' }, tr('side_elapsed', { n: seconds })) : null)
    }

    /** 从 host 返回的一条问答里取出耗时统计；旧版 host 没有这些字段时返回 null。 */
    function timingOf(ex) {
      const pick = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
      const timing = { durationMs: pick(ex.durationMs), firstOutputMs: pick(ex.firstOutputMs), cacheHit: pick(ex.cacheHit) }
      return Object.values(timing).some((v) => v !== undefined) ? timing : null
    }

    /** 毫秒 → 「3.2s」/「12s」/「1m05s」 */
    function seconds(ms) {
      const sec = ms / 1000
      if (sec < 10) return `${sec.toFixed(1)}s`
      if (sec < 60) return `${Math.round(sec)}s`
      const whole = Math.round(sec)
      return `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`
    }

    /** 回答卡底部的一行小字：用时 · 首字 · 缓存命中；命中率低于一半时标成警告色。 */
    function TimingLine({ timing }) {
      const parts = []
      if (timing.durationMs !== undefined) parts.push(tr('side_statTotal', { n: seconds(timing.durationMs) }))
      if (timing.firstOutputMs !== undefined) parts.push(tr('side_statFirst', { n: seconds(timing.firstOutputMs) }))
      const low = timing.cacheHit !== undefined && timing.cacheHit < 0.5
      return h('span', { className: 'qsc-timing', title: tr('side_statTitle') },
        parts.join(' · '),
        timing.cacheHit !== undefined
          ? h('span', { className: low ? 'qsc-timing-low' : undefined },
              `${parts.length > 0 ? ' · ' : ''}${tr('side_statCache', { n: `${Math.round(timing.cacheHit * 100)}%` })}`)
          : null)
    }

    function ExchangeCard({ sessionId, item }) {
      const [copied, setCopied] = useState(false)
      let status
      if (item.failed) status = h('span', { className: 'qsc-pill err' }, tr('side_failed'))
      else if (item.answering) status = h('span', { className: 'qsc-pill on' }, h('span', { className: 'qsc-dot' }), tr('side_answering'))
      else if (item.answer) status = h('span', { className: 'qsc-pill ok' }, tr('side_answered'))
      else status = h('span', { className: 'qsc-pill' }, tr('side_noAnswer'))
      const done = Boolean(item.answer) && !item.answering
      return h('div', { className: 'qsc-card' },
        h('div', { className: 'qsc-card-head' },
          h('span', { className: 'qsc-avatar' }, tr('side_you').slice(0, 1)),
          h('span', null, `${tr('side_label')} · ${clock(item.time)}`),
          status),
        h('div', { className: 'qsc-q' },
          h('span', { className: 'qsc-q-tag' }, tr('side_ask')),
          item.summary ? h('span', null, tr('side_summary')) : h(QuestionText, { text: item.question })),
        item.failed
          ? h('div', { className: 'qsc-side-error' }, item.failed)
          : item.answer
            ? h(AnswerBody, { text: item.answer })
            : item.answering
              ? item.live?.text
                ? h(React.Fragment, null,
                    h(AnswerBody, { text: item.live.text, streaming: true }),
                    h('span', { className: 'qsc-caret', 'aria-hidden': true }))
                : h(Working, { since: item.time, phase: item.phase ?? 'thinking', reasoning: item.live?.reasoning ?? 0 })
              : null,
        h('div', { className: 'qsc-card-actions' },
          item.failed
            ? h('button', { type: 'button', className: 'qsc-act primary', onClick: () => (item.pendingId ? retryPending(sessionId, item.pendingId) : void sendSide(sessionId, item.question)) }, tr('side_retry'))
            : null,
          done ? h('button', { type: 'button', className: 'qsc-act primary', onClick: () => addQuote(sessionId, item.answer, { kind: 'side', time: item.time }) }, I.bring(), tr('side_bring')) : null,
          done && !item.summary ? h('button', { type: 'button', className: 'qsc-act', onClick: () => summarizeBack(sessionId, item.answer) }, tr('side_summary')) : null,
          done
            ? h('button', {
                type: 'button',
                className: 'qsc-act ghost',
                onClick: async () => {
                  if (await copyText(item.answer)) {
                    setCopied(true)
                    window.setTimeout(() => setCopied(false), 1200)
                  }
                },
              }, copied ? tr('side_copied') : tr('side_copy'))
            : null),
        !item.answering && item.timing ? h(TimingLine, { timing: item.timing }) : null)
    }

    function SideChatTab(props) {
      const { sessionId, useSession } = props
      const state = useSessionState(sessionId)
      const side = state.side
      const mainRunning = Boolean(useSession?.((s) => s.running))
      const inputRef = useRef(null)
      const bodyRef = useRef(null)
      const [selBar, setSelBar] = useState(null)

      // 打开时先拉一次（恢复刷新前的侧聊），回答中按间隔轮询。
      useEffect(() => {
        if (side.childId !== null) void refreshSide(sessionId)
      }, [sessionId, side.childId])
      useEffect(() => {
        void loadHistory(sessionId)
      }, [sessionId, side.previous.length])
      const models = useModels()
      useEffect(() => {
        void loadModels(sessionId)
      }, [sessionId, mainRunning])
      useEffect(() => {
        if (!side.running || side.childId === null) return undefined
        const timer = window.setInterval(() => void refreshSide(sessionId), POLL_MS)
        return () => window.clearInterval(timer)
      }, [sessionId, side.running, side.childId])

      useLayoutEffect(() => autosize(inputRef.current, 26), [side.draft])

      const total = side.history.reduce((n, seg) => n + seg.exchanges.length, 0) + side.exchanges.length + side.pending.length
      useEffect(() => {
        const node = bodyRef.current
        if (node) node.scrollTop = node.scrollHeight
      }, [total, side.running])

      const items = side.exchanges.map((ex, index) => ({
        key: `x${index}`,
        question: ex.question,
        answer: ex.answer,
        summary: ex.summary,
        time: ex.time,
        timing: timingOf(ex),
        failed: ex.error ?? null,
        answering: index === side.exchanges.length - 1 && side.running && !ex.answer && !ex.error && side.pending.length === 0,
      }))
      for (const p of side.pending) {
        items.push({ key: p.id, pendingId: p.id, question: p.question, answer: '', summary: p.summary, time: p.time, phase: p.phase, answering: p.failed === null, failed: p.failed })
      }
      // 正在生成的增量文字挂到最后一条「回答中」的卡片上
      const answering = items.findLast((item) => item.answering)
      if (answering && side.live) answering.live = side.live

      const submit = () => {
        const typed = side.draft.trim()
        if (typed === '' && side.context === null) return
        const contextBlock = side.context === null
          ? ''
          : `${tr('side_context')}：\n${side.context.split('\n').map((l) => `> ${l}`).join('\n')}\n\n`
        patchSide(sessionId, { draft: '', context: null })
        void sendSide(sessionId, `${contextBlock}${typed}`)
      }

      const onBodyMouseUp = () => {
        window.setTimeout(() => {
          const sel = window.getSelection()
          const body = bodyRef.current
          if (!sel || sel.isCollapsed || sel.rangeCount === 0 || !body) {
            setSelBar(null)
            return
          }
          const text = sel.toString().trim()
          const range = sel.getRangeAt(0)
          const anchor = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement
          if (text === '' || !anchor?.closest('[data-qsc-answer]') || !body.contains(anchor)) {
            setSelBar(null)
            return
          }
          const rect = range.getBoundingClientRect()
          const box = body.parentElement.getBoundingClientRect()
          setSelBar({ text, x: rect.left + rect.width / 2 - box.left, y: rect.top - box.top })
        }, 0)
      }

      const selAction = (fn) => ({
        type: 'button',
        onMouseDown: (e) => e.preventDefault(),
        onClick: () => {
          fn(selBar.text)
          setSelBar(null)
          window.getSelection()?.removeAllRanges()
        },
      })

      return h('div', { className: 'qsc-side' },
        h('div', { className: 'qsc-side-head' },
          h('div', { className: 'qsc-side-title' },
            I.chat(),
            tr('side_title'),
            h('span', { className: mainRunning ? 'qsc-pill on' : 'qsc-pill' }, h('span', { className: 'qsc-dot' }), mainRunning ? tr('side_mainRunning') : tr('side_mainIdle'))),
          h('div', { className: 'qsc-side-desc' }, I.info(), tr('side_desc'))),
        h('div', { className: 'qsc-side-body', ref: bodyRef, onMouseUp: onBodyMouseUp, onScroll: () => setSelBar(null) },
          mainRunning ? h('div', { className: 'qsc-banner' }, I.sparkle(), tr('side_banner')) : null,
          total === 0 ? h('div', { className: 'qsc-empty' }, tr('side_empty')) : null,
          side.history.map((seg, segIndex) => h(React.Fragment, { key: seg.childId },
            segIndex > 0 ? h('div', { className: 'qsc-divider' }, tr('side_reforked')) : null,
            seg.exchanges.map((ex, i) => h(ExchangeCard, {
              key: `${seg.childId}:${i}`,
              sessionId,
              item: { question: ex.question, answer: ex.answer, summary: ex.summary, time: ex.time, timing: timingOf(ex), failed: ex.error ?? null },
            })))),
          side.history.length > 0 && items.length > 0 ? h('div', { className: 'qsc-divider' }, tr('side_reforked')) : null,
          items.map((item) => h(ExchangeCard, { key: item.key, sessionId, item })),
          side.notice ? h('div', { className: 'qsc-side-notice' }, side.notice) : null,
          h('div', { className: 'qsc-composer' },
            h('div', { className: 'qsc-composer-head' },
              h('span', { className: 'qsc-avatar' }, tr('side_ask')),
              h('b', null, tr('side_pendingTitle')),
              h('span', null, `· ${tr('side_pendingSub')}`),
              side.preparing !== null && !side.running
                ? h('span', { className: 'qsc-pill' }, h('span', { className: 'qsc-spinner small', 'aria-hidden': true }), tr('side_preparing'))
                : side.childId !== null && !side.running
                  ? h('span', { className: 'qsc-pill on' }, h('span', { className: 'qsc-dot' }), tr('side_canContinue'))
                  : null),
            side.context !== null
              ? h('div', { className: 'qsc-context' },
                  h('span', { className: 'txt' }, side.context),
                  h('button', { type: 'button', className: 'qsc-icon-btn', title: tr('side_removeContext'), 'aria-label': tr('side_removeContext'), onClick: () => patchSide(sessionId, { context: null }) }, I.close()))
              : null,
            h('div', { className: 'qsc-input-row' },
              h('textarea', {
                ref: inputRef,
                className: 'qsc-side-input',
                'data-qsc-side-input': sessionId,
                rows: 1,
                placeholder: tr('side_placeholder'),
                value: side.draft,
                onChange: (e) => patchSide(sessionId, { draft: e.target.value }),
                onFocus: () => prepareSide(sessionId),
                onKeyDown: (e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    if (!side.running) submit()
                  }
                },
              }),
              side.running
                ? h('button', {
                    type: 'button',
                    className: 'qsc-round stop',
                    title: tr('side_stop'),
                    'aria-label': tr('side_stop'),
                    onClick: () => {
                      if (side.childId !== null) void call('side.stop', { childId: side.childId }).then(() => refreshSide(sessionId))
                    },
                  }, I.stop())
                : h('button', {
                    type: 'button',
                    className: 'qsc-round',
                    title: tr('side_send'),
                    'aria-label': tr('side_send'),
                    disabled: side.draft.trim() === '' && side.context === null,
                    onClick: submit,
                  }, I.up())),
            h('div', { className: 'qsc-composer-foot' },
              h(ModelPicker, { sessionId, side, models }),
              h('label', { className: 'qsc-check', title: tr('side_lookupHint') },
                h('input', { type: 'checkbox', checked: side.lookup, onChange: (e) => patchSide(sessionId, { lookup: e.target.checked }) }),
                tr('side_lookup'))))),
        selBar === null
          ? null
          : h('div', { className: 'qsc-sel-bar', style: { left: selBar.x, top: selBar.y } },
              h('div', { className: 'qsc-tb', role: 'toolbar' },
                h('button', { className: 'qsc-tb-btn primary', ...selAction((text) => addQuote(sessionId, text, { kind: 'side', time: Date.now() })) }, tr('side_bring')),
                h('button', { className: 'qsc-tb-btn', ...selAction((text) => summarizeBack(sessionId, text)) }, tr('side_summary')),
                h('button', { className: 'qsc-tb-btn', ...selAction((text) => void copyText(text)) }, tr('side_copy')))),
        h('div', { className: 'qsc-side-foot' },
          h('span', null, tr('side_footer', { n: total, state: mainRunning ? tr('side_mainRunning') : tr('side_mainIdle') })),
          h('button', {
            type: 'button',
            className: 'qsc-icon-btn',
            title: tr('side_reset'),
            'aria-label': tr('side_reset'),
            disabled: side.running,
            onClick: () => patchSide(sessionId, (s) => ({ ...emptySide(), lookup: s.lookup, model: s.model, effort: s.effort, preparing: s.preparing })),
          }, I.newChat())))
    }

    /** 侧聊的模型与推理等级选择；默认跟随主对话，只作用于侧聊会话。 */
    function ModelPicker({ sessionId, side, models }) {
      const groups = models?.groups ?? []
      const main = models?.main?.[sessionId] ?? null
      const find = (sel) => {
        if (!sel) return null
        const group = groups.find((g) => g.id === sel.provider)
        return group?.models.find((m) => m.id === sel.model) ?? null
      }
      const mainModel = find(main)
      const active = side.model ? find(side.model) : mainModel
      const efforts = active?.efforts ?? []
      const value = side.model ? `${side.model.provider}\u0000${side.model.model}` : ''
      const mainEffortName = main?.reasoningEffort ? efforts.find((e) => e.id === main.reasoningEffort)?.name ?? main.reasoningEffort : null
      const defaultLabel = !side.model && mainEffortName ? `${tr('side_effortDefault')}（${mainEffortName}）` : tr('side_effortDefault')
      if (models === null) {
        return h('div', { className: 'qsc-model' },
          h('span', { className: 'qsc-select loading' }, h('span', { className: 'qsc-spinner small', 'aria-hidden': true }), tr('side_modelLoading')))
      }
      return h('div', { className: 'qsc-model', title: tr('side_modelTitle') },
        h('select', {
          className: 'qsc-select model',
          value,
          disabled: groups.length === 0,
          onChange: (e) => {
            const [provider, model] = e.target.value.split('\u0000')
            const next = e.target.value === '' ? null : { provider, model }
            const nextModel = find(next ?? main)
            // 换模型后原来的推理等级可能不受支持，不受支持就回到默认
            const keep = nextModel?.efforts.some((x) => x.id === side.effort)
            patchSide(sessionId, { model: next, effort: keep ? side.effort : '' })
          },
        },
          h('option', { value: '' }, mainModel ? tr('side_modelFollowNamed', { name: mainModel.name }) : tr('side_modelFollow')),
          groups.map((g) => h('optgroup', { key: g.id, label: g.name },
            g.models.map((m) => h('option', { key: m.id, value: `${g.id}\u0000${m.id}` }, m.name))))),
        efforts.length > 0
          ? h('select', {
              className: 'qsc-select effort',
              value: side.effort,
              'aria-label': tr('side_effort'),
              title: tr('side_modelTitle'),
              onChange: (e) => patchSide(sessionId, { effort: e.target.value }),
            },
              h('option', { value: '' }, `${tr('side_effort')}：${defaultLabel}`),
              efforts.map((x) => h('option', { key: x.id, value: x.id }, `${tr('side_effort')}：${x.name}`)))
          : null)
    }

    function SideChatTitle() {
      return h('span', null, tr('side_title'))
    }

    /* ------------------------------------------------------------------ */
    /* 装配                                                                */
    /* ------------------------------------------------------------------ */

    return {
      inject: ['slots', 'locale', 'uiConversation'],
      apply(ctx) {
        pluginCtx = ctx
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'quote-side-chat: locale')
        const bound = ctx.locale.bind(NS)
        tr = (key, params) => {
          try {
            const value = bound(key, params)
            if (typeof value === 'string' && value !== '' && !value.endsWith(key)) return value
          } catch {
            /* 回落到内置中文 */
          }
          return format(zh[key] ?? key, params)
        }

        ctx.effect(() => {
          const tag = document.createElement('style')
          tag.dataset.plugin = PACKAGE
          tag.textContent = CSS_TEXT
          document.head.appendChild(tag)
          return () => tag.remove()
        }, 'quote-side-chat: styles')

        // 托盘：输入框卡片上方。
        ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock', id: 'quote-side-chat', order: 10, locale: NS,
        }, QuoteTray))

        // 输入框工具行里的「引用 N · 回复 M」。
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({
          name: 'conversation.input.right', id: 'quote-side-chat', order: 10, locale: NS,
        }, ComposerChip))

        // 选区工具条：宿主负责定位、滚动跟随与收起。
        ctx.effect(() => ctx.uiConversation.interactions.register({
          id: INTERACTION_ID,
          onInteraction(request) {
            if (request.trigger === 'selection' && request.hasSelection) request.open()
          },
        }), 'quote-side-chat: text interaction')
        ctx.slots.inject('conversation.chat.text-interaction', () => ctx.slots.register({
          name: 'conversation.chat.text-interaction', key: INTERACTION_ID, locale: NS,
        }, SelectionToolbar))

        // 已发送消息：成对渲染「引用 + 回复」，点击跳回原文。
        ctx.uiConversation.userText.register({ id: TEXT_RULE_ID, order: -20, match: (text, from) => matchQuoteBlock(text, from) })
        ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
          name: 'conversation.user.text.node', key: TEXT_RULE_ID, priority: 100, locale: NS,
        }, QuoteMessageNode))

        // 侧聊：右侧栏标签页。右侧栏不可用时只缺这一块，其余照常。
        ctx.inject(['sidebarRight', 'sidebarRightTabs'], (scoped) => {
          host.sidebarRight = scoped.sidebarRight
          scoped.effect(() => () => {
            host.sidebarRight = undefined
          }, 'quote-side-chat: sidebar handle')
          scoped.effect(() => scoped.sidebarRightTabs.register({
            id: TAB_ID, kind: TAB_KIND, priority: 'extension', title: () => tr('side_title'), keepMounted: true,
          }), 'quote-side-chat: side tab type')
          scoped.slots.inject('sidebar.right.pane.tab', () => scoped.slots.register({
            name: 'sidebar.right.pane.tab', key: TAB_ID, locale: NS,
          }, SideChatTab))
          scoped.slots.inject('sidebar.right.pane.tab.title', () => scoped.slots.register({
            name: 'sidebar.right.pane.tab.title', key: TAB_ID, locale: NS,
          }, SideChatTitle))
        })
      },
    }
  },
})
