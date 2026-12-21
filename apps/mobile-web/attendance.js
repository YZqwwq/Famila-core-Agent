// Owner-only attendance & overtime dashboard module (integrates with Android native bridge when available).
async function mountAttendance(host, headers = {}) {
  const node = (tag, text, cls) => {
    const e = document.createElement(tag)
    if (text != null) e.textContent = text
    if (cls) e.className = cls
    return e
  }
  const statusEl = node('p', '正在读取工时记录…', 'fm-att-status')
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
  const fmtMinuteOfDay = (min) => pad2(Math.floor(min / 60)) + ':' + pad2(min % 60)
  const parseMinuteOfDay = (str) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim())
    if (!m) return null
    const h = Number(m[1]), mm = Number(m[2])
    if (h < 0 || h > 23 || mm < 0 || mm > 59) return null
    return h * 60 + mm
  }
  const sourceLabel = (src) => {
    if (!src) return ''
    const map = {
      'wifi+wallet': 'Wi-Fi + 钱包校准',
      'geofence+wallet': '围栏 + 钱包校准',
      wifi: '公司 Wi-Fi',
      geofence: '地理围栏',
      nfc: '实体工卡 NFC',
      manual: '手动记录',
      auto: '自动感知'
    }
    return map[src] || src
  }
  const stateLabel = (day) => {
    if (day.presenceState === 'at_office') return '在公司'
    if (day.presenceState === 'leaving') return '离场确认中（' + (day.pendingLeaveAt ? fmtClock(day.pendingLeaveAt) + ' 离开' : '防抖中') + '）'
    if (day.presenceState === 'left') return '已下班'
    return '今日尚未到岗'
  }
  const parseDayTime = (dayKey, hhmm) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim())
    if (!m) return null
    const h = Number(m[1]), mm = Number(m[2])
    if (h < 0 || h > 23 || mm < 0 || mm > 59) return null
    const [y, mo, d] = dayKey.split('-').map(Number)
    let ts = Date.UTC(y, mo - 1, d, h, mm, 0, 0) - 8 * 3600000
    // Times between 00:00 and 03:59 belong to the next calendar morning of this attendance day.
    if (h < 4) ts += 24 * 3600000
    return ts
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
        statusEl.textContent = e.message || '操作失败'
      } finally {
        b.disabled = false
      }
    }
    return b
  }

  let latestData = null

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

  window.__familaOnNfcBound = async (uid) => {
    if (!uid || !latestData) return
    const list = [...new Set([...(latestData.config.nfcCardUids || []), String(uid).toUpperCase()])]
    try {
      statusEl.textContent = '已读取工卡编号，正在保存…'
      const cfg = await api('/config', { nfcCardUids: list })
      syncNativeConfig(cfg)
      await load()
      statusEl.textContent = '已绑定实体工卡（' + String(uid).slice(-6) + '）'
    } catch (e) {
      statusEl.textContent = e.message || '工卡绑定失败'
    }
  }

  window.__familaOnAttendanceUpdated = () => {
    void load()
  }

  function render(data) {
    latestData = data
    syncNativeConfig(data.config)
    const { today, config, days } = data
    const nativeInfo = getNativeStatus()
    body.replaceChildren()

    // 1. Today summary card
    const summaryCard = node('section', null, 'fm-sect fm-att-card')
    const head = node('div', null, 'fm-pair fm-att-head')
    head.append(
      node('strong', stateLabel(today)),
      node('span', today.effectiveDayType === 'overtime_day' ? '加班日（全天算加班）' : '工作日（' + fmtMinuteOfDay(config.overtimeStartMinute) + ' 后算加班）', 'fm-att-tag')
    )
    summaryCard.append(head)

    const addRow = (parent, label, val) => {
      const r = node('div', null, 'fm-rule fm-pair')
      r.append(node('span', label), node('span', val))
      parent.append(r)
    }
    addRow(summaryCard, '今日上班', fmtClock(today.clockIn) + (today.clockInSource ? ' · ' + sourceLabel(today.clockInSource) : ''))
    addRow(
      summaryCard,
      '今日下班',
      today.clockOut
        ? fmtClock(today.clockOut) + (today.clockOutSource ? ' · ' + sourceLabel(today.clockOutSource) : '')
        : today.pendingLeaveAt
          ? '待确认（' + fmtClock(today.pendingLeaveAt) + ' 离开）'
          : '—'
    )
    addRow(summaryCard, '今日加班', fmtMinutes(today.liveOvertimeMinutes))
    addRow(summaryCard, '本周累计加班', fmtMinutes(data.weekOvertimeMinutes))
    addRow(summaryCard, '本月累计加班', fmtMinutes(data.monthOvertimeMinutes) + (data.monthOvertimeDays ? `（${data.monthOvertimeDays} 天）` : ''))

    const quickRow = node('div', null, 'fm-att-actions')
    const todayEditor = node('div', null, 'fm-att-day-edit')
    todayEditor.hidden = true

    const makeField = (label, inputEl) => {
      const wrap = node('label', null, 'fm-att-field')
      wrap.append(node('span', label), inputEl)
      return wrap
    }
    const buildDayEditor = (targetEl, dayRec, onSaved) => {
      const inInput = node('input')
      inInput.type = 'time'
      inInput.value = dayRec.clockIn ? fmtClock(dayRec.clockIn) : ''
      const outInput = node('input')
      outInput.type = 'time'
      outInput.value = dayRec.clockOut ? fmtClock(dayRec.clockOut) : ''
      const typeSelect = node('select')
      for (const [val, label] of [
        ['', '默认（按星期）'],
        ['workday', `强制工作日（${fmtMinuteOfDay(config.overtimeStartMinute)} 后算加班）`],
        ['overtime_day', '强制加班日（全天算加班）']
      ]) {
        const opt = node('option', label)
        opt.value = val
        if ((dayRec.dayTypeOverride || '') === val) opt.selected = true
        typeSelect.append(opt)
      }
      const btnRow = node('div', null, 'fm-att-actions')
      btnRow.append(
        actionBtn('保存时间修改', async () => {
          const patch = { dayTypeOverride: typeSelect.value || null }
          if (inInput.value) {
            const parsedIn = parseDayTime(dayRec.dayKey, inInput.value)
            if (parsedIn == null) throw Error('上班时间格式无效')
            patch.clockIn = parsedIn
          } else if (dayRec.clockIn != null) {
            patch.clockIn = null
          }
          if (outInput.value) {
            const parsedOut = parseDayTime(dayRec.dayKey, outInput.value)
            if (parsedOut == null) throw Error('下班时间格式无效')
            patch.clockOut = parsedOut
          } else if (dayRec.clockOut != null) {
            patch.clockOut = null
          }
          await api('/days/' + dayRec.dayKey, patch)
          await load()
          statusEl.textContent = `已更新 ${dayRec.dayKey} 上下班时间`
          if (onSaved) onSaved()
        })
      )
      if (dayRec.clockOut != null) {
        btnRow.append(
          actionBtn('清除下班时间', async () => {
            await api('/days/' + dayRec.dayKey, { clockOut: null })
            await load()
            statusEl.textContent = `已清除 ${dayRec.dayKey} 下班时间`
            if (onSaved) onSaved()
          }, 'fm-att-btn is-muted')
        )
      }
      targetEl.append(
        makeField('上班时间', inInput),
        makeField('下班时间（未下班可留空）', outInput),
        makeField('当天计费类型', typeSelect),
        btnRow
      )
    }

    buildDayEditor(todayEditor, today)
    const editTodayBtn = node('button', '修改今日时间', 'fm-att-btn is-muted')
    editTodayBtn.type = 'button'
    editTodayBtn.onclick = () => {
      todayEditor.hidden = !todayEditor.hidden
      editTodayBtn.textContent = todayEditor.hidden ? '修改今日时间' : '收起修改'
    }

    quickRow.append(
      actionBtn('手动打上班', async () => {
        await api('/event', { kind: 'manual_in', source: 'manual', eventAt: Date.now() })
        await load()
        statusEl.textContent = '已记录上班时间'
      }),
      actionBtn('手动打下班', async () => {
        await api('/event', { kind: 'manual_out', source: 'manual', eventAt: Date.now() })
        await load()
        statusEl.textContent = '已记录下班时间'
      }),
      editTodayBtn
    )
    summaryCard.append(quickRow, todayEditor)
    body.append(summaryCard)

    // 2. Android native sensor & permission card
    const nativeCard = node('section', null, 'fm-sect fm-att-card')
    nativeCard.append(node('h3', '手机原生感知与校准', 'fm-att-title'))
    if (!nativeBridge) {
      nativeCard.append(node('p', '当前在普通浏览器中打开。安装新版 Famila Android App 后，可在这里一键绑定公司 Wi-Fi、地理围栏与钱包弹起校准。', 'fm-att-hint'))
    } else if (nativeInfo) {
      const perms = nativeInfo.permissions || {}
      addRow(nativeCard, '后台考勤监测', config.enabled ? (nativeInfo.monitoringRunning ? '运行中' : '已开启（待权限）') : '未开启')
      addRow(nativeCard, '定位与后台定位', perms.location ? (perms.backgroundLocation ? '已授权' : '仅前台（建议改“始终允许”）') : '未授权')
      addRow(nativeCard, '钱包校准（使用情况权限）', perms.usageStats ? '已授权' : '未授权')
      addRow(nativeCard, '电池无限制', perms.batteryIgnored ? '已加入白名单' : '受系统省电限制')
      addRow(nativeCard, '当前 Wi-Fi', nativeInfo.currentWifi || '未连接 / 需定位权限')
      if (nativeInfo.pendingQueueCount > 0) addRow(nativeCard, '待补传事件', nativeInfo.pendingQueueCount + ' 条')

      const permRow = node('div', null, 'fm-att-actions')
      permRow.append(
        actionBtn(config.enabled ? '暂停自动监测' : '开启自动监测', async () => {
          const cfg = await api('/config', { enabled: !config.enabled })
          syncNativeConfig(cfg)
          await load()
          statusEl.textContent = cfg.enabled ? '已开启后台自动监测' : '已暂停后台自动监测'
        }),
        actionBtn('一键设为公司位置与 Wi-Fi', async () => {
          const snap = JSON.parse(nativeBridge.captureOfficeSnapshot())
          if (snap.error) throw Error(snap.error)
          const patch = { enabled: true }
          if (snap.wifiSsid) patch.officeWifiSsids = [...new Set([...(config.officeWifiSsids || []), snap.wifiSsid])]
          if (Number.isFinite(snap.lat) && Number.isFinite(snap.lng)) {
            patch.officeLat = Number(snap.lat.toFixed(6))
            patch.officeLng = Number(snap.lng.toFixed(6))
          }
          if (!patch.officeWifiSsids && patch.officeLat == null) throw Error('未能读取到当前 Wi-Fi 或定位，请先授予位置权限')
          const cfg = await api('/config', patch)
          syncNativeConfig(cfg)
          await load()
          statusEl.textContent = '已登记公司位置' + (snap.wifiSsid ? '与 Wi-Fi（' + snap.wifiSsid + '）' : '')
        })
      )
      nativeCard.append(permRow)

      const authRow = node('div', null, 'fm-att-actions')
      if (!perms.location || !perms.backgroundLocation) {
        authRow.append(actionBtn('授权定位', async () => {
          nativeBridge.requestLocationPermission()
          statusEl.textContent = '请在系统弹窗中选择“始终允许”定位'
        }, 'fm-att-btn is-muted'))
      }
      if (!perms.usageStats) {
        authRow.append(actionBtn('开启使用情况权限（钱包校准）', async () => {
          nativeBridge.openUsageAccessSettings()
          statusEl.textContent = '请在系统设置中开启 Famila 的使用情况访问权限'
        }, 'fm-att-btn is-muted'))
      }
      if (!perms.batteryIgnored) {
        authRow.append(actionBtn('关闭省电限制', async () => {
          nativeBridge.requestIgnoreBatteryOptimization()
        }, 'fm-att-btn is-muted'))
      }
      if (authRow.childElementCount) nativeCard.append(authRow)

      if (Array.isArray(nativeInfo.installedWallets) && nativeInfo.installedWallets.length) {
        nativeCard.append(node('p', '已识别本机钱包应用：' + nativeInfo.installedWallets.join('、'), 'fm-att-hint'))
      }
    }
    body.append(nativeCard)

    // 3. Rules & settings collapsible
    const settingsDetails = node('details', null, 'fm-sect fm-att-card fm-att-fold')
    settingsDetails.append(node('summary', '考勤与联动规则设置'))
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
    wifiInput.placeholder = '多个 Wi-Fi 用逗号隔开'
    wifiInput.value = (config.officeWifiSsids || []).join(', ')

    const radiusInput = node('input')
    radiusInput.type = 'number'
    radiusInput.min = '50'
    radiusInput.max = '2000'
    radiusInput.value = String(config.officeRadiusMeters)

    const shareCheck = node('input')
    shareCheck.type = 'checkbox'
    shareCheck.checked = config.shareWithFamila !== false

    form.append(
      makeField('工作日加班起算时间', startInput),
      makeField('离场防抖确认（分钟）', debounceInput),
      makeField('双休日扣除午休（分钟）', dedInput),
      makeField('公司 Wi-Fi 名称', wifiInput),
      makeField('公司地理围栏半径（米）', radiusInput),
      makeField('让 Famila 轻度感知今日上下班状态', shareCheck)
    )
    if (config.officeLat != null && config.officeLng != null) {
      form.append(node('p', `已登记公司坐标：${config.officeLat}, ${config.officeLng}`, 'fm-att-hint'))
    }
    form.append(
      actionBtn('保存规则', async () => {
        const startMin = parseMinuteOfDay(startInput.value)
        if (startMin == null) throw Error('请输入有效的加班起算时间')
        const cfg = await api('/config', {
          overtimeStartMinute: startMin,
          leaveDebounceMinutes: Number(debounceInput.value) || 40,
          weekendDeductMinutes: Number(dedInput.value) || 0,
          officeWifiSsids: wifiInput.value.split(/[,，]/).map((s) => s.trim()).filter(Boolean),
          officeRadiusMeters: Number(radiusInput.value) || 200,
          shareWithFamila: shareCheck.checked
        })
        syncNativeConfig(cfg)
        await load()
        statusEl.textContent = '考勤规则已保存'
      })
    )
    settingsDetails.append(form)
    body.append(settingsDetails)

    // 4. Recent 30 days history
    const listWrap = node('section', null, 'fm-sect fm-att-card')
    listWrap.append(node('h3', '近期记录（点击可微调）', 'fm-att-title'))
    if (!days.length) {
      listWrap.append(node('p', '还没有考勤记录，设置公司 Wi-Fi/位置或手动打一次卡即可开始统计。', 'fm-att-hint'))
    } else {
      for (const d of days) {
        const item = node('details', null, 'fm-att-day')
        const sumEl = node('summary', null, 'fm-pair')
        const leftTxt = `${d.dayKey} ${d.effectiveDayType === 'overtime_day' ? '· 加班日' : ''}`
        const rightTxt = `${fmtClock(d.clockIn)}–${fmtClock(d.clockOut)} · 加班 ${fmtMinutes(d.dayKey === data.todayKey ? d.liveOvertimeMinutes : d.overtimeMinutes)}`
        sumEl.append(node('span', leftTxt), node('span', rightTxt, 'fm-att-day-meta'))
        item.append(sumEl)

        const editor = node('div', null, 'fm-att-day-edit')
        buildDayEditor(editor, d)
        item.append(editor)
        listWrap.append(item)
      }
    }
    body.append(listWrap)
  }

  async function load() {
    try {
      const data = await api('?days=31')
      statusEl.textContent = ''
      render(data)
    } catch (e) {
      statusEl.textContent = e.message || '无法读取工时记录'
    }
  }

  await load()
}
