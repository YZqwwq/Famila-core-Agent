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
    keywordsDraft: ''
  }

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
      case 'blocked_blacklist':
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
            const codexLine = d.codexAvailable
              ? `本地 Codex：${d.effectiveCodexEnabled ? `已就绪（${d.localCodexMode === 'workspace-write' ? '允许改代码' : '仅只读'}）` : (!d.allowLocalCodex ? '云端已暂停' : '本机托盘未开启')} · 项目：${wsList}${d.codexRunningJobId ? ' · 执行中' : ''}`
              : '本地 Codex：未检测到 codex 程序（升级桌面端至 v0.1.6+ 并配置托盘菜单）'
            return `<div class="fm-rule">
              ${nameBlock}
              <p class="fm-sub">${esc(fmtPlatform(d.platform))}${verLine} · ${esc(fmtSeen(d.lastSeenAt))}${appLine}${esc(localNote)}</p>
              <p class="fm-sub">${esc(codexLine)}</p>
              <div class="fm-actions-row">
                <button type="button" class="fm-btn" data-dev-act="toggle" data-id="${esc(d.id)}" data-next="${d.allowRemoteView ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowRemoteView ? '暂停远端看屏' : '恢复远端看屏'}</button>
                <button type="button" class="fm-btn" data-dev-act="toggle-codex" data-id="${esc(d.id)}" data-next="${d.allowLocalCodex ? '0' : '1'}"${state.busy ? ' disabled' : ''}>${d.allowLocalCodex ? '暂停本地 Codex' : '恢复本地 Codex'}</button>
                <button type="button" class="fm-btn" data-dev-act="rename-open" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>改名</button>
                <button type="button" class="fm-btn fm-danger-btn" data-dev-act="revoke" data-id="${esc(d.id)}" data-name="${esc(d.name)}"${state.busy ? ' disabled' : ''}>移除授权</button>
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
          <span class="fm-sub">支持按需只读看屏（阅后即焚不落盘）与白名单本地 Codex 委派；不含任何键鼠远控能力。</span>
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

  await load()
}
