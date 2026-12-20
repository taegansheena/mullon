// Suggests topics for the quotes and notes on one book's page, with Claude.
// Deploy: supabase functions deploy find-topics, after `supabase secrets set ANTHROPIC_API_KEY=...`.
// Request: { title, author, blocks: [{ kind: 'quote' | 'note', text }], topics: [{ name, books }] }
// Reply: { entries: [{ blocks: [index], topics: [name] }], similar: [{ topic, existing }], left }
import { createClient } from 'npm:@supabase/supabase-js@2'

const RUNS_PER_DAY = 20
const MODEL = 'claude-sonnet-5-5'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

type Block = { kind: 'quote' | 'note'; text: string }

const SYSTEM = `You help a reader connect the ideas in the books they read. On a page for each book they keep quotes (passages copied from the book) and notes (their own thoughts). You suggest the topics of what they kept.

Group the blocks into entries. Each quote is its own entry. A note that comments on a quote joins that quote's entry: usually that's a note right after the quote, and a note further away only when it clearly refers back to a particular quote. Any other note is an entry of its own. Leave out blocks with nothing to tag, such as page numbers or reminders.

Suggest few, broad topics: about three to five for the whole book, and one or two for each entry. A topic is a theme that recurs across many books and that a reader would want to follow through their reading, such as "Work", "Simplicity", "Capitalism", "Grief" or "Attention". Prefer one broad topic that covers several entries over a narrow one for a single entry: "Quiet desperation" belongs under "Work" or "Meaning", and "Values and priorities" under "Simplicity". Leave an entry with no topics rather than invent a narrow one for it. Write a topic as a short noun phrase in sentence case, usually one or two words. Never use the book's title, author or genre as a topic.

The reader's existing topics are listed with how many books each appears in. Use an existing topic whenever one fits, with its exact spelling, so their topics deepen over time. Suggest a new topic only when none fits, and when a new topic is close to an existing one, list the pair in "similar". Within this book, reuse a topic across entries rather than near-synonyms of it.

Always answer by calling suggest_topics once, and nothing else.`

const TOOL = {
  name: 'suggest_topics',
  description: 'Record the entries found on the page and their topics.',
  input_schema: {
    type: 'object',
    properties: {
      entries: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            blocks: { type: 'array', items: { type: 'integer' }, description: 'Indexes of the blocks in this entry.' },
            topics: { type: 'array', items: { type: 'string' }, description: 'One or two topics.' },
          },
          required: ['blocks', 'topics'],
        },
      },
      similar: {
        type: 'array',
        items: {
          type: 'object',
          properties: { topic: { type: 'string', description: 'A new topic.' }, existing: { type: 'string', description: 'The existing topic it is close to.' } },
          required: ['topic', 'existing'],
        },
      },
    },
    required: ['entries', 'similar'],
  },
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  // Act as the signed-in person, so the database only shows and records their own runs.
  const auth = req.headers.get('Authorization') ?? ''
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } } })
  const { data: who } = await db.auth.getUser(auth.replace(/^Bearer /, ''))
  if (!who.user) return reply(401, { error: 'Sign in to find topics.' })

  const body = await req.json().catch(() => null)
  const blocks: Block[] = Array.isArray(body?.blocks)
    ? body.blocks
        .filter((b: Block) => (b?.kind === 'quote' || b?.kind === 'note') && typeof b.text === 'string' && b.text.trim())
        .slice(0, 300)
        .map((b: Block) => ({ kind: b.kind, text: b.text.slice(0, 4000) }))
    : []
  if (!blocks.length) return reply(400, { error: 'There’s nothing on this page to find topics in.' })
  const topics: { name: string; books: number }[] = Array.isArray(body.topics)
    ? body.topics.filter((t: { name?: unknown }) => typeof t?.name === 'string').slice(0, 1000)
    : []

  const since = new Date(Date.now() - 864e5).toISOString()
  const { count, error } = await db.from('topic_runs').select('*', { count: 'exact', head: true }).gte('ran_at', since)
  if (error) return reply(500, { error: 'Couldn’t check today’s runs. Try again.' })
  const used = count ?? 0
  if (used >= RUNS_PER_DAY) return reply(429, { error: `You’ve used all ${RUNS_PER_DAY} of today’s runs. Try again tomorrow.`, left: 0 })

  const prompt = [
    `Book: ${String(body.title ?? '').slice(0, 300)}${body.author ? ` by ${String(body.author).slice(0, 300)}` : ''}`,
    '',
    'Existing topics:',
    topics.length ? topics.map((t) => `- ${t.name} (${Number(t.books) || 0} ${t.books === 1 ? 'book' : 'books'})`).join('\n') : '(none yet)',
    '',
    'Blocks:',
    ...blocks.map((b, i) => `[${i}] ${b.kind}: ${b.text}`),
  ].join('\n')

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': Deno.env.get('ANTHROPIC_API_KEY')!, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 16000,
      system: SYSTEM,
      tools: [TOOL],
      messages: [{ role: 'user', content: prompt }],
    }),
  })
  if (!res.ok) {
    const detail = `${res.status} ${(await res.text()).slice(0, 500)}`
    console.error('Claude', detail)
    return reply(502, { error: 'Claude couldn’t suggest topics just now. Try again.', detail })
  }
  const out = (await res.json()).content?.find((c: { type: string }) => c.type === 'tool_use')?.input ?? {}

  // Keep only what the app can use: each block in at most one entry, up to two distinct topics each.
  const taken = new Set<number>()
  const known = new Map(topics.map((t) => [t.name.toLowerCase(), t.name]))
  const entries = (Array.isArray(out.entries) ? out.entries : []).flatMap((e: { blocks?: unknown[]; topics?: unknown[] }) => {
    const bs = (e.blocks ?? []).filter((i): i is number => Number.isInteger(i) && (i as number) >= 0 && (i as number) < blocks.length && !taken.has(i as number))
    const ts = [...new Set((e.topics ?? []).filter((t): t is string => typeof t === 'string').map((t) => t.trim().slice(0, 60)).filter(Boolean).map((t) => known.get(t.toLowerCase()) ?? t))].slice(0, 2)
    if (!bs.length || !ts.length) return []
    bs.forEach((i) => taken.add(i))
    return [{ blocks: bs.sort((a, b) => a - b), topics: ts }]
  })
  const suggested = new Set(entries.flatMap((e: { topics: string[] }) => e.topics))
  const similar = (Array.isArray(out.similar) ? out.similar : []).flatMap((s: { topic?: unknown; existing?: unknown }) => {
    const topic = String(s?.topic ?? '')
    const existing = known.get(String(s?.existing ?? '').toLowerCase())
    return suggested.has(topic) && !known.has(topic.toLowerCase()) && existing ? [{ topic, existing }] : []
  })

  // Count the run only once it worked.
  await db.from('topic_runs').insert({})
  return reply(200, { entries, similar, left: RUNS_PER_DAY - used - 1 })
})
