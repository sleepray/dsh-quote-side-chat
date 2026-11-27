/**
 * dsh-quote-side-chat —— Host 侧。
 *
 * 主对话的「一起发送」走宿主输入框自己的提交流水线（浏览器侧 setDraft + submit），
 * 这里只负责边做边聊的侧聊会话。对浏览器暴露一条精确路由：
 *
 *   POST /api/quote-chat   body: { op, ... }
 *     - side.start : 以主对话为父，建一个隐藏的普通会话，并问第一句
 *     - side.ask   : 在已有侧聊里继续问
 *     - side.stop  : 停止侧聊当前这一轮
 *     - side.state : 运行状态 + 已落盘的问答列表（供浏览器轮询）
 *
 * 侧聊会话沿用 dsh-side-chat-plus 验证过的做法：普通会话（不带 origin: 'subagent'），
 * meta.parentSession 指回主对话，平时归档以免出现在会话列表里，只在回合运行期间解档
 * （DSH 拒绝为已归档会话执行模型步骤）。
 */

import { randomUUID } from 'node:crypto'

export const name = 'dsh-quote-side-chat'

export const inject = ['connection', 'agents', 'workspaceRegistry', 'sessionQuery']

const ROUTE = '/api/quote-chat'

/**
 * 每条侧聊用户消息前面的说明行，以及可选的「所在消息前后文」块；
 * 读回日志时按这个前缀整体剥掉，只显示用户原话。
 */
const HEADER_RE = /^〔侧聊[^〕\n]*〕\n\n(?:〔所在消息前后文[^〕\n]*〕\n[\s\S]*?\n〔\/前后文〕\n\n)?/u
const MAX_BACKGROUND = 4000

/** 告诉浏览器侧这个 host 支持哪些可选字段；浏览器侧据此判断 host 是否还是旧版本。 */
const FEATURES = ['background']

const ARCHIVE_QUEUE = new Map()
const PENDING_TURNS = new Map()

function json(status, body) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
}

function requireString(payload, key) {
  const value = payload?.[key]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`missing "${key}"`)
  return value.trim()
}

function userMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * 给侧聊消息加上说明行。
 * @param {string} text 用户在侧聊里写的原话
 * @param {{ lookup: boolean, parentSessionId: string, kind?: string, background?: string }} options
 *   background 是浏览器侧截下的、选区所在那条主对话消息的前后文
 */
function framed(text, { lookup, parentSessionId, kind, background }) {
  const tag = kind === 'summary' ? '侧聊·摘要' : '侧聊'
  const rule = lookup
    ? `这是用户在主对话旁边开的独立侧聊，回答不会进入主对话。需要时可以只读查看当前工作区文件，或参考主会话 @[主会话](dsh-session:${parentSessionId})；不要修改任何文件，回答尽量简洁。`
    : '这是用户在主对话旁边开的独立侧聊，回答不会进入主对话。本轮不要调用任何工具，只根据下面的内容直接、简洁地回答。'
  const extra = typeof background === 'string' && background.trim() !== ''
    ? `〔所在消息前后文（主对话原文片段，仅供理解提问）〕\n${background.trim().slice(0, MAX_BACKGROUND)}\n〔/前后文〕\n\n`
    : ''
  return `〔${tag}：${rule}〕\n\n${extra}${text}`
}

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

function queueArchive(sessionId, op) {
  const previous = ARCHIVE_QUEUE.get(sessionId) ?? Promise.resolve()
  const next = previous.then(op, op)
  ARCHIVE_QUEUE.set(sessionId, next.then(() => {}, () => {}))
  return next
}

