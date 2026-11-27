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
 *     - side.state  : 运行状态 + 已落盘的问答列表（供浏览器轮询）
 *
 * 做法与 Claude Code 的 /btw 一致：侧聊继承主对话截至最近一个已完成回合的全部历史
 * （宿主原生的 sessionController.fork），所以能直接回答「上面那段说的是什么」。
 * 分叉出的会话平时归档以免出现在会话列表里，只在回合运行期间解档
 * （DSH 拒绝为已归档会话执行模型步骤）。
 */

export const name = 'dsh-quote-side-chat'

export const inject = ['connection', 'agents', 'workspaceRegistry', 'sessionQuery', 'sessionController']

const ROUTE = '/api/quote-chat'

/** 每条侧聊用户消息前面的说明行；读回日志时按这个前缀剥掉，只显示用户原话。 */
const HEADER_RE = /^〔侧聊[^〕\n]*〕\n\n/u

/** 告诉浏览器侧这个 host 支持哪些能力；浏览器侧据此判断 host 是否还是旧版本。 */
const FEATURES = ['fork', 'model', 'stream']

const ARCHIVE_QUEUE = new Map()
const PENDING_TURNS = new Map()
/** childId → { parentSessionId, forkedAt }：forkedAt 是分叉时主对话最后一个 turn/end 的 seq。 */
const FORKS = new Map()
/** childId → 正在生成的这一段：{ attemptId, text, reasoning }；生成结束（落盘）后删除。 */
const LIVE = new Map()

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

/** 把「问 → 答」从侧聊自己的事件里读出来；答取两条提问之间最后一段非空助手文本。 */
function exchangesFrom(events) {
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
      const text = textOf(event.data?.message?.content)
      if (text !== '') exchanges[exchanges.length - 1].answer = text
    }
  }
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
    } else if (frame.chunk?.type === 'text-delta') {
      live.text += frame.chunk.text
    } else if (frame.chunk?.type === 'reasoning-delta') {
      live.reasoning += frame.chunk.text.length
    }
  }, { global: true })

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

  const deliverToSide = async (agent, sessionId, text, selection) => {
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
    await matchTeamMode(parent, agent)
    return { parent, childId, agent }
  }

  const readExchanges = async (childId) => {
    const own = ctx.agents.get(childId)?.session?.ownEvents?.()
    if (Array.isArray(own)) return exchangesFrom(own)
    // 会话没加载（比如宿主重启后）：从磁盘读，跳过分叉时继承的主对话历史
    const read = await ctx.sessionQuery.readSession(childId)
    const events = read?.events ?? []
    return exchangesFrom(events.slice(Number(read?.inheritedEventCount ?? 0)))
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
      await deliverToSide(agent, childId, framed(text, { lookup: payload?.lookup === true, kind: payload?.kind }), pickModel(parent, payload))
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
        await deliverToSide(next.agent, next.childId, message, pickModel(next.parent, payload))
        return { childId: next.childId, reforked: true, features: FEATURES }
      }
      await deliverToSide(agent, childId, message, pickModel(parent, payload))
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
