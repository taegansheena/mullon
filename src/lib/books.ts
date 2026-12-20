export type Book = {
  id: string
  title: string
  author: string
  /** Dates as YYYY-MM-DD, or '' when not set. */
  start: string
  end: string
  /** Open Library cover ID, 'none' when there is no cover, or '' when not looked up yet. */
  cover: string
  /** Whether the book is on the shelf. */
  owned: boolean
  /** Notes and quotes as HTML: only paragraphs, blockquotes and line breaks (see sanitize). */
  page: string
  /**
   * What Find topics has read on the page and the topics kept for it (see lib/topics). Undefined only in copies cached
   * before topics existed, which then leave the stored topics alone when saved.
   */
  topics?: Entry[]
  /** When the book was last edited, in ms. The database keeps the most recent edit of each book. */
  updated: number
  deleted?: boolean
}

/** A quote or a paragraph of notes on a book's page, as text with its line breaks. */
export type Block = { kind: 'quote' | 'note'; text: string }

/** Blocks Find topics read together, such as a quote and the note about it, with the topics kept for them (maybe none). */
export type Entry = { blocks: Block[]; topics: string[] }

export type Row = {
  user_id: string
  id: string
  title: string
  author: string
  start_date: string
  end_date: string
  cover: string
  owned: boolean
  page: string
  topics?: Entry[]
  deleted: boolean
  updated: number
}

export const toRow = (b: Book, userId: string): Row => ({
  user_id: userId,
  id: b.id,
  title: b.title,
  author: b.author,
  start_date: b.start || '',
  end_date: b.end || '',
  cover: b.cover || '',
  owned: !!b.owned,
  page: b.page || '',
  ...(b.topics ? { topics: b.topics } : {}),
  deleted: !!b.deleted,
  updated: b.updated || 0,
})

export const fromRow = (r: Row): Book => ({
  id: r.id,
  title: r.title,
  author: r.author,
  start: r.start_date,
  end: r.end_date,
  cover: r.cover || '',
  owned: !!r.owned,
  page: sanitize(r.page),
  topics: Array.isArray(r.topics) ? r.topics : [],
  updated: Number(r.updated),
})

export type Status = 'tbr' | 'reading' | 'read'
// A book's list comes from its dates: no dates is to be read, a start only is reading, a finish is read.
export const status = (b: Pick<Book, 'start' | 'end'>): Status => (b.end ? 'read' : b.start ? 'reading' : 'tbr')

export const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)

const fmt = (d: string, year = true) =>
  d ? new Date(d + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) }) : ''

export const dateRange = (b: Book) => {
  if (!b.end) return b.start ? `Started ${fmt(b.start)}` : ''
  if (!b.start) return `Finished ${fmt(b.end)}`
  return `${fmt(b.start, b.start.slice(0, 4) !== b.end.slice(0, 4))} – ${fmt(b.end)}`
}

export const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7)
export const coverUrl = (id: string | number, size: 'S' | 'M' | 'L') => `https://covers.openlibrary.org/b/id/${id}-${size}.jpg`
export const hasCover = (cover: string) => /^\d+$/.test(cover || '')

export const quoteCount = (html: string) => (html.match(/<blockquote>(?!(<br>)*<\/blockquote>)/g) || []).length

// Keep only paragraphs, quotes and line breaks from the page.
export const sanitize = (html: string) => {
  const src = document.createElement('template')
  src.innerHTML = html
  const out = document.createElement('div')
  const walk = (from: Node, to: Node) => {
    for (const n of from.childNodes) {
      if (n.nodeType === Node.TEXT_NODE) {
        to.appendChild(document.createTextNode(n.textContent ?? ''))
        continue
      }
      if (!(n instanceof Element)) continue
      const tag = n.tagName
      if (tag === 'BR') {
        to.appendChild(document.createElement('br'))
        continue
      }
      if (tag === 'BLOCKQUOTE' || tag === 'P' || tag === 'DIV') {
        const el = document.createElement(tag === 'BLOCKQUOTE' ? 'blockquote' : 'p')
        walk(n, el)
        to.appendChild(el)
        continue
      }
      if (tag === 'SCRIPT' || tag === 'STYLE') continue
      walk(n, to)
    }
  }
  walk(src.content, out)
  return out.innerHTML
}

/** How much is written on a book's page: quotes kept, and paragraphs of notes. */
export const depth = (html: string) => {
  const quotes = quoteCount(html)
  const notes = (html.match(/<p>(?!(<br>)*<\/p>)/g) || []).length
  return { quotes, notes, total: quotes + notes }
}

/** The quotes on a book's page, as text with their line breaks. */
export const quotes = (html: string) => {
  const t = document.createElement('template')
  t.innerHTML = html.replace(/<br>/g, '\n')
  return [...t.content.querySelectorAll('blockquote')].map((q) => q.textContent!.trim()).filter(Boolean)
}

/** The quotes and note paragraphs on a book's page, in order, leaving out empty ones. */
export const blocks = (html: string): Block[] => {
  const t = document.createElement('template')
  t.innerHTML = html.replace(/<br>/g, '\n')
  return [...t.content.children]
    .filter((el) => el.tagName === 'BLOCKQUOTE' || el.tagName === 'P')
    .map((el) => ({ kind: el.tagName === 'BLOCKQUOTE' ? ('quote' as const) : ('note' as const), text: el.textContent!.trim() }))
    .filter((b) => b.text)
}

/** The last thing written on a book's page, quote or note: its bottom block, since the page keeps no time per paragraph. */
export const lastEntry = (html: string): { kind: 'quote' | 'note'; text: string } | undefined => {
  const t = document.createElement('template')
  t.innerHTML = html.replace(/<br>/g, ' ')
  const el = [...t.content.children].reverse().find((e) => e.textContent!.trim())
  return el && { kind: el.tagName === 'BLOCKQUOTE' ? 'quote' : 'note', text: el.textContent!.trim() }
}