export function apply(ctx) {
  const archiveSide = (sessionId) =>
    queueArchive(sessionId, () => ctx.workspaceRegistry.archiveSession(sessionId)).catch(() => {})

  const unarchiveSide = (sessionId) => {
    const unarchive = ctx.workspaceRegistry.unarchiveSession
    if (typeof unarchive !== 'function') return Promise.resolve()
    return queueArchive(sessionId, () => unarchive.call(ctx.workspaceRegistry, sessionId)).catch(() => {})
  }

  const settleTurn = (sessionId) => {
    const open = (PENDING_TURNS.get(sessionId) ?? 1) - 1
    PENDING_TURNS.set(sessionId, Math.max(0, open))
    if (open <= 0) void archiveSide(sessionId)
  }

  /** 等回合真正开始后再等它结束；直接 whenIdle 可能在回合启动前就返回，导致过早归档。 */
  const watchTurn = async (agent, sessionId) => {
    try {
      const started = Date.now()
      while (agent.status !== 'running' && Date.now() - started < 5000) await sleep(60)
      await agent.whenIdle()
    } catch {
      /* 回合异常结束也要归档 */
    } finally {
      settleTurn(sessionId)
    }
  }

  const deliverToSide = async (agent, sessionId, text) => {
    PENDING_TURNS.set(sessionId, (PENDING_TURNS.get(sessionId) ?? 0) + 1)
    await unarchiveSide(sessionId)
    try {
      agent.followup(userMessage(text))
    } catch (error) {
      settleTurn(sessionId)
      throw error
    }
    void watchTurn(agent, sessionId)
  }

  /** 从会话日志里读出「问 → 答」列表；答取两条用户消息之间最后一段非空助手文本。 */
  const readExchanges = async (sessionId) => {
    const read = await ctx.sessionQuery.readSession(sessionId)
    const exchanges = []
    for (const event of read?.events ?? []) {
      if (event?.type === 'user/message') {
        // 宿主注入的运行时上下文也是 user/message，但 source.kind 不是 'user'，不算侧聊里的提问。
        if (event.data?.source?.kind !== 'user') continue
        const raw = textOf(event.data?.content)
        const summary = raw.startsWith('〔侧聊·摘要')
        exchanges.push({
          question: raw.replace(HEADER_RE, ''),
          answer: '',
          summary,
          time: typeof event.time === 'number' ? event.time : undefined,
        })
      } else if (event?.type === 'assistant/message' && exchanges.length > 0) {
        const text = textOf(event.data?.message?.content)
        if (text !== '') exchanges[exchanges.length - 1].answer = text
      }
    }
    return exchanges
  }

  const parentCwd = (parent) => {
    const header = parent?.session?.header
    return header?.cwd ?? header?.meta?.cwd
  }

  const ops = {
    async 'side.start'(payload) {
      const parentSessionId = requireString(payload, 'parentSessionId')
      const text = requireString(payload, 'text')
      const parent = ctx.agents.get(parentSessionId)
      if (parent === undefined) throw new Error('主对话当前未加载，先在主对话里发一句再试')

      const selected = parent.model?.current?.()
      const cwd = parentCwd(parent)
      const childId = `quote-chat-${randomUUID()}`
      const handle = await ctx.agents.create({
        sessionId: childId,
        meta: { parentSession: parentSessionId, ...(cwd === undefined ? {} : { cwd }) },
        agentOptions: {
          ...(selected?.provider === undefined ? {} : { provider: selected.provider }),
          ...(selected?.model === undefined ? {} : { model: selected.model }),
          ...(selected?.reasoningEffort === undefined ? {} : { reasoningEffort: selected.reasoningEffort }),
        },
      })
      await archiveSide(childId)
      await deliverToSide(handle.agent, childId, framed(text, {
        lookup: payload?.lookup === true, parentSessionId, kind: payload?.kind, background: payload?.background,
      }))
      return { childId, features: FEATURES }
    },

    async 'side.ask'(payload) {
      const childId = requireString(payload, 'childId')
      const parentSessionId = requireString(payload, 'parentSessionId')
      const text = requireString(payload, 'text')
      const agent = ctx.agents.get(childId)
      if (agent === undefined) throw new Error('side-session-gone')
      await deliverToSide(agent, childId, framed(text, {
        lookup: payload?.lookup === true, parentSessionId, kind: payload?.kind, background: payload?.background,
      }))
      return { accepted: true, features: FEATURES }
    },

    async 'side.stop'(payload) {
      const childId = requireString(payload, 'childId')
      ctx.agents.get(childId)?.cancel({ kind: 'user' })
      return { accepted: true }
    },

    async 'side.state'(payload) {
      const childId = requireString(payload, 'childId')
      const agent = ctx.agents.get(childId)
      const running = agent !== undefined
        && (agent.status === 'running' || (PENDING_TURNS.get(childId) ?? 0) > 0)
      let exchanges = []
      try {
        exchanges = await readExchanges(childId)
      } catch {
        /* 日志暂时读不到时只报运行状态，不让轮询失败 */
      }
      return { live: agent !== undefined, running, exchanges }
    },
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      let payload
      try {
        payload = await request.json()
      } catch {
        return json(400, { ok: false, error: { code: 'bad-json', message: 'invalid JSON body' } })
      }
      const op = typeof payload?.op === 'string' ? payload.op : ''
      const handler = Object.prototype.hasOwnProperty.call(ops, op) ? ops[op] : undefined
      if (handler === undefined) {
        return json(404, { ok: false, error: { code: 'not-found', message: `unknown op "${op}"` } })
      }
      try {
        return json(200, { ok: true, value: await handler(payload) })
      } catch (error) {
        return json(400, {
          ok: false,
          error: { code: 'bad-request', message: error instanceof Error ? error.message : String(error) },
        })
      }
    },
  }), 'quote-side-chat: /api/quote-chat')
}
