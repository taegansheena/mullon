import { createFileRoute, Link, Navigate } from '@tanstack/react-router'
import { cn } from 'cn'
import { useMemo } from 'react'
import { TopicMark } from '@/components/depth-mark'
import { Eyebrow } from '@/components/eyebrow'
import { TopBar } from '@/components/top-bar'
import { useBooks } from '@/lib/queries'
import { type Mention, topicCounts, topicsOf } from '@/lib/topics'

export const Route = createFileRoute('/_authed/topic/$name')({ component: TopicPage })

/** Every quote and note kept under one topic, grouped by book, books with the most on the topic first. */
function TopicPage() {
  const { name } = Route.useParams()
  const { data: books, isPending } = useBooks()
  const topic = useMemo(() => topicsOf(books ?? []).find((t) => t.name === name), [books, name])
  if (isPending) return null
  if (!topic) return <Navigate to="/" search={{ show: 'topics' }} replace />
  const byBook = new Map<string, Mention[]>()
  for (const m of topic.mentions) byBook.set(m.book.id, [...(byBook.get(m.book.id) ?? []), m])
  const groups = [...byBook.values()].sort((a, b) => b.length - a.length)

  return (
    <>
      <TopBar back={{ to: '/', search: { show: 'topics' } }} backLabel="Topics">
        <Eyebrow>Topic</Eyebrow>
      </TopBar>
      <div className="flex items-center gap-4 border-b pt-1 pb-5">
        <TopicMark topic={topic} size={84} />
        <div className="min-w-0">
          <h2 className="font-serif text-[30px] leading-[1.08] tracking-tight text-balance">{topic.name}</h2>
          <div className="mt-1.5 text-muted-foreground tabular-nums">{topicCounts(topic)}</div>
        </div>
      </div>
      {groups.map((ms) => (
        <section key={ms[0].book.id} className="pt-6">
          <Link to="/book/$id" params={{ id: ms[0].book.id }} className="group">
            <Eyebrow>
              <span className="text-primary group-hover:underline">{ms[0].book.title}</span>
              {ms[0].book.author && ` · ${ms[0].book.author}`}
            </Eyebrow>
          </Link>
          {ms.map((m, i) => (
            <div key={i} className="mt-3.5">
              {m.entry.blocks.map((b, j) =>
                b.kind === 'quote' ? (
                  <blockquote key={j} className="mt-2 border-l-2 border-primary py-0.5 pl-[18px] font-serif text-[18px] leading-[1.55] whitespace-pre-line text-pretty italic">
                    {b.text}
                  </blockquote>
                ) : (
                  <p key={j} className={cn('mt-1.5 text-[15px] leading-relaxed whitespace-pre-line text-pretty', m.entry.blocks.some((x) => x.kind === 'quote') && 'pl-5 text-muted-foreground')}>
                    {b.text}
                  </p>
                ),
              )}
            </div>
          ))}
        </section>
      ))}
    </>
  )
}
