/**
 * dsh-quote-side-chat —— Host 侧。
 *
 * 主对话的「一起发送」走宿主输入框自己的提交流水线（浏览器侧 setDraft + submit），
 * 这里只负责边做边聊的侧聊会话。对浏览器暴露一条精确路由：
 *
 *   POST /api/quote-chat   body: { op, ... }
 *     - side.models : 宿主模型目录 + 主对话当前模型（供侧聊的模型 / 推理等级选择）
 *     - side.prepare: 先从主对话分叉出侧聊会话（用户打字时预热），不发消息
 *     - side.start  : 从主对话分叉出侧聊会话，并问第一句
 *     - side.ask    : 在已有侧聊里继续问；主对话有了新的已完成回合时自动重新分叉
 *     - side.stop   : 停止侧聊当前这一轮
 *     - side.state  : 运行状态 + 已落盘的问答列表，每条带用时 / 首字 / 缓存命中（供浏览器轮询）
 *
 * 做法与 Claude Code 的 /btw 一致：侧聊继承主对话截至最近一个已完成回合的全部历史
 * （宿主原生的 sessionController.fork），所以能直接回答「上面那段说的是什么」。
 * 分叉出的会话平时归档以免出现在会话列表里，只在回合运行期间解档
 * （DSH 拒绝为已归档会话执行模型步骤）。
 */

import { createHash } from 'node:crypto'

export const name = 'dsh-quote-side-chat'

export const inject = ['connection', 'agents', 'workspaceRegistry', 'sessionQuery', 'sessionController']

const ROUTE = '/api/quote-chat'

/** 每条侧聊用户消息前面的说明行；读回日志时按这个前缀剥掉，只显示用户原话。 */
const HEADER_RE = /^〔侧聊[^〕\n]*〕\n\n/u

/** 告诉浏览器侧这个 host 支持哪些能力；浏览器侧据此判断 host 是否还是旧版本。 */
const FEATURES = ['fork', 'model', 'stream', 'timing']

const ARCHIVE_QUEUE = new Map()
const PENDING_TURNS = new Map()
/** childId → { parentSessionId, forkedAt }：forkedAt 是分叉时主对话最后一个 turn/end 的 seq。 */
const FORKS = new Map()
/** childId → 正在生成的这一段：{ attemptId, text, reasoning }；生成结束（落盘）后删除。 */
const LIVE = new Map()
/** childId → 每次生成第一段输出（正文或思考）到达的时间戳，用来算「首字」；只在内存里，宿主重启后旧问答不显示首字。 */
const FIRST_OUTPUT = new Map()

/*
 * 缓存路由：让侧聊请求落到主对话所在的上游机器。
 *
 * 有的上游按「会话」把请求钉在某台机器上，提示缓存只存在那台机器上：
 *   - OpenCode Go 看请求头 x-opencode-session；dsh-opencode-go 直接填 DSH 会话 id，
 *     同一个值还会作为请求体里的 prompt_cache_key 发出。
 * 分叉出的侧聊是新会话 id，会被分到别的机器，主对话几十万 token 的缓存一点都用不上。
 * 这里只在「值恰好等于某个侧聊会话 id、且侧聊和主对话用同一个模型」时换成主对话的值，
 * 其余请求一律原样放行；不发这类路由信息的 provider（DeepSeek 官方、Anthropic 等）完全不受影响。
 */
const ROUTING_HEADERS = ['x-opencode-session']
/** 和 dsh-opencode-go 的 opencodeSessionValue 一致：普通字符原样发出，否则加前缀后哈希。 */
const GO_SESSION_PREFIX = 'dsh-go-session-v1-'
function goSessionValue(sessionId) {
  if (!/[^\x21-\x7e]/.test(sessionId) && !sessionId.startsWith(GO_SESSION_PREFIX)) return sessionId
  return GO_SESSION_PREFIX + createHash('sha256').update(sessionId, 'utf16le').digest('base64url')
}
/** 侧聊发出的路由值 → 应换成的主对话路由值；只登记和主对话同模型的侧聊。 */
const PINS = new Map()
/** 主对话会话 id → 它最近一次经 pi-ai 发出的路由值（含 router 插件改写后的值）。 */
const PI_ROUTES = new Map()

