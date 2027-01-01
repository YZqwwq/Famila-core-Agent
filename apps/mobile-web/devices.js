/* global byId, formatClock, formatDayKey */
window.mountDevices = async function mountDevices(root, headers = {}) {
  if (!root) return
  const esc = (v) =>
    String(v ?? '').replace(
      /[&<>"']/g,
      (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    )

  const api = async (path, init = {}) => {
    const res = await fetch(path, {
      ...init,
      headers: {
        ...headers,
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(init.headers || {})
      }
    })
    if (res.status === 401) {
      location.reload()
      throw new Error('登录状态已失效')
    }
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {}
    if (!res.ok) throw new Error(data?.error || `请求失败（HTTP ${res.status}）`)
    return data
  }

  const state = {
    loading: true,
    busy: false,
    error: '',
    notice: '',
    devices: [],
    privacy: { enabled: true, apps: [], titleKeywords: [] },
    logs: [],
    codexJobs: [],
    editingDeviceId: null,
    renameDraft: '',
    privacyExpanded: false,
    appsDraft: '',
    keywordsDraft: '',
    live: null
  }

  let livePollTimer = null
  let liveModalEl = null
  let lastWheelAt = 0

  const fmtPlatform = (p) =>
    p === 'macos' ? 'macOS' : p === 'windows' ? 'Windows' : p === 'linux' ? 'Linux' : p === 'android' ? 'Android' : '桌面端'

  const fmtSeen = (ms) => {
    if (!ms || !Number.isFinite(ms)) return '从未上报'
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000))
    if (diffSec < 45) return '刚刚在线'
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
    return `${formatDayKey(ms).slice(5)} ${formatClock(ms)}`
  }

  const fmtLogStatus = (st) => {
    switch (st) {
      case 'ok':
        return { label: '已只读查看', cls: 'fm-green' }
      case 'control_ok':
        return { label: '桌面已操控', cls: 'fm-green' }
      case 'live_start':
        return { label: '实时画面', cls: 'fm-green' }
      case 'blocked_blacklist':
      case 'control_blocked_blacklist':
        return { label: '隐私拦截', cls: 'fm-amber' }
      case 'disabled':
        return { label: '已暂停', cls: 'fm-sub' }
      case 'offline':
        return { label: '设备离线', cls: 'fm-sub' }
      case 'permission_denied':
        return { label: '缺录屏权限', cls: 'fm-red' }
      case 'timeout':
        return { label: '回传超时', cls: 'fm-amber' }
      default:
        return { label: st || '异常', cls: 'fm-red' }
    }
  }

  const fmtCodexStatus = (st) => {
    switch (st) {
      case 'queued':
        return { label: '排队中', cls: 'fm-sub' }
      case 'dispatched':
      case 'running':
        return { label: '执行中', cls: 'fm-amber' }
      case 'completed':
        return { label: '已完成', cls: 'fm-green' }
      case 'cancelling':
      case 'cancelled':
        return { label: '已停止', cls: 'fm-sub' }
      default:
        return { label: st || '失败', cls: 'fm-red' }
    }
  }

  const parseListText = (text) =>
    String(text || '')
      .split(/[\n,，、;；]+/)
      .map((s) => s.trim())
      .filter(Boolean)

  async function load(silent = false) {
    if (!silent) {
      state.loading = true
      render()
    }
    try {
      const data = await api('/api/devices')
      state.devices = Array.isArray(data?.devices) ? data.devices : []
      state.privacy = data?.privacy || { enabled: true, apps: [], titleKeywords: [] }
      state.logs = Array.isArray(data?.logs) ? data.logs : []
      state.codexJobs = Array.isArray(data?.codexJobs) ? data.codexJobs : []
      if (!state.privacyExpanded) {
        state.appsDraft = (state.privacy.apps || []).join('\n')
        state.keywordsDraft = (state.privacy.titleKeywords || []).join('\n')
      }
      state.error = ''
    } catch (err) {
      state.error = err?.message || '加载远端设备失败'
    } finally {
      state.loading = false
      render()
    }
  }

  function render() {
    if (state.loading) {
      root.innerHTML = '<p class="fm-sub">正在读取已绑定设备…</p>'
      return
    }
    const onlineCount = state.devices.filter((d) => d.online).length
    const banner = state.error
      ? `<div class="fm-sect"><p class="fm-red">${esc(state.error)}</p></div>`
      : state.notice
        ? `<div class="fm-sect"><p class="fm-green">${esc(state.notice)}</p></div>`
        : ''

    const deviceRows = state.devices.length
      ? state.devices
          .map((d) => {
            const dotCls = d.online ? 'fm-green' : 'fm-sub'
            const onlineText = d.online ? '在线' : '离线'
            const localNote = !d.localViewEnabled ? ' · 本机托盘已暂停' : ''
            const appLine = d.online && d.activeApp ? ` · 前台：${esc(d.activeApp)}` : ''
            const verLine = d.appVersion ? ` · v${esc(d.appVersion)}` : ''
            const isRenaming = state.editingDeviceId === d.id
            const nameBlock = isRenaming
              ? `<div class="fm-pair"><input type="text" maxlength="40" class="dev-rename-input" data-id="${esc(d.id)}" value="${esc(state.renameDraft)}" aria-label="设备名称"><button type="button" class="fm-btn" data-dev-act="rename-save" data-id="${esc(d.id)}">保存</button><button type="button" class="fm-btn" data-dev-act="rename-cancel">取消</button></div>`
              : `<div class="fm-pair"><strong>${esc(d.name)}</strong><span class="${dotCls}">● ${onlineText}</span></div>`
            const wsList = Array.isArray(d.codexWorkspaces) && d.codexWorkspaces.length
              ? d.codexWorkspaces.map((w) => w.alias).join('、')
              : '未登记项目'
            const ctrlLine = d.effectiveControlEnabled
              ? '远端桌面操控：已开启（支持 AI 代操作与网页键鼠接管）'
              : !d.allowRemoteControl
                ? '远端桌面操控：云端已暂停'
                : '远端桌面操控：本机托盘未开启（需在桌面托盘打开）'
            const codexLine = d.codexAvailable
              ? `本地 Codex：${d.effectiveCodexEnabled ? `已就绪（${d.localCodexMode === 'workspace-write' ? '允许改代码' : '仅只读'}）` : (!d.allowLocalCodex ? '云端已暂停' : '本机托盘未开启')} · 项目：${wsList}${d.codexRunningJobId ? ' · 执行中' : ''}`
              : '本地 Codex：未检测到 codex 程序（升级桌面端至 v0.2.0+ 并配置托盘菜单）'
            return `<div class="fm-rule">
              ${nameBlock}
              <p class="fm-sub">${esc(fmtPlatform(d.platform))}${verLine} · ${esc(fmtSeen(d.lastSeenAt))}${appLine}${esc(localNote)}</p>
              <p class="fm-sub">${esc(ctrlLine)}</p>
              <p class="fm-sub">${esc(codexLine)}</p>
              <div class="fm-actions-row">
                <button type="button" class="fm-btn fm-primary-btn" data-dev-act="live-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy || !d.online || !d.effectiveViewEnabled ? ' disabled' : ''}>实时画面 / 接管</button>
                <button type="button" class="fm-btn" data-dev-act="toggle" data-id="${esc(d.id)}" data-next="${d.allowRemoteView ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteView ? '暂停看屏' : '恢复看屏'}</button>
                <button type="button" class="fm-btn" data-dev-act="toggle-control" data-id="${esc(d.id)}" data-next="${d.allowRemoteControl ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteControl ? '暂停操控' : '允许操控'}</button>
                <button type="button" class="fm-btn" data-dev-act="toggle-codex" data-id="${esc(d.id)}" data-next="${d.allowLocalCodex ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowLocalCodex ? '暂停 Codex' : '恢复 Codex'}</button>
                <button type="button" class="fm-btn" data-dev-act="rename-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>改名</button>
                <button type="button" class="fm-btn fm-danger-btn" data-dev-act="revoke" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>移除</button>
              </div>
            </div>`
          })
          .join('')
      : `<div class="fm-rule"><p class="fm-sub">尚未绑定任何桌面设备。升级并打开最新版 Mac / Windows Famila 桌面端登录后，会自动出现在这里。</p></div>`

    const privacySummary = state.privacy.enabled
      ? `已开启 · 拦截 ${(state.privacy.apps || []).length} 个敏感应用、${(state.privacy.titleKeywords || []).length} 个窗口关键词`
      : '已关闭（不推荐）'

    const privacyBody = state.privacyExpanded
      ? `<div class="fm-rule">
          <p class="fm-sub">当目标设备前台命中下列应用或窗口标题关键词时，设备会在本地直接拦截，不拍屏、不上传。</p>
          <label class="fm-field-label"><span>敏感应用名称（每行一个，模糊匹配）</span>
            <textarea id="dev-privacy-apps" rows="5" class="fm-textarea">${esc(state.appsDraft)}</textarea>
          </label>
          <label class="fm-field-label"><span>敏感窗口标题关键词（每行一个，不区分大小写）</span>
            <textarea id="dev-privacy-keywords" rows="5" class="fm-textarea">${esc(state.keywordsDraft)}</textarea>
          </label>
          <div class="fm-actions-row">
            <button type="button" class="fm-btn fm-primary-btn" data-dev-act="privacy-save"${state.busy ? ' disabled' : ''}>保存黑名单</button>
            <button type="button" class="fm-btn" data-dev-act="privacy-reset"${state.busy ? ' disabled' : ''}>恢复默认名单</button>
            <button type="button" class="fm-btn" data-dev-act="privacy-close">收起</button>
          </div>
        </div>`
      : `<div class="fm-rule fm-pair">
          <span class="fm-sub">${esc(privacySummary)}</span>
          <button type="button" class="fm-btn" data-dev-act="privacy-open">编辑名单</button>
        </div>`

    const codexJobRows = (state.codexJobs || []).length
      ? state.codexJobs
          .slice(0, 12)
          .map((j) => {
            const st = fmtCodexStatus(j.status)
            const timeText = j.updatedAt ? `${formatDayKey(j.updatedAt).slice(5)} ${formatClock(j.updatedAt)}` : ''
            const modeLabel = j.mode === 'workspace-write' ? '改代码' : '只读'
            const wsLabel = j.workspaceAlias ? ` · ${j.workspaceAlias}` : ''
            const detail = j.resultSummary || j.progress || j.prompt || ''
            return `<div class="fm-rule">
              <div class="fm-pair"><span>${esc(j.deviceName || '桌面设备')}${esc(wsLabel)} · ${esc(modeLabel)}</span><span class="${st.cls}">${esc(st.label)}</span></div>
              <p class="fm-sub">${esc(timeText)}${detail ? ` · ${esc(detail.slice(0, 140))}` : ''}</p>
            </div>`
          })
          .join('')
      : '<div class="fm-rule"><p class="fm-sub">暂无本地 Codex 委派记录</p></div>'

    const logRows = state.logs.length
      ? state.logs
          .map((l) => {
            const st = fmtLogStatus(l.status)
            const timeText = l.createdAt ? `${formatDayKey(l.createdAt).slice(5)} ${formatClock(l.createdAt)}` : ''
            return `<div class="fm-rule">
              <div class="fm-pair"><span>${esc(l.deviceName || '未知设备')} · ${esc(l.reason || '查看屏幕')}</span><span class="${st.cls}">${esc(st.label)}</span></div>
              <p class="fm-sub">${esc(timeText)}${l.activeApp ? ` · 前台：${esc(l.activeApp)}` : ''} · ${esc(l.message || '')}</p>
            </div>`
          })
          .join('')
      : '<div class="fm-rule"><p class="fm-sub">暂无远端看屏记录</p></div>'

    root.innerHTML = `
      ${banner}
      <h2 class="fm-group">我的设备（在线 ${onlineCount} / ${state.devices.length}）</h2>
      <div class="fm-sect">
        <div class="fm-rule fm-pair">
          <span class="fm-sub">支持 Famila 桌面端原生实时画面/受控键鼠接管（不落盘、隐私黑名单硬拦截）与白名单本地 Codex 委派。</span>
          <button type="button" class="fm-btn" data-dev-act="refresh"${state.busy ? ' disabled' : ''}>刷新</button>
        </div>
        ${deviceRows}
      </div>
      <h2 class="fm-group">近期本地 Codex 任务</h2>
      <div class="fm-sect">${codexJobRows}</div>
      <h2 class="fm-group">隐私保护黑名单</h2>
      <div class="fm-sect">
        <div class="fm-rule fm-pair">
          <span>本地隐私拦截开关</span>
          <button type="button" class="fm-btn" data-dev-act="privacy-toggle"${state.busy ? ' disabled' : ''}>${state.privacy.enabled ? '已开启 · 点击关闭' : '已关闭 · 点击开启'}</button>
        </div>
        ${privacyBody}
      </div>
      <h2 class="fm-group">近期看屏审计记录</h2>
      <div class="fm-sect">${logRows}</div>
    `
  }

  root.onclick = async (event) => {
    const btn = event.target.closest('[data-dev-act]')
    if (!btn || state.busy) return
    const act = btn.dataset.devAct
    state.notice = ''
    state.error = ''
    if (act === 'refresh') {
      await load()
      return
    }
    if (act === 'rename-open') {
      state.editingDeviceId = btn.dataset.id
      state.renameDraft = btn.dataset.name || ''
      render()
      root.querySelector('.dev-rename-input')?.focus()
      return
    }
    if (act === 'rename-cancel') {
      state.editingDeviceId = null
      render()
      return
    }
    if (act === 'rename-save') {
      const id = btn.dataset.id
      const inputEl = root.querySelector('.dev-rename-input')
      const nextName = String(inputEl?.value || '').trim()
      if (!nextName) {
        state.error = '设备名称不能为空'
        render()
        return
      }
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), {
          method: 'POST',
          body: JSON.stringify({ name: nextName })
        })
        state.editingDeviceId = null
        state.notice = '设备名称已更新'
        await load(true)
      } catch (err) {
        state.error = err?.message || '改名失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'toggle') {
      const id = btn.dataset.id
      const allowRemoteView = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), {
          method: 'POST',
          body: JSON.stringify({ allowRemoteView })
        })
        state.notice = allowRemoteView ? '已恢复该设备的远端只读看屏' : '已暂停该设备的远端只读看屏'
        await load(true)
      } catch (err) {
        state.error = err?.message || '更新失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'live-open') {
      const id = btn.dataset.id
      const name = btn.dataset.name || '桌面设备'
      await openLiveModal(id, name)
      return
    }
    if (act === 'toggle-control') {
      const id = btn.dataset.id
      const allowRemoteControl = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), {
          method: 'POST',
          body: JSON.stringify({ allowRemoteControl })
        })
        state.notice = allowRemoteControl ? '已允许该设备的远端桌面操控（仍需本机托盘同步开启）' : '已暂停该设备的远端桌面操控'
        await load(true)
      } catch (err) {
        state.error = err?.message || '更新失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'toggle-codex') {
      const id = btn.dataset.id
      const allowLocalCodex = btn.dataset.next === '1'
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), {
          method: 'POST',
          body: JSON.stringify({ allowLocalCodex })
        })
        state.notice = allowLocalCodex ? '已恢复该设备的远端本地 Codex 权限' : '已暂停该设备的远端本地 Codex 权限'
        await load(true)
      } catch (err) {
        state.error = err?.message || '更新失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'revoke') {
      const id = btn.dataset.id
      const name = btn.dataset.name || '该设备'
      if (!confirm(`确认移除「${name}」并立即吊销它的连接凭证吗？`)) return
      state.busy = true
      render()
      try {
        await api('/api/devices/' + encodeURIComponent(id), { method: 'DELETE' })
        state.notice = `已移除「${name}」的授权`
        await load(true)
      } catch (err) {
        state.error = err?.message || '移除失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'privacy-open') {
      state.privacyExpanded = true
      state.appsDraft = (state.privacy.apps || []).join('\n')
      state.keywordsDraft = (state.privacy.titleKeywords || []).join('\n')
      render()
      return
    }
    if (act === 'privacy-close') {
      state.privacyExpanded = false
      render()
      return
    }
    if (act === 'privacy-toggle') {
      state.busy = true
      render()
      try {
        await api('/api/devices/privacy', {
          method: 'POST',
          body: JSON.stringify({ enabled: !state.privacy.enabled })
        })
        state.notice = state.privacy.enabled ? '已关闭隐私黑名单' : '已开启隐私黑名单'
        await load(true)
      } catch (err) {
        state.error = err?.message || '保存失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'privacy-save') {
      const apps = parseListText(byId('dev-privacy-apps')?.value)
      const titleKeywords = parseListText(byId('dev-privacy-keywords')?.value)
      state.busy = true
      render()
      try {
        await api('/api/devices/privacy', {
          method: 'POST',
          body: JSON.stringify({ apps, titleKeywords })
        })
        state.privacyExpanded = false
        state.notice = '隐私黑名单已保存并实时同步至在线设备'
        await load(true)
      } catch (err) {
        state.error = err?.message || '保存黑名单失败'
      } finally {
        state.busy = false
        render()
      }
      return
    }
    if (act === 'privacy-reset') {
      state.busy = true
      render()
      try {
        await api('/api/devices/privacy', {
          method: 'POST',
          body: JSON.stringify({ resetDefaults: true, enabled: true })
        })
        state.privacyExpanded = false
        state.notice = '已恢复默认隐私保护名单'
        await load(true)
      } catch (err) {
        state.error = err?.message || '恢复默认失败'
      } finally {
        state.busy = false
        render()
      }
    }
  }

  async function closeLiveModal() {
    if (livePollTimer) {
      clearInterval(livePollTimer)
      livePollTimer = null
    }
    const cur = state.live
    state.live = null
    if (liveModalEl) {
      const img = liveModalEl.querySelector('.dev-live-img')
      if (img) img.src = ''
      liveModalEl.remove()
      liveModalEl = null
    }
    if (cur?.deviceId && cur?.sessionId) {
      try {
        await api('/api/devices/' + encodeURIComponent(cur.deviceId) + '/live/stop', {
          method: 'POST',
          body: JSON.stringify({ sessionId: cur.sessionId })
        })
      } catch {}
    }
  }

  async function sendLiveControl(actions, reason = '远端设备页接管') {
    const cur = state.live
    if (!cur || !cur.controlMode) return
    const statusEl = liveModalEl?.querySelector('.dev-live-hint')
    try {
      const r = await api('/api/devices/' + encodeURIComponent(cur.deviceId) + '/control', {
        method: 'POST',
        body: JSON.stringify({ actions, reason, captureAfter: false })
      })
      if (!r?.ok && statusEl) {
        statusEl.textContent = r?.message || '操作被拒绝'
      }
    } catch (err) {
      if (statusEl) statusEl.textContent = err?.message || '指令发送失败'
    }
  }

  async function openLiveModal(deviceId, deviceName) {
    await closeLiveModal()
    state.busy = true
    state.error = ''
    render()
    try {
      const info = await api('/api/devices/' + encodeURIComponent(deviceId) + '/live/start', {
        method: 'POST',
        body: JSON.stringify({ fps: 6, maxDim: 1280, quality: 66 })
      })
      state.live = {
        deviceId,
        deviceName: info.deviceName || deviceName,
        sessionId: info.sessionId,
        effectiveControlEnabled: Boolean(info.effectiveControlEnabled),
        controlMode: Boolean(info.effectiveControlEnabled),
        rightClickNext: false,
        blocked: false,
        activeApp: ''
      }
    } catch (err) {
      state.error = err?.message || '无法开启实时画面'
      state.busy = false
      render()
      return
    } finally {
      state.busy = false
      render()
    }

    const cur = state.live
    const modal = document.createElement('div')
    modal.className = 'dev-live-modal'
    const streamUrl = `/api/devices/${encodeURIComponent(cur.deviceId)}/live/stream?sessionId=${encodeURIComponent(cur.sessionId)}`
    modal.innerHTML = `
      <div class="dev-live-bar">
        <div class="dev-live-title">
          <strong>${esc(cur.deviceName)}</strong>
          <span class="dev-live-app">连接中…</span>
        </div>
        <div class="dev-live-bar-acts">
          <button type="button" class="dev-live-btn" data-live-act="toggle-mode">${cur.controlMode ? '🖱 接管中' : '👁 仅观看'}</button>
          <button type="button" class="dev-live-btn" data-live-act="right-mode">右键：关</button>
          <button type="button" class="dev-live-btn dev-live-close" data-live-act="close">断开</button>
        </div>
      </div>
      <div class="dev-live-stage">
        <img class="dev-live-img" src="${esc(streamUrl)}" alt="远端实时画面" draggable="false">
        <div class="dev-live-mask" hidden>🔒 当前前台命中隐私保护黑名单，已自动遮蔽画面与操控</div>
      </div>
      <div class="dev-live-dock">
        <div class="dev-live-hint">${cur.effectiveControlEnabled ? '点击画面即可左键操控，滚轮滚动，右键唤出菜单' : '提示：当前为仅观看模式，如需键鼠接管请先在桌面托盘开启「远端桌面操控」'}</div>
        <form class="dev-live-type-form">
          <input type="text" class="dev-live-input" placeholder="输入中英文文字发送到远端电脑…" autocomplete="off">
          <button type="submit" class="dev-live-btn">发送文字</button>
        </form>
        <div class="dev-live-keys">
          <button type="button" class="dev-live-chip" data-live-keys="enter">Enter</button>
          <button type="button" class="dev-live-chip" data-live-keys="esc">Esc</button>
          <button type="button" class="dev-live-chip" data-live-keys="backspace">退格</button>
          <button type="button" class="dev-live-chip" data-live-keys="tab">Tab</button>
          <button type="button" class="dev-live-chip" data-live-keys="alt,tab">Alt+Tab</button>
          <button type="button" class="dev-live-chip" data-live-keys="win,d">Win+D</button>
          <button type="button" class="dev-live-chip" data-live-keys="ctrl,c">Ctrl+C</button>
          <button type="button" class="dev-live-chip" data-live-keys="ctrl,v">Ctrl+V</button>
          <button type="button" class="dev-live-chip" data-live-keys="ctrl,z">Ctrl+Z</button>
          <button type="button" class="dev-live-chip" data-live-scroll="3">↓ 滚屏</button>
          <button type="button" class="dev-live-chip" data-live-scroll="-3">↑ 滚屏</button>
        </div>
      </div>
    `
    document.body.appendChild(modal)
    liveModalEl = modal

    const img = modal.querySelector('.dev-live-img')
    const maskEl = modal.querySelector('.dev-live-mask')
    const appEl = modal.querySelector('.dev-live-app')
    const hintEl = modal.querySelector('.dev-live-hint')
    const modeBtn = modal.querySelector('[data-live-act="toggle-mode"]')
    const rightBtn = modal.querySelector('[data-live-act="right-mode"]')
    const typeForm = modal.querySelector('.dev-live-type-form')
    const typeInput = modal.querySelector('.dev-live-input')

    const normPos = (ev) => {
      const rect = img.getBoundingClientRect()
      if (!rect.width || !rect.height) return null
      const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width))
      const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height))
      return { x: Number(x.toFixed(4)), y: Number(y.toFixed(4)) }
    }

    img.addEventListener('click', (ev) => {
      if (!state.live?.controlMode) return
      const pos = normPos(ev)
      if (!pos) return
      if (state.live.rightClickNext) {
        state.live.rightClickNext = false
        rightBtn.textContent = '右键：关'
        void sendLiveControl([{ type: 'right_click', x: pos.x, y: pos.y }])
      } else {
        void sendLiveControl([{ type: 'click', x: pos.x, y: pos.y, button: 'left' }])
      }
    })
    img.addEventListener('dblclick', (ev) => {
      if (!state.live?.controlMode) return
      const pos = normPos(ev)
      if (!pos) return
      void sendLiveControl([{ type: 'double_click', x: pos.x, y: pos.y }])
    })
    img.addEventListener('contextmenu', (ev) => {
      ev.preventDefault()
      if (!state.live?.controlMode) return
      const pos = normPos(ev)
      if (!pos) return
      void sendLiveControl([{ type: 'right_click', x: pos.x, y: pos.y }])
    })
    img.addEventListener('wheel', (ev) => {
      if (!state.live?.controlMode) return
      ev.preventDefault()
      const now = Date.now()
      if (now - lastWheelAt < 120) return
      lastWheelAt = now
      const pos = normPos(ev)
      const dy = ev.deltaY > 0 ? 3 : -3
      void sendLiveControl([{ type: 'scroll', ...(pos || {}), deltaY: dy }])
    }, { passive: false })

    typeForm.onsubmit = async (ev) => {
      ev.preventDefault()
      const txt = String(typeInput.value || '')
      if (!txt) return
      if (!state.live?.controlMode) {
        hintEl.textContent = '当前为仅观看模式，请先切换为「接管中」'
        return
      }
      typeInput.value = ''
      await sendLiveControl([{ type: 'type_text', text: txt }], '发送文字')
    }

    modal.onclick = (ev) => {
      const actBtn = ev.target.closest('[data-live-act]')
      if (actBtn) {
        const act = actBtn.dataset.liveAct
        if (act === 'close') {
          void closeLiveModal()
        } else if (act === 'toggle-mode') {
          if (!state.live.effectiveControlEnabled && !state.live.controlMode) {
            hintEl.textContent = '桌面托盘尚未开启「远端桌面操控」，开启后数秒内自动可用'
            return
          }
          state.live.controlMode = !state.live.controlMode
          modeBtn.textContent = state.live.controlMode ? '🖱 接管中' : '👁 仅观看'
          hintEl.textContent = state.live.controlMode ? '已开启键鼠接管：直接点击画面、输入文字或按快捷键' : '已切回仅观看模式'
        } else if (act === 'right-mode') {
          state.live.rightClickNext = !state.live.rightClickNext
          rightBtn.textContent = state.live.rightClickNext ? '右键：下一次点击' : '右键：关'
        }
        return
      }
      const keyBtn = ev.target.closest('[data-live-keys]')
      if (keyBtn) {
        if (!state.live?.controlMode) {
          hintEl.textContent = '请先开启「接管中」模式'
          return
        }
        const keys = String(keyBtn.dataset.liveKeys || '').split(',').filter(Boolean)
        void sendLiveControl([{ type: 'hotkey', keys }], '快捷键 ' + keys.join('+'))
        return
      }
      const scrollBtn = ev.target.closest('[data-live-scroll]')
      if (scrollBtn) {
        if (!state.live?.controlMode) return
        const dy = Number(scrollBtn.dataset.liveScroll || 0)
        if (dy) void sendLiveControl([{ type: 'scroll', deltaY: dy }], '滚屏')
      }
    }

    livePollTimer = setInterval(async () => {
      if (!state.live) return
      try {
        const st = await api(
          `/api/devices/${encodeURIComponent(state.live.deviceId)}/live/status?sessionId=${encodeURIComponent(state.live.sessionId)}`
        )
        if (!st?.active) {
          hintEl.textContent = '实时画面已断开（设备离线或已主动停止）'
          clearInterval(livePollTimer)
          livePollTimer = null
          return
        }
        state.live.effectiveControlEnabled = Boolean(st.effectiveControlEnabled)
        if (!state.live.effectiveControlEnabled && state.live.controlMode) {
          state.live.controlMode = false
          modeBtn.textContent = '👁 仅观看'
        }
        appEl.textContent = st.activeApp ? `前台：${st.activeApp}` : '已连接'
        maskEl.hidden = !st.blocked
      } catch {}
    }, 2500)
  }

  window.addEventListener('beforeunload', () => {
    if (state.live?.deviceId && state.live?.sessionId) {
      navigator.sendBeacon?.(
        `/api/devices/${encodeURIComponent(state.live.deviceId)}/live/stop`,
        new Blob([JSON.stringify({ sessionId: state.live.sessionId })], { type: 'application/json' })
      )
    }
  })

  await load()
}
