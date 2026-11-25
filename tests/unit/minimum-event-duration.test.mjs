import assert from 'node:assert/strict'
import test from 'node:test'

let moduleDefinition
globalThis.Module = {
  register: function (_name, definition) {
    moduleDefinition = definition
  },
}

await import('../../MMM-CalendarExt3Journal.js')

function regularize(events, eventMinDuration = 30) {
  const instance = {
    ...moduleDefinition,
    library: {
      prepareEvents: ({ targetEvents }) => targetEvents,
      eventsByDate: ({ targetEvents, startTime }) => [{ date: startTime, events: targetEvents }],
    },
  }
  const startDay = new Date(2026, 10, 26)
  const startHour = new Date(2026, 10, 26, 10)

  return instance.regularize(events, {
    days: 1,
    hourLength: 3,
    eventMinDuration,
    maxLaneThreshold: 3,
  }, { startDay, startHour }).single
}

function event(title, startMinutes, durationMinutes) {
  const startDate = new Date(2026, 10, 26, 10, startMinutes).valueOf()
  return {
    title,
    startDate,
    endDate: startDate + durationMinutes * 60 * 1000,
    isFullday: false,
    isMultiday: false,
  }
}

test('short consecutive events use separate lanes for their visual overlap', () => {
  const result = regularize([
    event('five minutes', 0, 5),
    event('fifteen minutes', 15, 15),
    event('next event', 30, 5),
  ])

  assert.equal(result[0].vDisplayDuration, 30 * 60 * 1000)
  assert.equal(result[1].vDisplayDuration, 30 * 60 * 1000)
  assert.equal(result[0].laneIndex, 0)
  assert.equal(result[1].laneIndex, 1)
  assert.equal(result[2].laneIndex, 0)
  assert.equal(result[0].totalLanes, 2)
  assert.equal(result[1].totalLanes, 2)
  assert.equal(result[2].totalLanes, 2)
})

test('long events and a disabled minimum keep their actual duration', () => {
  const longEvent = event('long event', 0, 45)
  const defaultMinimum = regularize([longEvent])
  const noMinimum = regularize([event('short event', 0, 5)], 0)

  assert.equal(defaultMinimum[0].vDisplayDuration, 45 * 60 * 1000)
  assert.equal(noMinimum[0].vDisplayDuration, 5 * 60 * 1000)
})

test('minimum displayed duration does not extend beyond the visible time range', () => {
  const result = regularize([event('late event', 175, 5)], 30)

  assert.equal(result[0].vDisplayDuration, 5 * 60 * 1000)
})
