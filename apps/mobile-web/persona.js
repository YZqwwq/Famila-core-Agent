// Owner-only Character Card & Visual Anchor Images manager.
async function mountPersona(host, headers = {}) {
  const node = (tag, text, cls) => {
    const e = document.createElement(tag)
    if (text != null) e.textContent = text
    if (cls) e.className = cls
    return e
  }
  const toastEl = node('p', '正在读取人物设定卡…', 'fm-att-toast')
  toastEl.setAttribute('role', 'status')
  const body = node('div', null, 'fm-att-body')
  host.replaceChildren(toastEl, body)

  let toastTimer = null
  const showToast = (msg, isError = false) => {
    if (toastTimer) clearTimeout(toastTimer)
    toastEl.textContent = msg || ''
    toastEl.className = isError ? 'fm-att-toast is-error' : 'fm-att-toast'
    if (msg && !isError) {
      toastTimer = setTimeout(() => {
        if (toastEl.textContent === msg) toastEl.textContent = ''
      }, 3600)
    }
  }

  async function api(path, payload, method) {
    const m = method || (payload !== undefined ? 'POST' : 'GET')
    const r = await fetch('/api/persona' + path, {
      method: m,
      headers: payload !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      cache: 'no-store'
    })
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      throw Error(err.error || (r.status === 401 ? '请重新登录' : '操作失败'))
    }
    return r.json()
  }

  function btn(text, onClick, cls = 'fm-att-btn is-ghost') {
    const b = node('button', text, cls)
    b.type = 'button'
    b.onclick = async () => {
      b.disabled = true
      try {
        await onClick()
      } catch (e) {
        showToast(e.message || '操作失败', true)
      } finally {
        b.disabled = false
      }
    }
    return b
  }

  function render(data, mindStickers = null) {
    const { card, anchors = [], availableAssets = [] } = data
    body.replaceChildren()

    // ─── 0. 当前头像区 ───
    const avHead = node('div', null, 'fm-pair fm-group')
    avHead.append(
      node('span', '当前聊天头像'),
      node('span', 'Famila 也可自己在对话里随时更换', 'fm-att-group-tip')
    )
    body.append(avHead)

    const avSec = node('section', null, 'fm-per-sec fm-per-avatar-card')
    const avRow = node('div', null, 'fm-per-avatar-row')
    const avCircle = node('div', null, 'fm-per-avatar-circle')
    const hasCustomAvatar = Number(card.avatarUpdatedAt) > 0
    if (hasCustomAvatar) {
      const avImg = node('img')
      avImg.src = `/api/avatar?v=${Number(card.avatarUpdatedAt)}`
      avImg.alt = 'Famila 当前头像'
      avCircle.append(avImg)
    } else {
      avCircle.innerHTML = '<svg viewBox="0 0 64 64" aria-hidden="true"><path fill="#fff" d="M10 33 12 14q1-3 4-1l11 7q6-1 11 0l10-7q3-2 4 1l2 19C59 59 5 59 10 33Z"/><path fill="#cecaff" d="m16 19 7 4-8 5zm32 0-7 4 8 5z"/><g fill="#303568"><ellipse cx="23" cy="34" rx="2.3" ry="3.5"/><ellipse cx="41" cy="34" rx="2.3" ry="3.5"/></g><path d="M28 39q4 5 8 0" stroke="#303568" fill="none" stroke-width="2" stroke-linecap="round"/><path d="m33 6 2 6 5 2-5 2-2 6-2-6-5-2 5-2Z" fill="#ffe295"/></svg>'
      avCircle.classList.add('is-default')
    }

    const avMeta = node('div', null, 'fm-per-info')
    const avTop = node('div', null, 'fm-pair')
    avTop.append(
      node('strong', hasCustomAvatar ? '已启用自定义头像' : '默认图标'),
      node('span', hasCustomAvatar ? '实时同步生效' : '可由她自画更换', 'fm-att-pill')
    )
    avMeta.append(
      avTop,
      node('p', '聊天列表、侧边栏和桌面端都会同步显示这张头像。你也可以直接上传，或在下方任一设定图点“设为头像”。', 'fm-per-desc')
    )

    const avInput = node('input')
    avInput.type = 'file'
    avInput.accept = 'image/*'
    avInput.hidden = true
    avInput.onchange = async () => {
      const f = avInput.files?.[0]
      if (!f) return
      try {
        const buf = await f.arrayBuffer()
        const r = await fetch('/api/persona/avatar/upload', {
          method: 'POST',
          headers: { ...headers, 'content-type': 'application/octet-stream' },
          body: buf,
          cache: 'no-store'
        })
        if (!r.ok) {
          const err = await r.json().catch(() => ({}))
          throw Error(err.error || '上传头像失败')
        }
        await load()
        showToast('已更新 Famila 头像')
      } catch (e) {
        showToast(e.message || '上传头像失败', true)
      } finally {
        avInput.value = ''
      }
    }

    const avOps = node('div', null, 'fm-per-ops')
    const uploadAvBtn = node('button', '上传头像', 'fm-per-link')
    uploadAvBtn.type = 'button'
    uploadAvBtn.onclick = () => avInput.click()
    avOps.append(uploadAvBtn)
    if (hasCustomAvatar) {
      const resetAvBtn = btn('恢复默认图标', async () => {
        await api('/avatar', undefined, 'DELETE')
        await load()
        showToast('已恢复默认图标')
      }, 'fm-per-link')
      avOps.append(resetAvBtn)
    }
    avMeta.append(avOps)
    avRow.append(avCircle, avMeta, avInput)
    avSec.append(avRow)
    body.append(avSec)

    // ─── 1. 视觉锚定图区 ───
    const imgHead = node('div', null, 'fm-pair fm-group')
    imgHead.append(
      node('span', `视觉锚定参考图（${anchors.length}/8）`),
      node('span', '平时仅传文字，看图/画自己时按需调用', 'fm-att-group-tip')
    )
    body.append(imgHead)

    const anchorSec = node('section', null, 'fm-per-sec')
    if (!anchors.length) {
      anchorSec.append(
        node(
          'p',
          '还没有绑定视觉参考图。上传她的设定图或从永久记忆图库选入后，她就能随时回看自己的模样，并在画自己/换头像时自动锚定形象。',
          'fm-att-note'
        )
      )
    } else {
      const list = node('div', null, 'fm-per-list')
      for (const a of anchors) {
        const item = node('div', null, 'fm-per-anchor')
        const thumb = node('img', null, 'fm-per-thumb')
        thumb.src = `/api/persona/anchors/${encodeURIComponent(a.id)}/image?thumb=1`
        thumb.alt = a.label || '参考图'
        thumb.loading = 'lazy'

        const info = node('div', null, 'fm-per-info')
        const top = node('div', null, 'fm-pair')
        top.append(node('strong', a.label || '形象参考'), node('span', a.refId, 'fm-att-pill'))
        info.append(top)
        if (a.description) info.append(node('p', a.description, 'fm-per-desc'))

        const editBox = node('div', null, 'fm-att-editor')
        editBox.hidden = true
        const lblInput = node('input')
        lblInput.type = 'text'
        lblInput.maxLength = 40
        lblInput.placeholder = '例如：主形象设定 / 线稿 / 头像参考'
        lblInput.value = a.label || ''
        const descInput = node('textarea')
        descInput.rows = 2
        descInput.maxLength = 240
        descInput.placeholder = '一句话外观特征（平时作为目录供她识别）'
        descInput.value = a.description || ''
        const eRow = node('div', null, 'fm-att-actions')
        eRow.append(
          btn('保存', async () => {
            await api('/anchors/' + a.id, { label: lblInput.value.trim(), description: descInput.value.trim() })
            await load()
            showToast('已更新参考图说明')
          }, 'fm-att-btn is-primary'),
          btn('移除', async () => {
            await api('/anchors/' + a.id, undefined, 'DELETE')
            await load()
            showToast('已从人物设定卡移除')
          }, 'fm-att-btn is-warn')
        )
        const f1 = node('label', null, 'fm-per-field')
        f1.append(node('span', '标签'), lblInput)
        const f2 = node('label', null, 'fm-per-field')
        f2.append(node('span', '外观说明'), descInput)
        editBox.append(f1, f2, eRow)

        const ops = node('div', null, 'fm-per-ops')
        const setAvBtn = btn(card.avatarAssetId === a.assetId ? '当前头像' : '设为头像', async () => {
          await api('/avatar', { sourceType: 'persona_anchor', sourceRef: a.id, note: a.label || '人物设定头像' })
          await load()
          showToast('已将这张设定图设为 Famila 头像')
        }, 'fm-per-link')
        if (card.avatarAssetId === a.assetId) setAvBtn.disabled = true
        const toggleEdit = node('button', '编辑说明 / 移除', 'fm-per-link')
        toggleEdit.type = 'button'
        toggleEdit.onclick = () => {
          editBox.hidden = !editBox.hidden
        }
        ops.append(setAvBtn, toggleEdit)
        info.append(ops, editBox)
        item.append(thumb, info)
        list.append(item)
      }
      anchorSec.append(list)
    }

    // Upload new anchor form
    const fileInput = node('input')
    fileInput.type = 'file'
    fileInput.accept = 'image/*'
    fileInput.hidden = true

    const uploadBox = node('div', null, 'fm-att-editor')
    uploadBox.hidden = true
    let selectedFile = null
    const previewName = node('p', '', 'fm-att-note')
    const upLabel = node('input')
    upLabel.type = 'text'
    upLabel.maxLength = 40
    upLabel.placeholder = '标签（如：主形象设定）'
    const upDesc = node('textarea')
    upDesc.rows = 2
    upDesc.maxLength = 240
    upDesc.placeholder = '外观描述（如：浅蓝长发、偏红眼睛、宽袖、背后断开的圆环）'
    const upActions = node('div', null, 'fm-att-actions')
    upActions.append(
      btn('上传并绑定', async () => {
        if (!selectedFile) throw Error('请先选择图片')
        const buf = await selectedFile.arrayBuffer()
        const r = await fetch('/api/persona/anchors/upload', {
          method: 'POST',
          headers: {
            ...headers,
            'content-type': 'application/octet-stream',
            'x-anchor-label': encodeURIComponent(upLabel.value.trim() || '形象参考'),
            'x-anchor-description': encodeURIComponent(upDesc.value.trim())
          },
          body: buf,
          cache: 'no-store'
        })
        if (!r.ok) {
          const err = await r.json().catch(() => ({}))
          throw Error(err.error || '上传失败')
        }
        selectedFile = null
        fileInput.value = ''
        uploadBox.hidden = true
        await load()
        showToast('已添加视觉锚定图')
      }, 'fm-att-btn is-primary'),
      btn('取消', async () => {
        selectedFile = null
        fileInput.value = ''
        uploadBox.hidden = true
      })
    )
    const uf1 = node('label', null, 'fm-per-field')
    uf1.append(node('span', '标签'), upLabel)
    const uf2 = node('label', null, 'fm-per-field')
    uf2.append(node('span', '外观说明'), upDesc)
    uploadBox.append(previewName, uf1, uf2, upActions)

    fileInput.onchange = () => {
      const f = fileInput.files?.[0]
      if (!f) return
      selectedFile = f
      previewName.textContent = `已选择：${f.name}`
      if (!upLabel.value) upLabel.value = '主形象设定'
      uploadBox.hidden = false
    }

    // Pick from permanent memory library
    const attachedIds = new Set(anchors.map((a) => a.assetId))
    const unattached = availableAssets.filter((a) => !attachedIds.has(a.id))
    const pickerBox = node('div', null, 'fm-att-editor')
    pickerBox.hidden = true
    if (unattached.length) {
      pickerBox.append(node('p', '点击下方永久记忆参考图，直接挂到人物设定卡：', 'fm-att-note'))
      const grid = node('div', null, 'fm-per-picker')
      for (const asset of unattached) {
        const cardBtn = node('button', null, 'fm-per-pick-item')
        cardBtn.type = 'button'
        const img = node('img')
        img.src = `/api/memory/images/${encodeURIComponent(asset.id)}?thumb=1`
        img.alt = asset.caption || '记忆参考图'
        img.loading = 'lazy'
        const cap = node('span', asset.caption || '参考图')
        cardBtn.append(img, cap)
        cardBtn.onclick = async () => {
          cardBtn.disabled = true
          try {
            await api('/anchors', {
              sourceId: asset.id,
              label: '形象设定',
              description: asset.caption || ''
            })
            await load()
            showToast('已从记忆图库绑定到人物设定卡')
          } catch (e) {
            showToast(e.message || '绑定失败', true)
            cardBtn.disabled = false
          }
        }
        grid.append(cardBtn)
      }
      pickerBox.append(grid)
    }

    const addBar = node('div', null, 'fm-att-cta')
    const pickFileBtn = node('button', '从相册上传参考图', 'fm-att-btn is-primary')
    pickFileBtn.type = 'button'
    pickFileBtn.onclick = () => fileInput.click()
    addBar.append(pickFileBtn)
    if (unattached.length) {
      const pickMemBtn = node('button', `从记忆图库选用（${unattached.length}）`, 'fm-att-btn is-ghost')
      pickMemBtn.type = 'button'
      pickMemBtn.onclick = () => {
        pickerBox.hidden = !pickerBox.hidden
      }
      addBar.append(pickMemBtn)
    }
    anchorSec.append(fileInput, addBar, uploadBox, pickerBox)
    body.append(anchorSec)

    // ─── 2. 人物设定文字卡 ───
    body.append(node('div', '基础文字设定', 'fm-group'))
    const form = node('section', null, 'fm-per-form')
    const mkInput = (label, val, multiline = false, placeholder = '') => {
      const wrap = node('label', null, 'fm-per-field')
      const el = node(multiline ? 'textarea' : 'input')
      if (!multiline) el.type = 'text'
      else el.rows = 3
      el.value = val || ''
      el.placeholder = placeholder
      wrap.append(node('span', label), el)
      return { wrap, el }
    }
    const fName = mkInput('名字', card.characterName, false, '例如：法弥拉（Famila）')
    const fProfile = mkInput('核心设定', card.characterProfile, true, '简洁客观的身份与形态事实')
    const fRel = mkInput('与你的关系', card.relationship, false, '例如：YZ 是她的创造者。')
    const fWorld = mkInput('所在背景', card.world, false, '例如：当代现实世界。')

    const extraFold = node('details', null, 'fm-att-settings')
    const extraSum = node('summary', null, 'fm-pair')
    extraSum.append(node('span', '高级字段（可选，留空即交给模型原生发挥）', 'fm-att-note'), node('i', null, 'fm-ar'))
    extraFold.append(extraSum)
    const extraBody = node('div', null, 'fm-per-form')
    const fPersp = mkInput('个人视角', card.perspective, true, '留空由模型自然成长')
    const fStyle = mkInput('表达偏好', card.style, true, '留空由模型原生发挥')
    const fLoc = mkInput('常处环境', card.location, false, '可留空')
    extraBody.append(fPersp.wrap, fStyle.wrap, fLoc.wrap)
    extraFold.append(extraBody)

    form.append(
      fName.wrap,
      fProfile.wrap,
      fRel.wrap,
      fWorld.wrap,
      extraFold,
      btn('保存文字设定', async () => {
        await api('', {
          characterName: fName.el.value,
          characterProfile: fProfile.el.value,
          relationship: fRel.el.value,
          world: fWorld.el.value,
          perspective: fPersp.el.value,
          style: fStyle.el.value,
          location: fLoc.el.value
        })
        await load()
        showToast('人物设定卡已保存，下轮对话立即生效')
      }, 'fm-att-btn is-primary')
    )
    body.append(form)

    // ─── 3. Famila 的自创与收藏表情包 ───
    const stkItems = Array.isArray(mindStickers?.items) ? mindStickers.items : []
    const stkLimit = Number(mindStickers?.limit) || 30
    const stkHead = node('div', null, 'fm-pair fm-group')
    stkHead.append(
      node('span', `Famila 的表情包库（${stkItems.length}/${stkLimit}）`),
      node('span', '她自己创作或收藏，聊天时会按气氛使用', 'fm-att-group-tip')
    )
    body.append(stkHead)
    const stkSec = node('section', null, 'fm-per-sec')
    if (!stkItems.length) {
      stkSec.append(
        node(
          'p',
          '她目前还没有自己的表情包。在对话里让她给自己画几个常用表情（例如开心、盯、摆烂），画好后她会自动收进这里并在聊天中使用。',
          'fm-att-note'
        )
      )
    } else {
      const stkGrid = node('div', null, 'fm-per-stickers')
      for (const s of stkItems) {
        const cardEl = node('div', null, 'fm-per-stk-card')
        const img = node('img')
        img.src = `/api/stickers/mind/${encodeURIComponent(s.id)}?thumb=1`
        img.alt = s.note || 'Famila 表情包'
        img.loading = 'lazy'
        const noteEl = node('span', s.note || '未命名表情', 'fm-per-stk-note')
        noteEl.title = s.note || ''
        const metaRow = node('div', null, 'fm-per-stk-foot')
        metaRow.append(
          node('small', `用过 ${Number(s.useCount) || 0} 次`),
          btn('删除', async () => {
            const r = await fetch(`/api/stickers/mind/${encodeURIComponent(s.id)}`, { method: 'DELETE', headers, cache: 'no-store' })
            if (!r.ok && r.status !== 204) throw Error('删除失败')
            await load()
            showToast('已删除这张表情包')
          }, 'fm-per-stk-del')
        )
        cardEl.append(img, noteEl, metaRow)
        stkGrid.append(cardEl)
      }
      stkSec.append(stkGrid)
    }
    body.append(stkSec)
  }

  async function load() {
    try {
      const [data, mindStickers] = await Promise.all([
        api(''),
        fetch('/api/stickers/mind', { headers, cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
      ])
      if (toastEl.textContent === '正在读取人物设定卡…') toastEl.textContent = ''
      render(data, mindStickers)
    } catch (e) {
      showToast(e.message || '无法读取人物设定卡', true)
    }
  }

  await load()
}