/** 改写一组请求头；返回新的 Headers，没有要改的返回 undefined。 */
function pinnedHeaders(raw) {
  if (PINS.size === 0 || raw === undefined || raw === null) return undefined
  const headers = new Headers(raw)
  let changed = false
  for (const name of ROUTING_HEADERS) {
    const value = headers.get(name)
    const target = value === null ? undefined : PINS.get(value)
    if (target !== undefined) {
      headers.set(name, target)
      changed = true
    }
  }
  return changed ? headers : undefined
}

/** 改写请求体里的 prompt_cache_key（只认 JSON 字符串里这个精确字段）。 */
function pinnedBody(body) {
  if (PINS.size === 0 || typeof body !== 'string' || !body.includes('"prompt_cache_key"')) return undefined
  let next = body
  for (const [from, to] of PINS) {
    next = next.split(`"prompt_cache_key":${JSON.stringify(from)}`).join(`"prompt_cache_key":${JSON.stringify(to)}`)
  }
  return next === body ? undefined : next
}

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
    id: globalThis.crypto.randomUUID(),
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
 * @param {{ lookup: boolean, kind?: string }} options
 */
function framed(text, { lookup, kind }) {
  const tag = kind === 'summary' ? '侧聊·摘要' : '侧聊'
  const base = '从这里开始是用户在主对话旁边开的侧聊：上面的历史就是主对话，侧聊里的回答不会进入主对话，也不要继续执行主对话里的任务。'
  const rule = lookup
    ? `${base}需要时可以只读查看工作区文件，不要修改任何文件；回答尽量简洁。`
    : `${base}本轮不要调用任何工具，只根据已有的对话内容直接、简洁地回答。`
  return `〔${tag}：${rule}〕\n\n${text}`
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

/** 主对话最后一个 turn/end 的 seq；从日志尾部往前找，不读整份日志。 */
function lastTurnEnd(agent) {
  const session = agent?.session
  if (typeof session?.eventAt !== 'function') return undefined
  for (let seq = Number(session.seq) - 1; seq >= 0; seq -= 1) {
    if (session.eventAt(seq)?.type === 'turn/end') return seq
  }
  return undefined
}

/**
 * 把「问 → 答」从侧聊自己的事件里读出来；答取两条提问之间最后一段非空助手文本。
 * 每条还带耗时统计：durationMs（提问到回合结束）、firstOutputMs（提问到第一段输出）、
 * cacheHit（这条的第一次模型请求里，缓存读取占提示词的比例，0~1）。
 * @param firstOutputs 这个侧聊会话在内存里记下的首段输出时间戳（可为空）
 */
function exchangesFrom(events, firstOutputs = []) {
  const exchanges = []
  for (const event of events) {
    if (event?.type === 'user/message') {
      // 宿主注入的运行时上下文也是 user/message，但 source.kind 不是 'user'，不算提问。
      if (event.data?.source?.kind !== 'user') continue
      const raw = textOf(event.data?.content)
      if (!raw.startsWith('〔侧聊')) continue
      exchanges.push({
        question: raw.replace(HEADER_RE, ''),
        answer: '',
        summary: raw.startsWith('〔侧聊·摘要'),
        time: typeof event.time === 'number' ? event.time : undefined,
      })
    } else if (event?.type === 'assistant/message' && exchanges.length > 0) {
      const last = exchanges[exchanges.length - 1]
      const text = textOf(event.data?.message?.content)
      if (text !== '') last.answer = text
      // 只看第一次请求：它是否命中缓存决定了要等多久；查文件的后续请求几乎总是命中
      const usage = event.data?.usage
      if (last.cacheHit === undefined && usage !== undefined) {
        const input = Number(usage.inputTokens ?? 0)
        const cached = Number(usage.cacheReadTokens ?? 0)
        if (input + cached > 0) last.cacheHit = cached / (input + cached)
      }
    }
    if (event?.type === 'turn/end' && exchanges.length > 0) {
      const last = exchanges[exchanges.length - 1]
      if (last.durationMs === undefined && last.time !== undefined && typeof event.time === 'number') {
        last.durationMs = Math.max(0, event.time - last.time)
      }
    }
    if (event?.type === 'turn/end' && event.data?.reason?.kind === 'error' && exchanges.length > 0) {
      // 模型报错（如账号没开这个模型的权限）时把原因带给浏览器，而不是只显示「没有回答」
      const last = exchanges[exchanges.length - 1]
      const message = event.data.reason.error?.message
      if (last.answer === '' && typeof message === 'string') last.error = message.slice(0, 400)
    }
  }
  // 首字：提问之后、下一条提问之前最早的一段输出
  exchanges.forEach((item, index) => {
    if (item.time === undefined) return
    const until = exchanges[index + 1]?.time ?? Infinity
    const first = firstOutputs.find((at) => at >= item.time && at < until)
    if (first !== undefined) item.firstOutputMs = first - item.time
  })
  return exchanges
}

export function apply(ctx) {
  // 侧聊回答边生成边显示：宿主在生成过程中广播 agent/assistant-stream，这里只收侧聊会话的增量。
  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const id = agent?.session?.id
    if (id === undefined || !FORKS.has(id)) return
    if (frame.type === 'start') {
      LIVE.set(id, { attemptId: frame.attemptId, text: '', reasoning: 0 })
      return
    }
    const live = LIVE.get(id)
    if (live === undefined || live.attemptId !== frame.attemptId) return
    if (frame.type === 'end') {
      LIVE.delete(id)
      return
    }
    if (!live.firstSeen && (frame.chunk?.type === 'text-delta' || frame.chunk?.type === 'reasoning-delta')) {
      live.firstSeen = true
      const list = FIRST_OUTPUT.get(id) ?? []
      list.push(Date.now())
      FIRST_OUTPUT.set(id, list.slice(-200))
    }
    if (frame.chunk?.type === 'text-delta') {
      live.text += frame.chunk.text
    } else if (frame.chunk?.type === 'reasoning-delta') {
      live.reasoning += frame.chunk.text.length
    }
  }, { global: true })

  // dsh-opencode-go 这类自带适配器的 provider 每次请求时才取全局 fetch；在这里包一层，
  // 只改写命中 PINS 的请求，出任何错都退回原样请求。插件停用时还原。
  ctx.effect(() => {
    const original = globalThis.fetch
    if (typeof original !== 'function') return () => {}
    const wrapped = function qscPinnedFetch(input, init) {
      try {
        if (PINS.size > 0) {
          const headers = pinnedHeaders(init?.headers ?? (input instanceof Request ? input.headers : undefined))
          const body = pinnedBody(init?.body)
          if (headers !== undefined || body !== undefined) {
            if (init?.headers === undefined && input instanceof Request && headers !== undefined) {
              input = new Request(input, { headers })
              if (body !== undefined) init = { ...init, body }
            } else {
              init = { ...init, ...(headers === undefined ? {} : { headers }), ...(body === undefined ? {} : { body }) }
            }
          }
        }
      } catch {
        /* 改写失败就按原请求发 */
      }
      return original.call(this, input, init)
    }
    globalThis.fetch = wrapped
    return () => {
      if (globalThis.fetch === wrapped) globalThis.fetch = original
    }
  }, 'quote-side-chat: pin side requests to the main chat route')

  // 宿主内置 pi-ai 的 provider（含 dsh-opencode-go-router 改写后的 ses_… 值）：
  // 先 next() 让其他插件处理完，记下主对话最终发出的值，侧聊请求换成它。
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    const out = next() ?? headers
    try {
      const id = request?.sessionId
      if (id === undefined || request?.purpose !== undefined) return out
      const fork = FORKS.get(id)
      if (fork === undefined) {
        for (const name of ROUTING_HEADERS) {
          const value = out.get(name)
          if (value) PI_ROUTES.set(`${id}\u0000${name}`, value)
        }
        return out
      }
      if (!fork.sameModel) return out
      for (const name of ROUTING_HEADERS) {
        const value = PI_ROUTES.get(`${fork.parentSessionId}\u0000${name}`)
        if (value) out.set(name, value)
      }
    } catch {
      /* 不影响请求本身 */
    }
    return out
  })

  /** 登记或撤销一个侧聊的路由改写：只有和主对话同 provider、同模型时才共享缓存路由。 */
  const updatePin = (childId, parent, selection) => {
    const fork = FORKS.get(childId)
    if (fork === undefined) return
    const main = parent?.model?.current?.()
    const sameModel = main !== undefined && (selection === undefined
      || (selection.provider === main.provider && selection.model === main.model))
    fork.sameModel = sameModel
    const from = goSessionValue(childId)
    if (sameModel) {
      PINS.set(childId, fork.parentSessionId)
      PINS.set(from, goSessionValue(fork.parentSessionId))
    } else {
      PINS.delete(childId)
      PINS.delete(from)
    }
  }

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

  /**
   * 决定侧聊这一轮用的模型：用户选了就用用户的，否则跟随主对话当前模型；推理等级可单独覆盖。
   * @param {object | undefined} parent 主对话 agent
   * @param {object} payload 浏览器传来的 { model?: { provider, model }, effort? }
   */
  const pickModel = (parent, payload) => {
    const main = parent?.model?.current?.()
    const chosen = payload?.model
    const base = typeof chosen?.provider === 'string' && typeof chosen?.model === 'string'
      ? { provider: chosen.provider, model: chosen.model }
      : main === undefined ? undefined : { provider: main.provider, model: main.model, reasoningEffort: main.reasoningEffort }
    if (base === undefined) return undefined
    const effort = typeof payload?.effort === 'string' && payload.effort !== '' ? payload.effort : base.reasoningEffort
    return effort === undefined ? { provider: base.provider, model: base.model } : { ...base, reasoningEffort: effort }
  }

  const deliverToSide = async (agent, sessionId, text, selection, parent) => {
    updatePin(sessionId, parent, selection)
    PENDING_TURNS.set(sessionId, (PENDING_TURNS.get(sessionId) ?? 0) + 1)
    await unarchiveSide(sessionId)
    try {
      // 直接作用在侧聊会话上；不走 sessionController.selectModel，它会顺带改掉全局默认模型。
      if (selection !== undefined) agent.model.select(selection)
      agent.followup(userMessage(text))
    } catch (error) {
      settleTurn(sessionId)
      throw error
    }
    void watchTurn(agent, sessionId)
  }

  /**
   * 让侧聊的团队模式和主对话一致。
   * 团队模式会往系统提示里加一段说明、往工具列表里加团队工具；分叉出的会话不继承这个状态，
   * 两边请求开头就不一样，主对话的提示缓存整段失效（实测 37 万 token 的会话首问要 47 秒）。
   */
  const matchTeamMode = async (parent, child) => {
    const teams = ctx.get('agentTeams')
    if (typeof teams?.isEnabled !== 'function' || typeof teams?.setEnabled !== 'function') return
    try {
      const want = teams.isEnabled(parent)
      if (teams.isEnabled(child) !== want) await teams.setEnabled(child, want)
    } catch {
      /* 团队服务不可用时只是缓存命中率低一些，不影响侧聊本身 */
    }
  }

  /** 从主对话最近一个已完成回合处分叉出一个隐藏的侧聊会话。 */
  const forkFrom = async (parentSessionId) => {
    const parent = ctx.agents.get(parentSessionId)
    if (parent === undefined) throw new Error('主对话当前未加载，先在主对话里发一句再试')
    const forkedAt = lastTurnEnd(parent)
    const { sessionId: childId } = await ctx.sessionController.fork({ sessionId: parentSessionId })
    await archiveSide(childId)
    FORKS.set(childId, { parentSessionId, forkedAt })
    const agent = ctx.agents.get(childId)
    if (agent === undefined) throw new Error('侧聊会话分叉后没有加载成功')
    // 侧聊会话在回答期间会被临时解档、出现在会话列表里；给它一个能认出来的名字，
    // 免得和主会话重名、看起来像多出来的一份。
    try {
      const titles = ctx.get('sessionTitle')
      if (typeof titles?.rename === 'function') {
        const mainTitle = parent?.session?.header?.title
        const label = typeof mainTitle === 'string' && mainTitle.trim() !== '' ? `边聊 · ${mainTitle.trim()}` : '边聊'
        titles.rename(agent.session, label)
      }
    } catch {
      /* 改名失败不影响侧聊本身 */
    }
    await matchTeamMode(parent, agent)
    return { parent, childId, agent }
  }

  const readExchanges = async (childId) => {
    const firstOutputs = FIRST_OUTPUT.get(childId) ?? []
    const own = ctx.agents.get(childId)?.session?.ownEvents?.()
    if (Array.isArray(own)) return exchangesFrom(own, firstOutputs)
    // 会话没加载（比如宿主重启后）：从磁盘读，跳过分叉时继承的主对话历史
    const read = await ctx.sessionQuery.readSession(childId)
    const events = read?.events ?? []
    return exchangesFrom(events.slice(Number(read?.inheritedEventCount ?? 0)), firstOutputs)
  }

  const ops = {
    async 'side.models'(payload) {
      const parentSessionId = requireString(payload, 'parentSessionId')
      const catalog = await ctx.sessionController.modelCatalog()
      const groups = (catalog?.groups ?? []).map((group) => ({
        id: group.id,
        name: group.name,
        models: (group.models ?? []).map((model) => ({
          id: model.id,
          name: model.name,
          efforts: (model.reasoning?.efforts ?? []).map((effort) => ({ id: effort.id, name: effort.name })),
          defaultEffort: model.reasoning?.defaultEffort,
        })),
      }))
      const main = ctx.agents.get(parentSessionId)?.model?.current?.() ?? catalog?.default
      return { groups, main: main === undefined ? null : { ...main } }
    },

    /** 预分叉：用户还在打字时先把主对话分叉好，不发消息。 */
    async 'side.prepare'(payload) {
      const parentSessionId = requireString(payload, 'parentSessionId')
      const { childId } = await forkFrom(parentSessionId)
      return { childId, features: FEATURES }
    },

    async 'side.start'(payload) {
      const parentSessionId = requireString(payload, 'parentSessionId')
      const text = requireString(payload, 'text')
      const { parent, childId, agent } = await forkFrom(parentSessionId)
      await deliverToSide(agent, childId, framed(text, { lookup: payload?.lookup === true, kind: payload?.kind }), pickModel(parent, payload), parent)
      return { childId, features: FEATURES }
    },

    async 'side.ask'(payload) {
      const childId = requireString(payload, 'childId')
      const parentSessionId = requireString(payload, 'parentSessionId')
      const text = requireString(payload, 'text')
      const message = framed(text, { lookup: payload?.lookup === true, kind: payload?.kind })
      const agent = ctx.agents.get(childId)
      if (agent === undefined) throw new Error('side-session-gone')
      const parent = ctx.agents.get(parentSessionId)
      const fork = FORKS.get(childId)
      const latest = lastTurnEnd(parent)
      // 主对话又完成了新回合：重新分叉，让侧聊看到最新内容（旧侧聊的问答由浏览器侧保留显示）
      const stale = fork !== undefined && latest !== undefined && (fork.forkedAt === undefined || latest > fork.forkedAt)
      if (stale && agent.status !== 'running' && (PENDING_TURNS.get(childId) ?? 0) === 0) {
        const next = await forkFrom(parentSessionId)
        await deliverToSide(next.agent, next.childId, message, pickModel(next.parent, payload), next.parent)
        return { childId: next.childId, reforked: true, features: FEATURES }
      }
      await deliverToSide(agent, childId, message, pickModel(parent, payload), parent)
      return { childId, reforked: false, features: FEATURES }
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
      const model = agent?.model?.current?.()
      const stream = running ? LIVE.get(childId) : undefined
      return {
        live: agent !== undefined,
        running,
        exchanges,
        model: model === undefined ? null : { ...model },
        streaming: stream === undefined ? null : { text: stream.text, reasoning: stream.reasoning },
      }
    },
  }


  /**
   * Agent-callable rename for the current conversation: the UI rename path goes
   * through the client, so a session cannot rename itself without this.
   */
  ctx.inject(['tools'], (tctx) => tctx.effect(() => tctx.tools.register({
    name: 'rename_session',
    description: 'Rename the current conversation. Use it when the user asks to change this session\'s title, or when the title no longer describes what the session is about.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'New title, 1-80 characters, single line, no surrounding quotes.' },
        sessionId: { type: 'string', description: 'Target session to rename. Omit to rename the conversation this tool is called from.' },
      },
      required: ['title'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { ok: { type: 'boolean' }, title: { type: 'string' }, error: { type: 'string' } },
      },
      render(_args, value) {
        return [{ type: 'text', text: value.ok ? `Renamed this conversation to "${value.title}".` : `Rename failed: ${value.error}` }]
      },
    },
    async execute(args, exec) {
      const title = String(args?.title ?? '').replace(/\s+/g, ' ').trim()
      if (title === '') return { ok: false, title: '', error: 'title is empty' }
      if (title.length > 80) return { ok: false, title: '', error: 'title is longer than 80 characters' }
      const explicit = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
      const targetId = explicit !== '' ? explicit : exec?.agent?.id
      if (targetId === undefined || targetId === '') return { ok: false, title: '', error: 'no session to rename' }
      try {
        // 走会话控制器：它按 sessionId 解析（必要时加载）目标会话，比只拿当前 agent 更通用。
        const controller = ctx.sessionController
        if (typeof controller?.rename === 'function') {
          const accepted = await controller.rename({ sessionId: targetId, title })
          return { ok: true, title: accepted?.title ?? title, sessionId: targetId }
        }
        const titles = ctx.get('sessionTitle')
        if (typeof titles?.rename !== 'function') return { ok: false, title: '', error: 'sessionTitle service is unavailable' }
        const agent = exec?.agent
        if (agent === undefined) return { ok: false, title: '', error: 'only the current conversation can be renamed on this host' }
        const accepted = titles.rename(agent.session, title)
        return { ok: true, title: accepted?.title ?? title, sessionId: targetId }
      } catch (error) {
        return { ok: false, title: '', error: error instanceof Error ? error.message : String(error) }
      }
    },
  }), 'quote-side-chat: rename tool'))

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ['POST'],
    requestBody: 'buffered',
    fetch: async (request) => {
      // Host admission fence: reject requests that are not a trusted same-origin
      // browser call or an authenticated API peer before touching any state.
      let rejection
      try {
        rejection = ctx.connection.requestRejection?.(request)
      } catch {
        // 老宿主的 connection 服务没有这道栅栏；engines.dsh 已声明 >=0.2.3
        rejection = undefined
      }
      if (rejection !== undefined) {
        return json(rejection, { ok: false, error: { code: 'not-admitted', message: 'request rejected by the host admission fence' } })
      }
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
