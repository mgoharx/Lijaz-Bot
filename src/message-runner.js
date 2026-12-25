// Keep replies ordered within a chat and avoid processing duplicate deliveries.
export function createMessageRunner({ now = Date.now, ttl = 300000, maxRecent = 2000, maxPendingPerChat = 20 } = {}) {
  const recent = new Map()
  const chats = new Map()

  function run(chat, id, task) {
    const time = now()
    for (const [key, seenAt] of recent) {
      if (time - seenAt < ttl) break
      recent.delete(key)
    }
    const key = id ? JSON.stringify([chat, id]) : undefined
    if (key && recent.has(key)) return Promise.resolve(false)
    const state = chats.get(chat) || { tail: Promise.resolve(), pending: 0 }
    if (state.pending >= maxPendingPerChat) return Promise.resolve(false)
    if (key) {
      recent.set(key, time)
      while (recent.size > maxRecent) recent.delete(recent.keys().next().value)
    }
    state.pending++
    chats.set(chat, state)
    const result = state.tail.then(task).then(() => true)
    state.tail = result.catch(() => {})
    return result.finally(() => {
      state.pending--
      if (state.pending === 0 && chats.get(chat) === state) chats.delete(chat)
    })
  }
  return { run }
}
