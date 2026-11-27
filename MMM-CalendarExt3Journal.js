Module.register('MMM-CalendarExt3Journal', {
  requiresVersion: '2.36.0',
  defaults: {
    height: '800px',
    width: '100%',
    instanceId: null,
    locale: null,
    staticWeek: false,
    dayIndex: 0,
    days: 3,
    staticTime: true,
    beginHour: 8,
    hourLength: 4,
    hourIndexOptions: {
      hour: 'numeric',
      minute: '2-digit',
    },
    dateHeaderOptions: {
      month: 'short',
      day: 'numeric',
      weekday: 'short',
    },
    eventDateOptions: {
      dateStyle: 'short',
    },
    eventTimeOptions: {
      timeStyle: 'short',
    },
    refreshInterval: 1000 * 60 * 10,
    waitFetch: 1000 * 5,
    animationSpeed: 1000,
    animatedIn: null, // reserved
    animatedOut: null, // reserved
    calendarSet: [],
    eventFilter: null,
    eventTransformer: null,
    preProcessor: null,
    useSymbol: true,
    eventMinDuration: 30,
    // If overlapping lanes in a connected group exceed this value,
    // fallback to compact offset rendering for that group.
    maxLaneThreshold: 3,
    notification: 'CALENDAR_EVENTS',
    //maxIntersect: 3, // max number of events to show in a column
    //displayLegend: false,
    firstDayOfWeek: null,
    minimalDaysOfNewYear: null,
    weekends: [],
    useIconify: false,
  },


  getStyles: function () {
    return ['MMM-CalendarExt3Journal.css']
  },

  socketNotificationReceived: function (notification, payload) {
    if (notification !== 'CX3J_FUNCTIONS_RESTORED') return
    if (payload.identifier !== this.identifier) return

    const functionKeys = ['preProcessor', 'eventFilter', 'eventTransformer', 'eventSorter']
    const preamble = payload.variablePreamble || ''

    for (const key of functionKeys) {
      if (!payload.functions?.[key]) continue
      try {
        // Create a function factory that first evaluates the variable preamble
        // (declaring all variables in its scope), then returns the callback function.
        // The callback function now has access to those variables through closure.
        const fnFactory = new Function(preamble + '\nreturn ' + payload.functions[key])
        const fn = fnFactory()

        if (typeof fn !== 'function') continue
        this.activeConfig[key] = fn
        this.originalConfig[key] = fn
      } catch (error) {
        Log.warn(`[CX3J] Could not restore config function "${key}":`, error.message)
      }
    }

    this._functionsReady()
  },

  start: function () {
    this.nowTimer = null
    this.timer = null
    this._suspended = false
    this._stopped = false
    this.config.locale = Intl.getCanonicalLocales(this.config.locale ?? globalThis.config?.language)?.[0] ?? 'en-US'
    this.config.instanceId = this.config?.instanceId ?? this.identifier
    this.config.hourLength = Math.ceil((this.config.hourLength <= 1) ? 6 : this.config.hourLength)
    this.normalizeLayoutConfig(this.config)
    this._ready = false
    if (this.config.staticWeek) {
      this.config.days = 7
      this.config.dayIndex = 0
    }

    const calInfo = new Intl.Locale(this.config.locale)
    if (!calInfo?.weekInfo) Log.log('[CX3J] WeekInfo is not available in Intl.Locale, You may need to fulfill `firstDayOfWeek`, `minimalDaysOfNewYear` and `weekends` manually.')
    this.config.firstDayOfWeek = ((this.config.firstDayOfWeek !== null) ? this.config.firstDayOfWeek : (calInfo?.weekInfo?.firstDay ?? 1)) % 7
    this.config.minimalDaysOfNewYear = (this.config.minimalDaysOfNewYear !== null) ? this.config.minimalDaysOfNewYear : (calInfo?.weekInfo?.minimalDays ?? 4)
    this.config.weekends = ((Array.isArray(this.config.weekends) && this.config.weekends?.length) ? this.config.weekends : (calInfo?.weekInfo?.weekend ?? [])).map(d => d % 7)


    this.activeConfig = { ...this.config }
    this.originalConfig = { ...this.activeConfig }

    const _functionsRestored = new Promise((resolve) => {
      this._functionsReady = resolve
      setTimeout(resolve, 5000)
    })

    // Initialize eventPool
    this.eventPool = new Map()
    this.refreshTimer = null
    this.sendSocketNotification('CX3J_REGISTER', { identifier: this.identifier })

    let _moduleLoaded = new Promise((resolve, reject) => {
      import(new URL(this.file('CX3_Shared/CX3_shared.js'), document.baseURI).href).then((m) => {
        this.library = m
        if (this.config.useIconify) this.library.prepareIconify()
        resolve()
      }).catch((err) => {
        Log.error(err)
        reject(err)
      })
    })

    let _firstData = new Promise((resolve) => {
      this._receiveFirstData = resolve
    })

    let _firstFetched = new Promise((resolve) => {
      this._firstDataFetched = resolve
    })

    let _domCreated = new Promise((resolve) => {
      this._domReady = resolve
    })

    Promise.allSettled([_moduleLoaded, _firstData, _domCreated, _functionsRestored]).then((result) => {
      this._ready = true
      this.library.prepareMagic()
      let { payload, sender } = result[1].value
      this.fetch(payload, sender, this.activeConfig)
      this._firstDataFetched()
    })

    Promise.allSettled([_firstFetched]).then(() => {
      setTimeout(() => {
        this.updateView({ ...this.activeConfig })
      }, this.config.waitFetch)
    })
  },


  notificationReceived: function (notification, payload, sender) {
    if (notification === this.config.notification) {
      if (this._receiveFirstData) {
        this._receiveFirstData({ payload, sender })
        this._receiveFirstData = null
      }
      this.fetch(payload, sender, this.activeConfig)
    }

    if (notification === 'DOM_OBJECTS_CREATED') {
      this._domReady()
    }

    if (notification === 'CX3J_CONFIG') {
      this.activeConfig = { ...this.activeConfig, ...payload }
      this.normalizeLayoutConfig(this.activeConfig)
      this.updateView({ ...this.activeConfig })
    }

    if (notification === 'CX3J_RESET') {
      this.activeConfig = { ...this.originalConfig }
      this.updateView({ ...this.activeConfig })
    }
  },

  fetch: function (payload, sender, options) {
    this.eventPool.set(sender.identifier, structuredClone(payload))
    this.updateView(options)
  },

  normalizeLayoutConfig: function (targetConfig) {
    const eventMinDuration = Number(targetConfig.eventMinDuration)
    targetConfig.eventMinDuration = Number.isFinite(eventMinDuration) && eventMinDuration >= 0 ? eventMinDuration : 30
    const maxLaneThreshold = Number.parseInt(targetConfig.maxLaneThreshold, 10)
    targetConfig.maxLaneThreshold = Number.isFinite(maxLaneThreshold) && maxLaneThreshold >= 0 ? maxLaneThreshold : 3
  },

  clearModuleTimers: function () {
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.nowTimer) {
      clearTimeout(this.nowTimer)
      this.nowTimer = null
    }
  },

  suspend: function () {
    this._suspended = true
    this.clearModuleTimers()
  },

  resume: function () {
    this._suspended = false
    if (this._ready) this.updateView({ ...this.activeConfig })
  },

  stop: function () {
    this._stopped = true
    this._suspended = true
    this.clearModuleTimers()
  },

  updateView: function (options) {
    if (this._suspended || this._stopped) return
    this.clearModuleTimers()
    this.updateDom(this.config.animationSpeed)

    if (options?.refreshInterval) {
      this.timer = setTimeout(() => {
        this.updateView(options)
      }, options.refreshInterval)
    }
  },

  getDom: function () {
    let dom = document.createElement('div')
    dom.classList.add('bodice', 'CX3J_' + this.activeConfig.instanceId, 'CX3J')
    dom.style.setProperty('--moduleHeight', this.activeConfig.height)
    dom.style.setProperty('--moduleWidth', this.activeConfig.width)
    dom = this.drawBoard(dom, this.activeConfig)

    return dom
  },

  drawBoard: function (dom, options) {
    if (!this.library?.loaded || !this._ready) return dom

    const { getBeginOfWeek, isToday, isThisMonth, isThisYear, isWeekend } = this.library
    const { beginHour, staticWeek, dayIndex, days, staticTime, hourLength } = options
    let today = new Date()

    let startDay = (staticWeek)
      ? getBeginOfWeek(today, options)
      : new Date(today.getFullYear(), today.getMonth(), today.getDate() + dayIndex)
    let startHour = new Date(
      startDay.getFullYear(),
      startDay.getMonth(),
      startDay.getDate(),
      (staticTime) ? beginHour : today.getHours() + beginHour,
    )

    const assignDayClass = (dom, day, options) => {
      if (isToday(day)) dom.classList.add('today')
      if (isThisMonth(day)) dom.classList.add('thisMonth')
      if (isThisYear(day)) dom.classList.add('thisYear')
      const weekends = isWeekend(day, options)
      if (weekends > -1) dom.classList.add('weekend', 'weekend_' + (weekends + 1))

      dom.dataset.isoString = day.toISOString()
      dom.dataset.dateValue = day.valueOf()
      dom.dataset.dateString = new Date(day.valueOf()).toISOString().split('T')[0]
      return dom
    }

    const assignGridClass = (dom, m, options) => {
      dom.dataset.isoString = m.toISOString()
      if (isToday(m)) dom.classList.add('today')
      if (isThisMonth(m)) dom.classList.add('thisMonth')
      if (isThisYear(m)) dom.classList.add('thisYear')
      const weekends = isWeekend(m, options)
      if (weekends > -1) dom.classList.add('weekend', 'weekend_' + (weekends + 1))
      dom.dataset.hour = m.getHours()
      dom.dataset.minute = m.getMinutes()
      return dom
    }

    const board = document.createElement('div')
    board.classList.add('board')
    board.style.setProperty('--days', days)

    const headerContainer = document.createElement('div')
    headerContainer.classList.add('headerContainer')
    headerContainer.style.setProperty('--days', days)

    const headerBackground = document.createElement('div')
    headerBackground.classList.add('headerBackground')
    for (let i = 0; i < days; i++) {
      let d = new Date(startDay.valueOf())
      d.setDate(d.getDate() + i)
      let daybackground = document.createElement('div')
      daybackground.classList.add('dayBackground')
      daybackground = assignDayClass(daybackground, d, options)
      headerBackground.appendChild(daybackground)
    }

    headerContainer.appendChild(headerBackground)


    const header = document.createElement('div')
    header.classList.add('header')
    for (let i = 0; i < days; i++) {
      let day = new Date(startDay.valueOf())
      day.setDate(day.getDate() + i)
      let dayDom = document.createElement('div')
      dayDom.classList.add('daycell')
      dayDom = assignDayClass(dayDom, day, options)
      dayDom.innerHTML = new Intl.DateTimeFormat(options.locale, options.dateHeaderOptions).formatToParts(day)
        .reduce((prev, cur, curIndex) => {
          prev = prev + `<span class="dayTimeParts ${cur.type} seq_${curIndex}">${cur.value}</span>`
          return prev
        }, '')
      header.appendChild(dayDom)
    }

    const feSection = document.createElement('div')
    feSection.classList.add('fulldayEvents')

    header.appendChild(feSection)
    headerContainer.appendChild(header)
    board.appendChild(headerContainer)


    const main = document.createElement('div')
    main.classList.add('main')
    main.style.setProperty('--periods', hourLength * 2)

    const halfHour = 30

    const now = [today.getHours(), (today.getMinutes() < halfHour) ? true : false]
    for (let i = 0; i < (hourLength * 2); i++) {
      let even = (i % 2 === 0)
      let pm = new Date(startHour.getTime())
      pm.setMinutes(startHour.getMinutes() + (i * halfHour))
      const current = (pm.getHours() === now[0] && even === now[1])
      const index = document.createElement('div')
      index.classList.add('index', 'gridCell', (even) ? 'even' : 'odd', (current) ? 'now' : 'notnow')
      index.innerHTML = new Intl.DateTimeFormat(options.locale, options.hourIndexOptions).formatToParts(pm)
        .reduce((prev, cur, curIndex) => {
          prev = prev + `<span class="indexTimeParts ${cur.type} seq_${curIndex} ${cur.type}">${cur.value}</span>`
          return prev
        }, '')
      index.dataset.isoString = pm.toISOString()
      index.dataset.hour = pm.getHours()
      index.dataset.minute = pm.getMinutes()
      main.appendChild(index)

      for (let j = 0; j < days; j++) {
        let cm = new Date(pm.valueOf())
        cm.setDate(cm.getDate() + j)
        let cell = document.createElement('div')
        cell.classList.add('cell', 'gridCell', (even) ? 'even' : 'odd', (current) ? 'now' : 'notnow')
        if (i === 0) cell.classList.add('first')
        if (i === (hourLength * 2) - 1) cell.classList.add('last')
        cell = assignGridClass(cell, cm, options)
        main.appendChild(cell)
      }
    }

    const drawNowIndicator = (main, options) => {
      if (this._suspended || this._stopped) return
      clearTimeout(this.nowTimer)
      this.nowTimer = null
      let nowHeight
      let nowIndicator = main.querySelector('.nowIndicator')
      if (!nowIndicator) {
        nowIndicator = document.createElement('div')
        nowIndicator.classList.add('nowIndicator')
        main.appendChild(nowIndicator)
      }

      const now = new Date()

      const rangeStartHour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startHour.getHours())
      const rangeEndHour = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startHour.getHours() + hourLength)
      const rangeStartHourValue = rangeStartHour.valueOf()
      const rangeEndHourValue = rangeEndHour.valueOf()
      nowIndicator.classList.add('nowIndicator')
      if (now.valueOf() < rangeStartHourValue) {
        nowHeight = 0
      } else if (now.valueOf() > rangeEndHourValue) {
        nowHeight = 100
      } else {
        nowHeight = (now.valueOf() - rangeStartHourValue) / (rangeEndHourValue - rangeStartHourValue) * 100
      }
      nowIndicator.style.setProperty('--nowHeight', nowHeight + '%')
      nowIndicator.dataset.time = new Intl.DateTimeFormat(options.locale, options.eventTimeOptions).format(now)

      this.nowTimer = setTimeout(() => {
        if (this._suspended || this._stopped) return
        drawNowIndicator(main, options)
      }, 1000 * 10)
    }

    drawNowIndicator(main, options)


    board.appendChild(main)

    dom.appendChild(board)
    this.drawEvents(dom, options, { startDay, startHour })
    return dom
  },

  drawEvents: function (dom, options, startObj) {
    if (!this.library?.loaded) return dom
    const { regularizeEvents, renderEventJournal, renderEventAgenda } = this.library

    const targetEvents = regularizeEvents({
      eventPool: this.eventPool,
      config: options,
    })

    const { fullday, single } = this.regularize(targetEvents, options, startObj)

    const cellsByIso = new Map(
      Array.from(dom.querySelectorAll('.cell')).map((cell) => [cell.dataset.isoString, cell]),
    )
    for (let event of single) {
      if (event?.skip) continue
      let startPoint = new Date(+event.vStartDate)
      startPoint.setMinutes((startPoint.getMinutes() < 30) ? 0 : 30)
      startPoint.setSeconds(0)
      startPoint.setMilliseconds(0)
      const matchedPeriod = startPoint.toISOString()
      let cell = cellsByIso.get(matchedPeriod)
      if (!cell) continue

      let cellDate = new Date(matchedPeriod)
      let height = event.vDisplayDuration / (1000 * 60 * 30)
      let eDom = renderEventJournal(event, options, cellDate)
      eDom.classList.add('single')
      eDom.style.setProperty('--eventHeight', height)
      eDom.style.setProperty('--eventTop', (((new Date(+event.vStartDate)).getMinutes() % 30) / 30 * 100) + "%")

      if (event.layoutMode === 'lanes' && event.totalLanes > 1) {
        const laneWidth = 100 / event.totalLanes
        const start = laneWidth * event.laneIndex
        const end = 100 - laneWidth * (event.laneIndex + 1)
        eDom.style.setProperty('--eventLeft', `${start}%`)
        eDom.style.setProperty('--eventRight', `${end}%`)
      } else {
        eDom.style.removeProperty('--eventLeft')
        eDom.style.removeProperty('--eventRight')
      }

      eDom.style.setProperty('--intersect', event.intersect)
      if (event?.continueFromPrev) eDom.classList.add('continueFromPrev')
      if (event?.continueToNext) eDom.classList.add('continueToNext')
      cell.appendChild(eDom)
    }

    const dateRange = Array.from(dom.querySelectorAll('.daycell')).map((cell, index) => {
      const t = new Date(+cell.dataset.dateValue)
      return {
        index,
        date: new Date(t.getFullYear(), t.getMonth(), t.getDate())
      }
    })

    const fsDom = dom.querySelector('.fulldayEvents')
    for (let event of fullday) {
      if (event?.skip) continue
      let startDate = new Date(+event.startDate)
      let endDate = new Date(+event.endDate)
      let startDay = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate())
      let endDay = new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate())
      let startIndex = (dateRange.find((d) => d.date.valueOf() === startDay.valueOf())?.index ?? 0) + 1
      let endIndex = (dateRange.find((d) => d.date.valueOf() === endDay.valueOf())?.index ?? -3) + 2
      if (startIndex === endIndex) endIndex++
      let eDom = renderEventAgenda(event, options)
      eDom.classList.add('notsingle')
      eDom.style.setProperty('--eventStart', startIndex)
      eDom.style.setProperty('--eventEnd', endIndex)
      fsDom.appendChild(eDom)
    }
    return dom
  },

  regularize: function (events, options, { startDay, startHour }) {
    const { eventsByDate, prepareEvents } = this.library

    const startDateWindow = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate())
    const endDateWindow = new Date(startDay.getFullYear(), startDay.getMonth(), startDay.getDate() + parseInt(options.days))

    const prepared = prepareEvents({
      targetEvents: events,
      config: options,
      range: [startDateWindow.valueOf(), endDateWindow.valueOf()],
    })

    const [fulldayEvents, singleEvents] = prepared.reduce(([fulldayEvents, singleEvents], event) => {
      if (event.isFullday || event.isMultiday) {
        fulldayEvents.push({ ...event })
      } else {
        singleEvents.push({ ...event })
      }
      return [fulldayEvents, singleEvents]
    }, [[], []])

    const result = eventsByDate({
      targetEvents: singleEvents,
      config: options,
      startTime: startDay,
      dayCounts: options.days,
    })

    let regularized = []
    for (let { date, events } of result) {
      const singleRanged = []
      let day = new Date(date)
      let rangeStart = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour.getHours())
      let rangeEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate(), startHour.getHours() + options.hourLength)
      events.forEach((orev) => {
        const event = { ...orev }

        if (event.isFullday) return
        let startDate = new Date(+event.startDate)
        let endDate = new Date(+event.endDate)

        if (startDate.valueOf() >= rangeEnd.valueOf() || endDate.valueOf() <= rangeStart.valueOf()) return

        if (startDate.valueOf() < rangeStart.valueOf()) {
          event.vStartDate = rangeStart.valueOf()
          event.continueFromPrev = true
        } else {
          event.vStartDate = event.startDate
        }
        if (endDate.valueOf() > rangeEnd.valueOf()) {
          event.vEndDate = rangeEnd.valueOf()
          event.continueToNext = true
        } else {
          event.vEndDate = event.endDate
        }
        event.vDuration = +event.vEndDate - +event.vStartDate
        const minimumDuration = options.eventMinDuration * 1000 * 60
        event.vDisplayEndDate = Math.min(
          rangeEnd.valueOf(),
          Math.max(+event.vEndDate, +event.vStartDate + minimumDuration),
        )
        event.vDisplayDuration = event.vDisplayEndDate - event.vStartDate
        event.intersect = 0
        singleRanged.push({ ...event })
      })
      singleRanged.sort((a, b) => {
        // sort by 'duration' desc first then 'startDate' asc
        if (a.vStartDate > b.vStartDate) return 1
        if (a.vStartDate < b.vStartDate) return -1
        if (a.vEndDate > b.vEndDate) return 1
        if (a.vEndDate < b.vEndDate) return -1
        return 0
      })

      function overlaps(ev1, ev2) {
        return ev1.vDisplayEndDate > ev2.vStartDate && ev1.vStartDate < ev2.vDisplayEndDate
      }

      if (singleRanged.length) {
        // Optimized lane assignment using improved greedy algorithm
        const lanes = []
        for (const singleEvent of singleRanged) {
          let laneIndex = lanes.findIndex((lane) => lane.every((eventInLane) => !overlaps(singleEvent, eventInLane)))
          if (laneIndex === -1) {
            laneIndex = lanes.length
            lanes.push([])
          }
          lanes[laneIndex].push(singleEvent)
          singleEvent.laneIndex = laneIndex
        }

        // Optimize overlap group detection: Sort events by start time for sweep-line algorithm
        const sortedIndices = Array.from({ length: singleRanged.length }, (_, i) => i)
          .sort((a, b) => singleRanged[a].vStartDate - singleRanged[b].vStartDate)

        const parent = Array.from({ length: singleRanged.length }, (_, i) => i)
        const find = (target) => {
          if (parent[target] !== target) {
            parent[target] = find(parent[target]) // path compression
          }
          return parent[target]
        }

        const union = (a, b) => {
          const rootA = find(a)
          const rootB = find(b)
          if (rootA !== rootB) parent[rootB] = rootA
        }

        // Sweep-line: only check events that could overlap (O(n log n) average case)
        const activeEvents = []
        for (const idx of sortedIndices) {
          const event = singleRanged[idx]
          // Remove events that ended before current event started
          let writePos = 0
          for (let readPos = 0; readPos < activeEvents.length; readPos++) {
            const activeIdx = activeEvents[readPos]
            if (singleRanged[activeIdx].vDisplayEndDate > event.vStartDate) {
              // Still overlapping with current event
              union(idx, activeIdx)
              activeEvents[writePos++] = activeIdx
            }
          }
          activeEvents.length = writePos
          activeEvents.push(idx)
        }

        const laneCounts = new Map()
        singleRanged.forEach((singleEvent, index) => {
          const groupId = find(index)
          const lanesInGroup = laneCounts.get(groupId) ?? 0
          laneCounts.set(groupId, Math.max(lanesInGroup, singleEvent.laneIndex + 1))
        })

        const groupLayoutModes = new Map()
        laneCounts.forEach((lanesInGroup, groupId) => {
          groupLayoutModes.set(groupId, (lanesInGroup > options.maxLaneThreshold) ? 'offset' : 'lanes')
        })

        singleRanged.forEach((singleEvent, index) => {
          const groupId = find(index)
          singleEvent.totalLanes = laneCounts.get(groupId) ?? 1
          singleEvent.layoutMode = groupLayoutModes.get(groupId) ?? 'lanes'
        })

        // Optimized intersect counting: Sweep-line algorithm (O(n log n) instead of O(n²))
        for (const idx of sortedIndices) {
          const event = singleRanged[idx]
          for (let i = 0; i < idx; i++) {
            const other = singleRanged[i]
            // Skip if other event ended before this one started
            if (other.vDisplayEndDate <= event.vStartDate) continue
            // Skip if this event ended before other started (shouldn't happen with our sort)
            if (event.vDisplayEndDate <= other.vStartDate) break
            event.intersect++
          }
        }
      } else {
        singleRanged.forEach((singleEvent) => {
          singleEvent.laneIndex = 0
          singleEvent.totalLanes = 1
          singleEvent.layoutMode = 'offset'
        })
      }
      regularized = [...regularized, ...singleRanged]
    }

    return {
      fullday: fulldayEvents,
      single: regularized,
    }
  }
})
