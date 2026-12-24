// Cleans page addresses out of analytics events before they leave the browser.
//
// Analytics needs to know WHICH KIND of page was used, never whose. So every
// record ID is hidden by default, and only the public ones listed in
// ANY_ID are kept. A new page is therefore safe without anyone
// remembering to add it here.
//
// It walks the whole event instead of naming properties, because the same
// address turns up in many places (current page, referrer, previous page,
// first page of the visit, clicked links) and the library adds more over time.

const HIDDEN = '[hidden]'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

// Group 1 = catalogue pages, where the ID names a public session or plan, not
// a person's record. These are the only IDs kept; add to this list to keep more.
const ANY_ID = new RegExp(`(/(?:book/run|book|membership)/${UUID})|${UUID}|[0-9a-f]{32,}`, 'gi')
const WHOLE_ID = new RegExp(`^(?:${UUID}|[0-9a-f]{32,})$`, 'i')

/** An address (absolute, or starting with /) followed by its query and/or fragment. */
const ADDRESS_TAIL = /((?:https?:\/\/|\/)[^\s"'<>?#]*)(\?[^\s"'<>#]*)?(#[^\s"'<>]*)?/gi
const CAMPAIGN_PARAM = /^(?:utm_[a-z]+|gclid|fbclid)$/i

function campaignOnly(query: string | undefined): string {
  if (!query) return ''
  const kept = query
    .slice(1)
    .split('&')
    .filter(pair => CAMPAIGN_PARAM.test(pair.split('=')[0]))
  return kept.length ? `?${kept.join('&')}` : ''
}

export function cleanText(text: string): string {
  return text
    .replace(ADDRESS_TAIL, (_match, path: string, query?: string) => path + campaignOnly(query))
    .replace(ANY_ID, (_match, publicPath?: string) => publicPath ?? HIDDEN)
}

function cleanValue(value: unknown, key: string): unknown {
  if (typeof value === 'string') {
    // The library's own visit and device IDs, and `token` (the public project
    // key), are bare values. Copied HTML attributes (attr__*) are not exempt.
    if (WHOLE_ID.test(value) && !key.startsWith('attr__')) return value
    return cleanText(value)
  }
  if (Array.isArray(value)) return value.map(item => cleanValue(item, key))
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(
      // Keys too: some events are grouped by page address.
      Object.entries(value).map(([k, v]) => [cleanText(k), cleanValue(v, k)]),
    )
  }
  return value
}

/** PostHog `before_send`. If cleaning ever fails, the event is dropped, not sent as it was. */
export function cleanEvent<T extends object>(event: T | null): T | null {
  if (!event) return event
  try {
    return cleanValue({ ...event }, '') as T
  } catch {
    return null
  }
}
