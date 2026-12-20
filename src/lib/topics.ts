import { useQuery } from '@tanstack/react-query'
import { FunctionsHttpError } from '@supabase/supabase-js'
import { useUser } from './auth'
import { type Block, type Book, blocks, type Entry } from './books'
import { queryClient } from './queries'
import { supabase } from './supabase'

/** Find topics runs each person gets in any 24 hours; supabase/functions/find-topics enforces it. */
export const RUNS_PER_DAY = 20

// ---------- matching kept topics to the page ----------
// Topics are kept against the text of the blocks they were found for, since the page gives blocks no lasting identity.
// A block still carries its topics after a small edit, such as a fixed typo, and loses them after a rewrite, so the
// next Find topics asks about it again.

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const bigrams = (s: string) => {
  const m = new Map<string, number>()
  for (let i = 0; i < s.length - 1; i++) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) ?? 0) + 1)
  return m
}
/** How alike two texts are, from 0 to 1: the share of letter pairs they have in common (Dice's coefficient). */
export const similarity = (a: string, b: string) => {
  const x = bigrams(norm(a))
  const y = bigrams(norm(b))
  let both = 0
  let total = 0
  for (const [g, n] of x) both += Math.min(n, y.get(g) ?? 0)
  for (const n of x.values()) total += n
  for (const n of y.values()) total += n
  return total ? (2 * both) / total : norm(a) === norm(b) ? 1 : 0
}
/** How alike a block must stay to keep its topics. */
const SAME = 0.8

/**
 * A book's kept entries as its page reads now, each block replaced by its current text and dropped once rewritten
 * or deleted, and the blocks Find topics hasn't read yet.
 */
export const readPage = (book: Pick<Book, 'page' | 'topics'>) => {
  const page = blocks(book.page)
  const used = new Set<number>()
  const find = (b: Block) => {
    let best = -1
    let score = SAME
    for (const [i, p] of page.entries()) {
      if (used.has(i) || p.kind !== b.kind) continue
      if (p.text === b.text) return i
      const s = similarity(p.text, b.text)
      if (s >= score) [best, score] = [i, s]
    }
    return best
  }
  // Exact matches first, so a lightly edited copy of one quote can't take another quote's unchanged text.
  const kept = book.topics ?? []
  const matched = kept.map((e) => e.blocks.map((b) => {
    const i = page.findIndex((p, j) => !used.has(j) && p.kind === b.kind && p.text === b.text)
    if (i >= 0) used.add(i)
    return i
  }))
  const entries: Entry[] = []
  kept.forEach((e, k) => {
    const bs = e.blocks.flatMap((b, j) => {
      let i = matched[k][j]
      if (i < 0 && (i = find(b)) >= 0) used.add(i)
      return i < 0 ? [] : [page[i]]
    })
    if (bs.length) entries.push({ blocks: bs, topics: e.topics })
  })
  return { entries, unread: page.filter((_, i) => !used.has(i)) }
}

// ---------- topics across books ----------

export type Mention = { book: Book; entry: Entry }
export type Topic = { name: string; mentions: Mention[]; books: Book[]; quotes: number; notes: number }

/** Every topic kept across the books, deepest first: most quotes and notes, then most books. */
export const topicsOf = (books: Book[]): Topic[] => {
  const m = new Map<string, Mention[]>()
  for (const book of books)
    for (const entry of readPage(book).entries)
      for (const name of entry.topics) m.set(name, [...(m.get(name) ?? []), { book, entry }])
  return [...m]
    .map(([name, mentions]) => {
      const bs = mentions.flatMap((x) => x.entry.blocks)
      return {
        name,
        mentions,
        books: [...new Set(mentions.map((x) => x.book))],
        quotes: bs.filter((b) => b.kind === 'quote').length,
        notes: bs.filter((b) => b.kind === 'note').length,
      }
    })
    .sort((a, b) => b.quotes + b.notes - (a.quotes + a.notes) || b.books.length - a.books.length || a.name.localeCompare(b.name))
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`

/** A topic's depth, such as "5 quotes · 1 note · 3 books". */
export const topicCounts = (t: Topic) =>
  [t.quotes && plural(t.quotes, 'quote'), t.notes && plural(t.notes, 'note'), plural(t.books.length, 'book')].filter(Boolean).join(' · ')

// ---------- asking Claude ----------

/** What Find topics suggests for a book's unread blocks: entries point into those blocks by index. */
export type Suggestions = {
  entries: { blocks: number[]; topics: string[] }[]
  /** New topics that are close to a topic already kept. */
  similar: { topic: string; existing: string }[]
}

const runsKey = (userId: string) => ['topicRuns', userId]

/** How many Find topics runs are left in the last 24 hours. */
export const useRunsLeft = () => {
  const userId = useUser()!.id
  return useQuery({
    queryKey: runsKey(userId),
    queryFn: async () => {
      const since = new Date(Date.now() - 864e5).toISOString()
      const { count, error } = await supabase.from('topic_runs').select('*', { count: 'exact', head: true }).gte('ran_at', since)
      if (error) throw error
      return Math.max(RUNS_PER_DAY - (count ?? 0), 0)
    },
  }).data
}

/** Ask Claude for topics for a book's unread blocks, preferring the topics already kept across all books. */
export const findTopics = async (userId: string, book: Book, unread: Block[], topics: Topic[]): Promise<Suggestions> => {
  const { data, error } = await supabase.functions.invoke('find-topics', {
    body: { title: book.title, author: book.author, blocks: unread, topics: topics.map((t) => ({ name: t.name, books: t.books.length })) },
  })
  if (error) {
    const body = error instanceof FunctionsHttpError ? await error.context.json().catch(() => null) : null
    if (typeof body?.left === 'number') queryClient.setQueryData(runsKey(userId), body.left)
    throw new Error(body?.error ?? 'Couldn’t reach Claude. Check your connection and try again.')
  }
  queryClient.setQueryData(runsKey(userId), data.left)
  return data
}
