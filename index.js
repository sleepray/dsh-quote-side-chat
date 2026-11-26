/**
 * dsh-quote-side-chat — Host half.
 *
 * Exposes one JSON API under /quote-chat/api:
 *   - send         : deliver a composed user message (text + quote blocks) to
 *                    an existing main-conversation agent.
 *   - side.start   : create a hidden ordinary side session for this plugin and
 *                    ask the first question in it.
 *   - side.ask     : continue a side session.
 *   - side.stop    : cancel the side session's current turn.
 *   - side.state   : running flag + last assistant text, for polling.
 *
 * Side sessions follow the pattern proven by dsh-side-chat-plus: an ORDINARY
 * session (no `origin: 'subagent'`) whose `meta.parentSession` points at the
 * launching conversation, archived so it stays out of the session list, and
 * un-archived only while a turn runs (DSH rejects model steps for archived
 * sessions).
 */

import { randomUUID } from 'node:crypto'

export const name = 'dsh-quote-side-chat'

export const inject = ['webServer', 'agents', 'sessions', 'workspaceRegistry', 'sessionQuery']

const API_PREFIX = '/quote-chat/api'
const SIDE_ARCHIVE_QUEUE = new Map()
const PENDING_TURNS = new Map()

function writeJson(res, status, body) {
  const text = JSON.stringify(body)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(text)
}

function ok(res, value) {
  writeJson(res, 200, { ok: true, value })
}

function fail(res, status, code, message) {
  writeJson(res, status, { ok: false, error: { code, message } })
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) throw new Error('request body too large')
    chunks.push(chunk)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  if (raw.trim() === '') return {}
  return JSON.parse(raw)
}

function userMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

/** Compose the user-visible message body from quotes + replies + free text. */
function composeMessage(quotes, text) {
  const parts = []
  for (let i = 0; i < quotes.length; i += 1) {
    const quote = quotes[i]
    const body = String(quote?.text ?? '').trim()
    if (body === '') continue
    const reply = String(quote?.reply ?? '').trim()
    parts.push(`> [引用 ${i + 1}] ${body}`)
    if (reply !== '') parts.push(`↳ 回复：${reply}`)
    parts.push('')
  }
  const free = String(text ?? '').trim()
  if (free !== '') parts.push(free)
  return parts.join('\n').trim()
}

function requireString(payload, key) {
  const value = payload?.[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`missing "${key}"`)
  }
  return value.trim()
}

function queueArchive(sessionId, op) {
  const previous = SIDE_ARCHIVE_QUEUE.get(sessionId) ?? Promise.resolve()
  const next = previous.then(op, op)
  SIDE_ARCHIVE_QUEUE.set(sessionId, next.then(() => {}, () => {}))
  return next
}

export function apply(ctx) {
  const archiveSide = (sessionId) =>
    queueArchive(sessionId, () => ctx.workspaceRegistry.archiveSession(sessionId)).catch(() => {})

  const unarchiveSide = (sessionId) => {
    const unarchive = ctx.workspaceRegistry.unarchiveSession
    if (typeof unarchive !== 'function') return Promise.resolve()
    return queueArchive(sessionId, () => unarchive.call(ctx.workspaceRegistry, sessionId))
  }

  const settleTurn = (sessionId) => {
    const open = (PENDING_TURNS.get(sessionId) ?? 1) - 1
    if (open > 0) {
      PENDING_TURNS.set(sessionId, open)
      return
    }
    PENDING_TURNS.set(sessionId, 0)
    void archiveSide(sessionId)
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
    void agent.whenIdle().then(
      () => settleTurn(sessionId),
      () => settleTurn(sessionId),
    )
  }

  /** Last assistant text found in the session log, for polling clients. */
  const lastAssistantText = async (sessionId) => {
    try {
      const read = await ctx.sessionQuery.readSession(sessionId)
      const events = read?.events ?? []
      for (let i = events.length - 1; i >= 0; i -= 1) {
        const event = events[i]
        const content = event?.message?.content ?? event?.content
        if (!Array.isArray(content)) continue
        if (event?.role !== 'assistant' && event?.message?.role !== 'assistant') continue
        const text = content
          .filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text)
          .join('\n')
          .trim()
        if (text !== '') return text
      }
    } catch {
      /* transcript unavailable — report nothing rather than failing the poll */
    }
    return ''
  }

  const api = {
    /** Deliver the composed message to an existing main-conversation agent. */
    async send(payload) {
      const sessionId = requireString(payload, 'sessionId')
      const quotes = Array.isArray(payload?.quotes) ? payload.quotes : []
      const text = composeMessage(quotes, payload?.text)
      if (text === '') return { delivered: false, reason: 'empty' }

      const agent = ctx.agents.get(sessionId)
      if (agent === undefined) return { delivered: false, reason: 'agent-unavailable', text }
      try {
        agent.followup(userMessage(text))
        return { delivered: true, text }
      } catch (error) {
        return { delivered: false, reason: error instanceof Error ? error.message : String(error), text }
      }
    },

    /** Create a hidden side session and ask the first question in it. */
    async 'side.start'(payload) {
      const parentSessionId = requireString(payload, 'parentSessionId')
      const text = requireString(payload, 'text')
      const parent = ctx.agents.get(parentSessionId)
      if (parent === undefined) throw new Error('parent conversation is not live')

      const selected = parent.model?.current?.()
      const childId = `quote-chat-${randomUUID()}`
      const handle = await ctx.agents.create({
        sessionId: childId,
        meta: { parentSession: parentSessionId },
        agentOptions: {
          ...(selected?.provider === undefined ? {} : { provider: selected.provider }),
          ...(selected?.model === undefined ? {} : { model: selected.model }),
        },
      })
      await archiveSide(childId)
      await deliverToSide(handle.agent, childId, text)
      return { childId }
    },

    /** Continue an existing side session. */
    async 'side.ask'(payload) {
      const childId = requireString(payload, 'childId')
      const text = requireString(payload, 'text')
      const agent = ctx.agents.get(childId)
      if (agent === undefined) throw new Error('side session is not live')
      await deliverToSide(agent, childId, text)
      return { accepted: true }
    },

    /** Cancel the running turn of a side session. */
    async 'side.stop'(payload) {
      const childId = requireString(payload, 'childId')
      const agent = ctx.agents.get(childId)
      if (agent !== undefined) {
        agent.cancel({ kind: 'user' })
      }
      return { accepted: true }
    },

    /** Poll helper: running flag + latest assistant text. */
    async 'side.state'(payload) {
      const childId = requireString(payload, 'childId')
      const agent = ctx.agents.get(childId)
      const running = agent !== undefined && agent.status === 'running'
      return { running, text: await lastAssistantText(childId) }
    },
  }

  ctx.effect(() =>
    ctx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: async (req, res) => {
        if (req.method !== 'POST') {
          fail(res, 405, 'method-error', 'POST only')
          return
        }
        const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
        const method = pathname.startsWith(`${API_PREFIX}/`)
          ? decodeURIComponent(pathname.slice(API_PREFIX.length + 1))
          : ''
        const handler = Object.prototype.hasOwnProperty.call(api, method) ? api[method] : undefined
        if (handler === undefined) {
          fail(res, 404, 'not-found', `unknown method "${method}"`)
          return
        }
        try {
          const payload = await readJsonBody(req)
          ok(res, await handler(payload))
        } catch (error) {
          fail(res, 400, 'bad-request', error instanceof Error ? error.message : String(error))
        }
      },
    }),
  )
}
