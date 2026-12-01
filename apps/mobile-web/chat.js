const byId = id => document.getElementById(id)
const statusText = text => { byId('status').textContent = text }
const post = (path, body) => fetch(path, { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) })
if (byId('login')) byId('login').onsubmit = async event => {
  event.preventDefault()
  try {
    const response = await post('/session', {password:byId('password').value})
    if (response.ok) return location.reload()
    statusText(response.status === 429 ? '尝试次数过多，请稍后再试。' : '口令验证失败。')
  } catch { statusText('网络未连接，请重试。') }
}
if (byId('compose')) {
  const list = byId('messages'), input = byId('text'), button = byId('compose').querySelector('button')
  const seen = new Set(Array.from(list.children, item => item.className + '/' + item.dataset.id))
  const append = (role, id, content) => {
    if (seen.has(role + '/' + id)) return
    seen.add(role + '/' + id)
    const node = document.createElement('li')
    node.className = role
    node.textContent = content
    list.append(node)
    list.scrollTop = list.scrollHeight
  }
  list.scrollTop = list.scrollHeight
  if (list.dataset.legacy === 'true') {
    const poll = async () => {
      try {
        if (document.hidden) return
        const response = await fetch('/recent')
        if (response.status === 401) return location.reload()
        if (!response.ok) throw Error()
        for (const m of (await response.json()).messages) append(m.role === 'user' ? 'me' : 'famila',m.id,m.content)
      } catch { statusText('正在重新连接…') }
      finally { setTimeout(poll,5000) }
    }
    setTimeout(poll,1000)
  } else {
  const feed = new EventSource('/feed?after=' + list.dataset.cursor)
  feed.onopen = () => statusText('')
  feed.onerror = () => {
    statusText('正在重新连接…')
    if (feed.readyState === EventSource.CLOSED) location.reload()
  }
  feed.addEventListener('bubble', event => {
    const bubble = JSON.parse(event.data)
    append('famila', String(bubble.cursor), bubble.content)
  })
  }
  let pending = JSON.parse(localStorage.getItem('pending-message') || 'null')
  if (pending && seen.has('me/' + pending.id)) { pending = null; localStorage.removeItem('pending-message') }
  if (pending) input.value = pending.text
  byId('compose').onsubmit = async event => {
    event.preventDefault()
    const text = input.value.trim()
    if (!text || button.disabled) return
    if (!pending || pending.text !== text) pending = {id:crypto.randomUUID(),text}
    localStorage.setItem('pending-message',JSON.stringify(pending))
    button.disabled = input.disabled = true
    try {
      const response = await post('/say', pending)
      if (response.status === 401) return location.reload()
      if (!response.ok) throw Error()
      append('me',pending.id,text)
      localStorage.removeItem('pending-message')
      pending = null
      input.value = ''
      statusText('已送达')
    } catch { statusText('尚未确认送达，可点发送重试。') }
    finally { button.disabled = input.disabled = false }
  }
}
