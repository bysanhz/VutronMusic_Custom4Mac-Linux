/**
 * Submit one listening checkpoint at 23:59 in the system's local time zone.
 * A single timer owns the deadline. check() may reuse the player's retry poll
 * to notice wall-clock changes or a deadline missed during system sleep.
 * Late execution never changes playback timestamps; the ledger owns dates,
 * transport retries and deduplication. stop() releases the timer on teardown.
 */
export const createNeteaseDailyUploadScheduler = (options: {
  submit: () => void
  now?: () => number
  setTimer?: typeof setTimeout
  clearTimer?: typeof clearTimeout
}) => {
  const now = options.now || Date.now
  const setTimer = options.setTimer || setTimeout
  const clearTimer = options.clearTimer || clearTimeout
  let active = false
  let timer: ReturnType<typeof setTimeout> | null = null
  let dueAt: number | null = null
  let lastSubmittedDate = ''
  const dateKey = (timestamp: number): string => new Date(timestamp).toDateString()

  const check = (): void => {
    if (!active) return
    if (timer !== null) clearTimer(timer)
    const timestamp = now()
    const deadline = new Date(timestamp)
    deadline.setHours(23, 59, 0, 0)
    const elapsedDeadline = dueAt !== null && dueAt <= timestamp ? dueAt : deadline.getTime()
    const shouldSubmit =
      elapsedDeadline <= timestamp && dateKey(elapsedDeadline) !== lastSubmittedDate
    if (shouldSubmit) lastSubmittedDate = dateKey(elapsedDeadline)
    if (deadline.getTime() <= timestamp || dateKey(timestamp) === lastSubmittedDate) {
      deadline.setDate(deadline.getDate() + 1)
    }
    dueAt = deadline.getTime()
    timer = setTimer(check, Math.max(1, dueAt - timestamp))
    if (shouldSubmit) options.submit()
  }

  return {
    start: (): void => {
      if (active) return
      active = true
      check()
    },
    check,
    stop: (): void => {
      active = false
      if (timer !== null) clearTimer(timer)
      timer = null
      dueAt = null
    }
  }
}
