// Shared by the authenticated mobile view and the owner workbench.
async function mountMemory(host, headers = {}, mobile = false) {
  const node = (tag, text, cls) => {
    const e = document.createElement(tag)
    if (text != null) e.textContent = text
    if (cls) e.className = cls
    return e
  }
  const message = node('p', '正在读取记忆…')
  message.setAttribute('role', 'status')
  const body = node('div')
  host.replaceChildren(message, body)
  const date = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false }) : '尚未整理')
  async function request(path = '', data, binary = false) {
    const r = await fetch(path.startsWith('/') ? path : '/api/memory' + path, {
      headers: data ? { ...headers, 'content-type': 'application/json' } : headers,
      method: data ? 'POST' : 'GET',
      cache: 'no-store',
      body: data ? JSON.stringify(data) : undefined
    })
    if (!r.ok) {
      const problem = await r.json().catch(() => ({}))
      throw Error(problem.message || (r.status === 401 ? '请重新登录' : '当前无法读取记忆'))
    }
    return binary ? r.blob() : r.json()
  }
  function button(text, action) {
    const b = node('button', text, 'btn btn-sm')
    b.type = 'button'
    b.onclick = async () => {
      b.disabled = true
      try {
        await action()
      } catch (e) {
        message.textContent = e.message
      } finally {
        b.disabled = false
      }
    }
    return b
  }
  function imageTile(image, bind) {
    const isGen = typeof image.id === 'string' && image.id.startsWith('genimg_')
    const path = bind
      ? (isGen ? (mobile ? '/api/generated/' : '/generated/') : (mobile ? '/api/media/' : '/media/')) + image.id
      : '/api/memory/images/' + image.id
    const b = button('', async () => {
      if (bind) return bind(image.id)
      const url = URL.createObjectURL(await request(path, null, true))
      const dialog = node('dialog'),
        photo = node('img')
      photo.alt = image.caption || '永久参考图'
      photo.src = url
      photo.style.maxWidth = '85vw'
      photo.style.maxHeight = '78vh'
      dialog.append(
        photo,
        button('关闭', () => dialog.close())
      )
      dialog.onclose = () => {
        URL.revokeObjectURL(url)
        dialog.remove()
      }
      dialog.onclick = () => dialog.close()
      document.body.append(dialog)
      dialog.showModal()
    })
    const img = node('img')
    img.width = 72
    img.height = 72
    img.alt = bind ? '选中并绑定' : image.caption || '打开参考图'
    img.loading = 'lazy'
    b.append(img)
    if (mobile) img.src = path + '?thumb=1'
    else
      request(path + '?thumb=1', null, true)
        .then((blob) => {
          img.src = URL.createObjectURL(blob)
          img.onload = img.onerror = () => URL.revokeObjectURL(img.src)
        })
        .catch(() => {
          img.alt = '不可用'
        })
    return b
  }
  async function change(action, row, value) {
    message.textContent = action === 'reflect' ? '正在整理，请稍候…' : '正在保存…'
    const result = await request('', { action, id: row?.id, version: row?.version, value })
    await load()
    message.textContent = result.interrupted
      ? '有新消息，本次整理已让路。'
      : action === 'reflect'
        ? '已检查 ' + result.processed + ' 条新增记录'
        : '已更新'
  }
  async function load() {
    const { counts, entries, assets, owner, cursor, busy, recent } = await request()
    message.textContent = ''
    const overview = node('section', null, 'card')
    overview.append(
      node('h3', '关键记忆'),
      node(
        'p',
        ['人物', '项目', '经历', '成长', '约定']
          .map((k) => k + ' ' + (counts.find((c) => c.kind === k)?.n || 0))
          .join(' · ')
      ),
      node('p', '永久参考图 ' + assets.length + ' 张'),
      node('small', '上次整理　' + date(cursor.last_session_run_at))
    )
    if (owner) {
      const run = button(busy ? '整理中…' : '立即整理一次', () => change('reflect'))
      run.disabled = busy
      overview.append(run)
    }
    if (assets.length) {
      const gallery = node('details')
      gallery.append(node('summary', '查看全部永久参考图'))
      gallery.ontoggle = () => {
        if (gallery.open && gallery.childElementCount === 1) gallery.append(...assets.map((a) => imageTile(a)))
      }
      overview.append(gallery)
    }
    body.replaceChildren(overview)
    for (const row of entries.sort((a, b) => b.pinned - a.pinned)) {
      const card = node('details', null, 'card')
      const title = node('summary', (row.pinned ? '置顶 · ' : '') + row.kind + '　' + row.title)
      if (mobile && row.updated) {
        title.append(node('time', new Date(row.updated).toLocaleString('zh-CN', {
          timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
        })))
      }
      card.append(title, node('p', row.summary))
      body.append(card)
      card.ontoggle = async () => {
        if (!card.open || card.dataset.loaded) return
        card.dataset.loaded = '1'
        try {
          const r = await request('/' + row.id)
          const d = r.details
          for (const [label, text] of [
            ['别名', r.aliases.join('、')],
            ['依据', r.basis],
            ['重要度', Math.round(r.importance * 100) + '%'],
            ['阶段', r.promise_stage],
            ['外观', d.appearance],
            ['当时的印象', d.impression],
            ['主人纠正', d.ownerFact && d.ownerFact !== r.summary ? d.ownerFact : ''],
            ['后续记录', d.updates?.join('\n')],
            ['原对话', d.occurredAt && date(d.occurredAt)],
            ['关联', r.relations.map((e) => (e.origin === r.id ? e.targetName : e.originName)).join('、')]
          ])
            if (text) card.append(node('p', label + '　' + text))
          card.append(...r.assets.map((a) => imageTile(a)))
          card.append(node('p', '第 ' + r.version + ' 版 · ' + date(r.updated)))
          for (const h of r.history)
            card.append(node('p', '第 ' + h.version + ' 版 · ' + date(h.updated) + '　' + h.summary))
          if (!owner) return
          card.append(
            button(r.pinned ? '取消置顶' : '置顶', () => change(r.pinned ? 'unpin' : 'pin', r)),
            button('纠正事实', () => {
              const active = card.querySelector('textarea')
              if (active) {
                active.focus()
                return
              }
              const editor = node('div')
              const field = node('textarea')
              field.value = r.summary
              field.maxLength = 500
              field.rows = 5
              field.setAttribute('aria-label', '修订事实')
              editor.append(
                field,
                button('保存修订', () => change('correct', r, field.value)),
                button('取消', () => editor.remove())
              )
              card.append(editor)
              field.focus()
            }),
            button('删除', () => {
              if (confirm('删除这条记忆和仅由它引用的永久图？')) return change('delete', r)
            })
          )
          if (recent.length && r.kind !== '关系') {
            const bind = node('details')
            bind.append(node('summary', '从近期图片添加永久参考图'))
            bind.ontoggle = () => {
              if (bind.open && bind.childElementCount === 1)
                bind.append(
                  ...recent.map((a) =>
                    imageTile(a, (id) => {
                      if (confirm('永久保留并关联这张图片？')) return change('archive', r, id)
                    })
                  )
                )
            }
            card.append(bind)
          }
        } catch (e) {
          message.textContent = e.message
          delete card.dataset.loaded
        }
      }
    }
  }
  try {
    await load()
  } catch (e) {
    message.textContent = e.message
  }
}
if (document.querySelector('#memory-page')) void mountMemory(document.querySelector('#memory-page'), {}, true)
