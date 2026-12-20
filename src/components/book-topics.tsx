import { Link } from '@tanstack/react-router'
import { cn } from 'cn'
import { Check, Sparkles } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { Eyebrow } from '@/components/eyebrow'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet'
import { useUser } from '@/lib/auth'
import { type Block, type Book, type Entry } from '@/lib/books'
import { saveBook, useBooks } from '@/lib/queries'
import { findTopics, readPage, type Suggestions, topicsOf, useRunsLeft } from '@/lib/topics'

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`

/** A topic Claude suggested for the book, with what the reader chose: keep it, under its name or merged into another. */
type Choice = { name: string; entries: number[]; keep: boolean; into: string }
type Run = Suggestions & { unread: Block[]; choices: Choice[] }

/**
 * The topics kept for a book, as links to each topic, and Find topics: Claude suggests topics for what Find topics hasn't
 * read on the page yet, and the reader keeps, renames or merges them for the whole book before anything is saved.
 */
export function BookTopics({ book }: { book: Book }) {
  const user = useUser()!
  const { data: books } = useBooks()
  const topics = useMemo(() => topicsOf(books ?? []), [books])
  const page = useMemo(() => readPage(book), [book])
  const left = useRunsLeft()
  const [state, setState] = useState<'idle' | 'loading' | 'current' | 'review'>('idle')
  const [run, setRun] = useState<Run | null>(null)
  // The run whose reply is still wanted; closing the sheet while Claude reads drops its reply.
  const asked = useRef(0)

  const kept = [...new Set(page.entries.flatMap((e) => e.topics))]
  if (!page.entries.length && !page.unread.length) return null

  const find = async () => {
    if (!page.unread.length) return setState('current')
    const id = ++asked.current
    setState('loading')
    try {
      const s = await findTopics(user.id, book, page.unread, topics)
      if (asked.current !== id) return
      const names = [...new Set(s.entries.flatMap((e) => e.topics))]
      if (!names.length) {
        save(book, page.unread, s, [])
        toast('No topics found in the new quotes and notes.')
        return setState('idle')
      }
      const choices = names.map((name) => ({ name, entries: s.entries.flatMap((e, i) => (e.topics.includes(name) ? [i] : [])), keep: true, into: '' }))
      setRun({ ...s, unread: page.unread, choices })
      setState('review')
    } catch (e) {
      if (asked.current !== id) return
      toast.error((e as Error).message)
      setState('idle')
    }
  }

  // Keep the topics chosen for each entry Claude found. The blocks it read but left out are kept with no topics, so
  // the next run doesn't ask about them again.
  const save = (b: Book, unread: Block[], s: Suggestions, choices: Choice[]) => {
    const name = (c: Choice) => c.into || topics.find((t) => t.name.toLowerCase() === c.name.toLowerCase())?.name || c.name
    const found: Entry[] = s.entries.map((e, i) => ({
      blocks: e.blocks.map((j) => unread[j]),
      topics: [...new Set(choices.filter((c) => c.keep && c.entries.includes(i)).map(name))],
    }))
    const rest = unread.filter((_, j) => !s.entries.some((e) => e.blocks.includes(j))).map((x) => ({ blocks: [x], topics: [] }))
    saveBook(user.id, { ...b, topics: [...readPage(b).entries, ...found, ...rest] })
  }

  const close = () => {
    asked.current++
    setState('idle')
  }

  return (
    <div className="mt-4">
      {kept.length > 0 && (
        <div className="mb-3 flex flex-wrap gap-1.5">
          {kept.map((t) => (
            <Link key={t} to="/topic/$name" params={{ name: t }} className="rounded-full bg-olive-soft px-2.5 py-0.5 text-[12.5px] text-accent-foreground hover:underline">
              {t}
            </Link>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2.5">
        <Button size="lg" variant="outline" className="rounded-full px-4" disabled={state === 'loading' || left === 0} onClick={find}>
          <Sparkles /> {kept.length ? 'Find new topics' : 'Find topics'}
        </Button>
        {left !== undefined && <span className="text-[12px] text-muted-foreground tabular-nums">{left} left today</span>}
      </div>

      <Sheet open={state !== 'idle'} onOpenChange={(open) => !open && close()}>
        <SheetContent side="bottom" showCloseButton={false} className="mx-auto max-h-[88dvh] max-w-[680px] gap-0 rounded-t-2xl bg-background pb-[env(safe-area-inset-bottom)]">
          {state === 'loading' && (
            <div className="grid place-items-center gap-2 px-5 py-14 text-center text-muted-foreground">
              <span className="size-5 animate-spin rounded-full border-2 border-border border-t-primary" />
              <SheetTitle className="font-normal text-muted-foreground">
                Reading {[plural(page.unread.filter((b) => b.kind === 'quote').length, 'quote'), plural(page.unread.filter((b) => b.kind === 'note').length, 'note')].join(' and ')} in {book.title}…
              </SheetTitle>
              <SheetDescription className="text-[12.5px]">{topics.length ? `Comparing with your ${plural(topics.length, 'topic')}` : 'Finding the ideas in them'}</SheetDescription>
            </div>
          )}
          {state === 'current' && (
            <div className="grid place-items-center gap-4 px-5 py-14 text-center">
              <SheetTitle className="font-normal text-muted-foreground">Topics for {book.title} are up to date.</SheetTitle>
              <SheetDescription className="sr-only">Every quote and note on this page has been read.</SheetDescription>
              <Button size="lg" variant="outline" className="rounded-full px-6" onClick={close}>
                OK
              </Button>
            </div>
          )}
          {state === 'review' && run && (
            <Review
              book={book}
              run={run}
              topics={topics}
              onChange={(choices) => setRun({ ...run, choices })}
              onCancel={close}
              onSave={() => {
                save(book, run.unread, run, run.choices)
                const n = run.choices.filter((c) => c.keep).length
                toast.success(n ? `Saved ${plural(n, 'topic')} for ${book.title}.` : `No topics kept for ${book.title}.`)
                setState('idle')
              }}
            />
          )}
        </SheetContent>
      </Sheet>
    </div>
  )
}

function Review({
  book,
  run,
  topics,
  onChange,
  onCancel,
  onSave,
}: {
  book: Book
  run: Run
  topics: ReturnType<typeof topicsOf>
  onChange: (choices: Choice[]) => void
  onCancel: () => void
  onSave: () => void
}) {
  const [open, setOpen] = useState<string[]>([])
  const [renaming, setRenaming] = useState<string | null>(null)
  const existing = (name: string) => topics.find((t) => t.name.toLowerCase() === name.toLowerCase())
  const set = (i: number, c: Partial<Choice>) => onChange(run.choices.map((x, j) => (j === i ? { ...x, ...c } : x)))
  const quotes = run.unread.filter((b) => b.kind === 'quote').length
  const paired = run.entries.filter((e) => e.blocks.length > 1).length
  const keep = run.choices.filter((c) => c.keep).length

  return (
    <>
      <div className="border-b px-5 pt-4 pb-3">
        <Eyebrow className="text-primary">Suggested topics</Eyebrow>
        <SheetTitle className="mt-1 font-serif text-[22px] leading-tight font-normal">{book.title}</SheetTitle>
        <SheetDescription className="mt-1 text-[12.5px]">
          {plural(quotes, 'new quote')}
          {paired ? `, ${paired} with a note beside ${paired === 1 ? 'it' : 'them'}` : ''}. Keep the topics that fit the book.
        </SheetDescription>
      </div>
      <div className="grid gap-2.5 overflow-y-auto px-5 py-3">
        {run.choices.map((c, i) => {
          const target = existing(c.into || c.name)
          const near = !c.into && !target && run.similar.find((s) => s.topic === c.name)
          const shown = open.includes(c.name)
          return (
            <div key={c.name} className={cn('rounded-xl border bg-card p-3 transition-opacity', !c.keep && 'opacity-55')}>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  aria-pressed={c.keep}
                  aria-label={`Keep ${c.into || c.name}`}
                  onClick={() => set(i, { keep: !c.keep })}
                  className={cn('grid size-7 flex-none place-items-center rounded-full border-[1.5px]', c.keep ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}
                >
                  {c.keep && <Check className="size-4" />}
                </button>
                {renaming === c.name ? (
                  <input
                    autoFocus
                    aria-label="Topic name"
                    defaultValue={c.name}
                    className="min-w-0 flex-1 rounded-md border border-primary bg-background px-1.5 font-serif text-[19px] outline-none"
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    onBlur={(e) => {
                      const v = e.currentTarget.value.trim()
                      const taken = v && run.choices.some((x, j) => j !== i && x.name.toLowerCase() === v.toLowerCase())
                      if (v && !taken) {
                        setOpen(open.map((n) => (n === c.name ? v : n)))
                        set(i, { name: v })
                      }
                      setRenaming(null)
                    }}
                  />
                ) : (
                  <span className="min-w-0 flex-1 font-serif text-[19px] leading-tight">{c.into || c.name}</span>
                )}
                <span className={cn('flex-none rounded-full px-2 py-0.5 text-[11px]', target ? 'bg-muted text-muted-foreground' : 'bg-olive-soft text-accent-foreground')}>
                  {target ? `In ${plural(target.books.length, 'book')}` : 'New'}
                </span>
              </div>
              {c.into ? (
                <p className="mt-2 ml-[38px] text-[13px] text-muted-foreground">
                  Merged from “{c.name}”.{' '}
                  <button type="button" className="font-medium text-primary" onClick={() => set(i, { into: '' })}>
                    Undo
                  </button>
                </p>
              ) : (
                near && (
                  <p className="mt-2 ml-[38px] text-[13px] text-muted-foreground">
                    Close to <span className="font-medium text-foreground">{near.existing}</span>, in {plural(existing(near.existing)?.books.length ?? 0, 'book')}.{' '}
                    <button type="button" className="font-medium text-primary" onClick={() => set(i, { into: near.existing })}>
                      Use {near.existing}
                    </button>
                  </p>
                )
              )}
              <div className="mt-1.5 ml-[38px] flex flex-wrap gap-x-4 text-[13px] font-medium text-primary">
                <button type="button" className="py-1" onClick={() => setOpen(shown ? open.filter((n) => n !== c.name) : [...open, c.name])}>
                  {shown ? 'Hide' : 'Show'}{' '}
                  {c.entries.every((k) => run.entries[k].blocks.some((j) => run.unread[j].kind === 'quote'))
                    ? plural(c.entries.length, 'quote')
                    : `${c.entries.length} ${c.entries.length === 1 ? 'entry' : 'entries'}`}
                </button>
                {!c.into && (
                  <>
                    <button type="button" className="py-1" onClick={() => setRenaming(c.name)}>
                      Rename
                    </button>
                    {topics.some((t) => t.name !== c.name) && (
                      <select
                        aria-label={`Merge ${c.name} into a topic`}
                        value=""
                        onChange={(e) => e.target.value && set(i, { into: e.target.value })}
                        className="max-w-36 appearance-none bg-transparent py-1 text-primary outline-none"
                      >
                        <option value="">Merge into…</option>
                        {topics
                          .filter((t) => t.name !== c.name)
                          .map((t) => (
                            <option key={t.name}>{t.name}</option>
                          ))}
                      </select>
                    )}
                  </>
                )}
              </div>
              {shown &&
                c.entries.map((k) => (
                  <div key={k} className="mt-2 ml-[38px] border-l-2 border-border pl-2.5">
                    {run.entries[k].blocks.map((j) => {
                      const b = run.unread[j]
                      return (
                        <p key={j} className={cn('whitespace-pre-line', b.kind === 'quote' ? 'font-serif text-[14.5px] leading-snug italic' : 'mt-1 text-[12.5px] text-muted-foreground')}>
                          {b.text}
                        </p>
                      )
                    })}
                  </div>
                ))}
            </div>
          )
        })}
      </div>
      <div className="flex gap-2 border-t px-5 pt-3 pb-4">
        <Button size="lg" variant="outline" className="flex-1 rounded-full" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="lg" className="flex-1 rounded-full" onClick={onSave}>
          {keep ? `Save ${plural(keep, 'topic')}` : 'Save with no topics'}
        </Button>
      </div>
    </>
  )
}
