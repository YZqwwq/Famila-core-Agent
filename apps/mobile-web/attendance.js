// Owner-only attendance & overtime dashboard module (minimalist layout + Android native bridge).
async function mountAttendance(host, headers = {}) {
  const node = (tag, text, cls) => {
    const e = document.createElement(tag)
    if (text != null) e.textContent = text
    if (cls) e.className = cls
    return e
  }
  const statusEl = node('p', '正在读取…', 'fm-att-toast')
  statusEl.setAttribute('role', 'status')
  const body = node('div', null, 'fm-att-body')
  host.replaceChildren(statusEl, body)

  const nativeBridge = window.FamilaNative && typeof window.FamilaNative.getStatusJson === 'function'
    ? window.FamilaNative
    : null

  const pad2 = (n) => String(n).padStart(2, '0')
  const fmtClock = (ms) => {
    if (!ms) return '—'
    const d = new Date(ms + 8 * 3600000)
    return pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes())
  }
  const fmtMinutes = (mins) => {
    const n = Math.max(0, Math.round(mins || 0))
    if (!n) return '0 分钟'
    if (n < 60) return n + ' 分钟'
    const h = Math.floor(n / 60)
    const m = n % 60
    return m ? `${h} 小时 ${m} 分` : `${h} 小时`
  }
  const fmtShortMinutes = (mins) => {
    const n = Math.max(0, Math.round(mins || 0))
    if (!n) return '—'
    if (n < 60) return n + 'm'
    const h = Math.floor(n / 60)
    const m = n % 60
    return m ? `${h}h ${m}m` : `${h}h`
  }
  const fmtMinuteOfDay = (min) => pad2(Math.floor(min / 60)) + ':' + pad2(min % 60)
  const parseMinuteOfDay = (str) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim())
    if (!m) return null
    const h = Number(m[1]), mm = Number(m[2])
    if (h < 0 || h > 23 || mm < 0 || mm > 59) return null
    return h * 60 + mm
  }
  const fmtDayLabel = (dayKey) => {
    const [y, mo, d] = dayKey.split('-').map(Number)
    const dow = new Date(Date.UTC(y, mo - 1, d)).getUTCDay()
    const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
    return `${pad2(mo)}-${pad2(d)} ${names[dow]}`
  }
  const sourceLabel = (src) => {
    const map = {
      'wifi+wallet': 'Wi-Fi · 钱包校准',
      'geofence+wallet': '围栏 · 钱包校准',
      wifi: 'Wi-Fi 自动',
      geofence: '定位自动',
      nfc: '工卡记录',
      manual: '手动记录',
      auto: '自动记录'
    }
    return map[src] || ''
  }
  const parseDayTime = (dayKey, hhmm, cutoffHour = 4) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim())
    if (!m) return null
    const h = Number(m[1]), mm = Number(m[2])
    if (h < 0 || h > 23 || mm < 0 || mm > 59) return null
    const cutoff = Number.isInteger(cutoffHour) && cutoffHour >= 0 && cutoffHour <= 8 ? cutoffHour : 4
    const [y, mo, d] = dayKey.split('-').map(Number)
    let ts = Date.UTC(y, mo - 1, d, h, mm, 0, 0) - 8 * 3600000
    if (h < cutoff) ts += 24 * 3600000
    return ts
  }
  const makeEventId = (kind) =>
    `web_${kind}_${Date.now()}_${Math.random().toString(16).slice(2, 10)}`

  let toastTimer = null
  const showToast = (msg, isError = false) => {
    if (toastTimer) clearTimeout(toastTimer)
    statusEl.textContent = msg || ''
    statusEl.className = isError ? 'fm-att-toast is-error' : 'fm-att-toast'
    if (msg && !isError) {
      toastTimer = setTimeout(() => {
        if (statusEl.textContent === msg) statusEl.textContent = ''
      }, 3600)
    }
  }

  async function api(path, payload) {
    const r = await fetch('/api/attendance' + path, {
      method: payload !== undefined ? 'POST' : 'GET',
      headers: payload !== undefined ? { ...headers, 'content-type': 'application/json' } : headers,
      body: payload !== undefined ? JSON.stringify(payload) : undefined,
      cache: 'no-store'
    })
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      throw Error(err.error || (r.status === 401 ? '请重新登录' : '考勤请求失败'))
    }
    return r.json()
  }

  function actionBtn(text, onClick, cls = 'fm-att-btn') {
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

  function getNativeStatus() {
    if (!nativeBridge) return null
    try {
      return JSON.parse(nativeBridge.getStatusJson())
    } catch {
      return null
    }
  }

  function syncNativeConfig(cfg) {
    if (!nativeBridge || typeof nativeBridge.syncConfig !== 'function') return
    try {
      nativeBridge.syncConfig(JSON.stringify(cfg))
    } catch {}
  }

  window.__familaOnAttendanceUpdated = () => {
    void load()
  }

  function makeField(label, inputEl) {
    const wrap = node('label', null, 'fm-att-field')
    wrap.append(node('span', label), inputEl)
    return wrap
  }

  function renderBigDuration(mins) {
    const wrap = node('div', null, 'fm-att-hero-val')
    const n = Math.max(0, Math.round(mins || 0))
    if (!n) {
      wrap.append(document.createTextNode('0'), node('span', '分钟', 'fm-unit'))
      return wrap
    }
    const h = Math.floor(n / 60)
    const m = n % 60
    if (h > 0) wrap.append(document.createTextNode(String(h)), node('span', '小时', 'fm-unit'))
    if (m > 0) wrap.append(document.createTextNode(String(m)), node('span', h > 0 ? '分' : '分钟', 'fm-unit'))
    return wrap
  }

  function render(data) {
    syncNativeConfig(data.config)
    const { today, config, days } = data
    const nativeInfo = getNativeStatus()
    body.replaceChildren()

    const buildDayEditor = (targetEl, dayRec, onCancel) => {
      targetEl.replaceChildren()
      const inInput = node('input')
      inInput.type = 'time'
      inInput.value = dayRec.clockIn ? fmtClock(dayRec.clockIn) : ''
      const outInput = node('input')
      outInput.type = 'time'
      outInput.value = dayRec.clockOut ? fmtClock(dayRec.clockOut) : ''
      const typeSelect = node('select')
      for (const [val, label] of [
        ['', '按星期默认'],
        ['workday', `工作日（${fmtMinuteOfDay(config.overtimeStartMinute)} 后算加班）`],
        ['overtime_day', '加班日（全天算加班）']
      ]) {
        const opt = node('option', label)
        opt.value = val
        if ((dayRec.dayTypeOverride || '') === val) opt.selected = true
        typeSelect.append(opt)
      }
      const btnRow = node('div', null, 'fm-att-actions')
      btnRow.append(
        actionBtn('保存修改', async () => {
          const patch = { dayTypeOverride: typeSelect.value || null }
          if (inInput.value) {
            const parsedIn = parseDayTime(dayRec.dayKey, inInput.value, config.dayCutoffHour)
            if (parsedIn == null) throw Error('上班时间格式无效')
            patch.clockIn = parsedIn
          } else if (dayRec.clockIn != null) {
            patch.clockIn = null
          }
          if (outInput.value) {
            const parsedOut = parseDayTime(dayRec.dayKey, outInput.value, config.dayCutoffHour)
            if (parsedOut == null) throw Error('下班时间格式无效')
            patch.clockOut = parsedOut
          } else if (dayRec.clockOut != null) {
            patch.clockOut = null
          }
          await api('/days/' + dayRec.dayKey, patch)
          await load()
          showToast('已更新上下班时间')
        }, 'fm-att-btn is-primary')
      )
      if (dayRec.clockOut != null) {
        btnRow.append(
          actionBtn('清除下班', async () => {
            await api('/days/' + dayRec.dayKey, { clockOut: null })
            await load()
            showToast('已清除下班时间')
          }, 'fm-att-btn is-ghost')
        )
      }
      if (onCancel) {
        const cancelBtn = node('button', '取消', 'fm-att-btn is-ghost')
        cancelBtn.type = 'button'
        cancelBtn.onclick = onCancel
        btnRow.append(cancelBtn)
      }
      targetEl.append(
        makeField('上班时间', inInput),
        makeField('下班时间（未下班留空）', outInput),
        makeField('当天类型', typeSelect),
        btnRow
      )
      return { inInput, outInput }
    }

    // ─── 1. 今日总览（极简主卡） ───
    const heroCard = node('section', null, 'fm-att-hero')
    const stateRow = node('div', null, 'fm-pair')
    const stateTone =
      today.presenceState === 'at_office'
        ? 'fm-green'
        : today.presenceState === 'leaving'
          ? 'fm-amber'
          : 'fm-att-muted'
    const stateText =
      today.presenceState === 'at_office'
        ? '在公司'
        : today.presenceState === 'leaving'
          ? `离场确认中（${today.pendingLeaveAt ? fmtClock(today.pendingLeaveAt) : ''}）`
          : today.presenceState === 'left'
            ? '已下班'
            : '今日未到岗'
    const statBadge = node('span', null, `fm-stat ${stateTone}`)
    statBadge.append(node('i', null, 'fm-status'), document.createTextNode(stateText))
    const rulePill = node(
      'span',
      today.effectiveDayType === 'overtime_day'
        ? '加班日 · 全天'
        : `工作日 · ${fmtMinuteOfDay(config.overtimeStartMinute)} 起算`,
      'fm-att-pill'
    )
    stateRow.append(statBadge, rulePill)
    heroCard.append(stateRow)

    const metricBox = node('div', null, 'fm-att-metric')
    metricBox.append(renderBigDuration(today.liveOvertimeMinutes), node('p', '今日加班时长', 'fm-att-hero-sub'))
    heroCard.append(metricBox)

    // Two-column week / month strip
    const totals = node('div', null, 'fm-att-totals')
    const mkTotal = (label, value) => {
      const box = node('div', null, 'fm-att-total')
      box.append(node('span', label, 'fm-att-total-label'), node('strong', value, 'fm-att-total-val'))
      return box
    }
    totals.append(
      mkTotal('本周加班', fmtMinutes(data.weekOvertimeMinutes)),
      mkTotal(
        '本月加班',
        fmtMinutes(data.monthOvertimeMinutes) + (data.monthOvertimeDays ? ` · ${data.monthOvertimeDays}天` : '')
      )
    )
    heroCard.append(totals)

    // Clickable clock-in / clock-out tiles
    const todayEditor = node('div', null, 'fm-att-editor')
    todayEditor.hidden = true
    let editorInputs = null
    const openEditor = (focusField) => {
      if (todayEditor.hidden) {
        editorInputs = buildDayEditor(todayEditor, today, () => {
          todayEditor.hidden = true
        })
        todayEditor.hidden = false
      }
      if (focusField === 'in' && editorInputs?.inInput) editorInputs.inInput.focus()
      if (focusField === 'out' && editorInputs?.outInput) editorInputs.outInput.focus()
    }

    const clocks = node('div', null, 'fm-att-clocks')
    const mkClockTile = (label, timeText, subText, focusField) => {
      const tile = node('button', null, 'fm-att-clock')
      tile.type = 'button'
      tile.append(
        node('span', label, 'fm-att-clock-label'),
        node('strong', timeText, 'fm-att-clock-time'),
        node('span', subText, 'fm-att-clock-sub')
      )
      tile.onclick = () => openEditor(focusField)
      return tile
    }
    const inSub = today.clockIn ? sourceLabel(today.clockInSource) || '点此修改' : '点此补录'
    const outSub = today.clockOut
      ? sourceLabel(today.clockOutSource) || '点此修改'
      : today.pendingLeaveAt
        ? `待确认 ${fmtClock(today.pendingLeaveAt)}`
        : today.clockIn
          ? '在岗中 · 点此修改'
          : '—'
    clocks.append(
      mkClockTile('上班', fmtClock(today.clockIn), inSub, 'in'),
      mkClockTile('下班', fmtClock(today.clockOut), outSub, 'out')
    )
    heroCard.append(clocks)

    // Single contextual CTA row (stable idempotency eventId per pending action)
    const ctaRow = node('div', null, 'fm-att-cta')
    let pendingManualInId = null
    let pendingManualOutId = null
    if (today.presenceState === 'none') {
      ctaRow.append(
        actionBtn('现在打上班', async () => {
          pendingManualInId = pendingManualInId || makeEventId('manual_in')
          await api('/event', { eventId: pendingManualInId, kind: 'manual_in', source: 'manual', eventAt: Date.now() })
          pendingManualInId = null
          await load()
          showToast('已记录上班时间')
        }, 'fm-att-btn is-primary')
      )
    } else if (today.presenceState === 'at_office' || today.presenceState === 'leaving') {
      ctaRow.append(
        actionBtn('现在打下班', async () => {
          pendingManualOutId = pendingManualOutId || makeEventId('manual_out')
          await api('/event', { eventId: pendingManualOutId, kind: 'manual_out', source: 'manual', eventAt: Date.now() })
          pendingManualOutId = null
          await load()
          showToast('已记录下班时间')
        }, 'fm-att-btn is-primary')
      )
    }
    const editBtn = node('button', '修改今日时间', 'fm-att-btn is-ghost')
    editBtn.type = 'button'
    editBtn.onclick = () => {
      if (todayEditor.hidden) openEditor('in')
      else todayEditor.hidden = true
    }
    ctaRow.append(editBtn)
    heroCard.append(ctaRow, todayEditor)
    body.append(heroCard)

    // ─── 2. 近期记录（第二位，清晰流水） ───
    const histHead = node('div', null, 'fm-pair fm-group')
    histHead.append(node('span', '近期记录'), node('span', '点日期可修改', 'fm-att-group-tip'))
    body.append(histHead)

    const listWrap = node('section', null, 'fm-sect')
    if (!days.length) {
      listWrap.append(node('p', '暂无考勤记录，打一次卡或绑定公司 Wi-Fi 后会自动累计。', 'fm-att-empty'))
    } else {
      for (const d of days) {
        const item = node('details', null, 'fm-att-day')
        const sumEl = node('summary', null, 'fm-att-day-row')
        const left = node('span', null, 'fm-att-day-date')
        left.append(document.createTextNode(fmtDayLabel(d.dayKey)))
        if (d.effectiveDayType === 'overtime_day') left.append(node('em', '加班日', 'fm-att-mini-tag'))

        const rangeText = d.clockIn
          ? `${fmtClock(d.clockIn)} – ${d.clockOut ? fmtClock(d.clockOut) : d.dayKey === data.todayKey ? '在岗' : '未结'}`
          : '未记录'
        const otMins = d.dayKey === data.todayKey ? d.liveOvertimeMinutes : d.overtimeMinutes
        const otEl = node('span', fmtShortMinutes(otMins), otMins > 0 ? 'fm-att-day-ot has-ot' : 'fm-att-day-ot')
        sumEl.append(left, node('span', rangeText, 'fm-att-day-range'), otEl)
        item.append(sumEl)

        const editor = node('div', null, 'fm-att-editor is-in-list')
        item.addEventListener('toggle', () => {
          if (item.open && !editor.childElementCount) {
            buildDayEditor(editor, d, () => {
              item.open = false
            })
          }
        })
        item.append(editor)
        listWrap.append(item)
      }
    }
    body.append(listWrap)

    // ─── 3. 自动打卡与规则（平时收起，缺少关键配置时自动展开） ───
    const perms = nativeInfo?.permissions || {}
    const hasOfficeTarget = (config.officeWifiSsids && config.officeWifiSsids.length > 0) || config.officeLat != null
    const needsSetup = Boolean(
      nativeBridge &&
        (!hasOfficeTarget || !perms.location || !perms.backgroundLocation || !perms.usageStats || !perms.batteryIgnored)
    )
    const settingsFold = node('details', null, 'fm-att-settings')
    if (needsSetup) settingsFold.open = true

    const sumRow = node('summary', null, 'fm-pair')
    let summaryStatus = '展开设置'
    let summaryTone = 'fm-att-muted'
    if (nativeBridge) {
      if (needsSetup) {
        summaryStatus = '待完成配置'
        summaryTone = 'fm-amber'
      } else if (config.enabled) {
        summaryStatus = '自动记录中'
        summaryTone = 'fm-green'
      } else {
        summaryStatus = '已暂停'
      }
    }
    const rightMeta = node('span', null, 'fm-tail')
    rightMeta.append(
      node('span', summaryStatus, `fm-att-settings-state ${summaryTone}`),
      node('i', null, 'fm-ar')
    )
    sumRow.append(node('span', '自动打卡与规则', 'fm-att-settings-title'), rightMeta)
    settingsFold.append(sumRow)

    const settingsBody = node('div', null, 'fm-att-settings-body')

    if (nativeBridge && nativeInfo) {
      const autoBox = node('div', null, 'fm-att-subbox')
      const officeDesc = hasOfficeTarget
        ? [
            config.officeWifiSsids?.length ? `Wi-Fi：${config.officeWifiSsids.join(' / ')}` : '',
            config.officeLat != null ? '已记公司定位' : ''
          ]
            .filter(Boolean)
            .join(' · ')
        : '尚未绑定公司位置（在公司点下方按钮即可）'
      autoBox.append(node('p', officeDesc, 'fm-att-note'))

      // Compact single-line permission pills (friendly Chinese only)
      const chips = node('div', null, 'fm-att-chips')
      const addChip = (label, ok) => {
        chips.append(node('span', `${label} ${ok ? '✓' : '待开'}`, ok ? 'fm-att-chip is-ok' : 'fm-att-chip is-warn'))
      }
      addChip('定位权限', Boolean(perms.location && perms.backgroundLocation))
      addChip('钱包校准', Boolean(perms.usageStats))
      addChip('后台保活', Boolean(perms.batteryIgnored))
      autoBox.append(chips)

      const nativeBtns = node('div', null, 'fm-att-actions')
      nativeBtns.append(
        actionBtn('一键设为公司位置与 Wi-Fi', async () => {
          const snap = JSON.parse(nativeBridge.captureOfficeSnapshot())
          if (snap.error) throw Error(snap.error)
          const patch = { enabled: true }
          if (snap.wifiSsid) patch.officeWifiSsids = [...new Set([...(config.officeWifiSsids || []), snap.wifiSsid])]
          if (Number.isFinite(snap.lat) && Number.isFinite(snap.lng)) {
            patch.officeLat = Number(snap.lat.toFixed(6))
            patch.officeLng = Number(snap.lng.toFixed(6))
          }
          if (!patch.officeWifiSsids && patch.officeLat == null) throw Error('未能读取 Wi-Fi 或定位，请先开启定位权限')
          const cfg = await api('/config', patch)
          syncNativeConfig(cfg)
          await load()
          showToast('已绑定公司位置' + (snap.wifiSsid ? `与 Wi-Fi（${snap.wifiSsid}）` : ''))
        }, 'fm-att-btn is-primary'),
        actionBtn(config.enabled ? '暂停自动打卡' : '开启自动打卡', async () => {
          const cfg = await api('/config', { enabled: !config.enabled })
          syncNativeConfig(cfg)
          await load()
          showToast(cfg.enabled ? '已开启自动打卡' : '已暂停自动打卡')
        }, 'fm-att-btn is-ghost')
      )
      if (!perms.location || !perms.backgroundLocation) {
        nativeBtns.append(
          actionBtn('开启定位（始终允许）', async () => {
            nativeBridge.requestLocationPermission()
            showToast('请在弹窗中选择“始终允许”定位')
          }, 'fm-att-btn is-warn')
        )
      }
      if (!perms.usageStats) {
        nativeBtns.append(
          actionBtn('开启钱包校准权限', async () => {
            nativeBridge.openUsageAccessSettings()
            showToast('请在系统设置里允许 Famila 访问使用情况')
          }, 'fm-att-btn is-warn')
        )
      }
      if (!perms.batteryIgnored) {
        nativeBtns.append(
          actionBtn('允许后台运行', async () => {
            nativeBridge.requestIgnoreBatteryOptimization()
          }, 'fm-att-btn is-warn')
        )
      }
      autoBox.append(nativeBtns)
      settingsBody.append(autoBox)
    }

    // Rule form
    const form = node('div', null, 'fm-att-form')
    const startInput = node('input')
    startInput.type = 'time'
    startInput.value = fmtMinuteOfDay(config.overtimeStartMinute)

    const debounceInput = node('input')
    debounceInput.type = 'number'
    debounceInput.min = '5'
    debounceInput.max = '180'
    debounceInput.value = String(config.leaveDebounceMinutes)

    const dedInput = node('input')
    dedInput.type = 'number'
    dedInput.min = '0'
    dedInput.max = '240'
    dedInput.value = String(config.weekendDeductMinutes)

    const wifiInput = node('input')
    wifiInput.type = 'text'
    wifiInput.placeholder = '多个用逗号隔开'
    wifiInput.value = (config.officeWifiSsids || []).join(', ')

    const shareCheck = node('input')
    shareCheck.type = 'checkbox'
    shareCheck.checked = config.shareWithFamila !== false

    form.append(
      makeField('工作日加班起算', startInput),
      makeField('外出防抖（分钟）', debounceInput),
      makeField('双休扣午休（分钟）', dedInput),
      makeField('公司 Wi-Fi', wifiInput),
      makeField('让 Famila 知道今日状态', shareCheck),
      actionBtn('保存规则', async () => {
        const startMin = parseMinuteOfDay(startInput.value)
        if (startMin == null) throw Error('请输入有效的加班起算时间')
        const cfg = await api('/config', {
          overtimeStartMinute: startMin,
          leaveDebounceMinutes: Number(debounceInput.value) || 40,
          weekendDeductMinutes: Number(dedInput.value) || 0,
          officeWifiSsids: wifiInput.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          shareWithFamila: shareCheck.checked
        })
        syncNativeConfig(cfg)
        await load()
        showToast('规则已保存')
      }, 'fm-att-btn is-ghost')
    )
    settingsBody.append(form)
    settingsFold.append(settingsBody)
    body.append(settingsFold)
  }

  async function load() {
    try {
      const data = await api('?days=31')
      if (statusEl.textContent === '正在读取…') statusEl.textContent = ''
      render(data)
    } catch (e) {
      showToast(e.message || '无法读取工时记录', true)
    }
  }

  await load()
}
