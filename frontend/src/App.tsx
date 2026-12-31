import { useMemo, useState } from 'react'

type ItemStatus = 'Confirmed' | 'Unclear' | 'Missing'
type Priority = 'High' | 'Medium' | 'Low'

interface BriefMetadata {
  project_title: string
  problem_statement: string
  objectives: string
  target_users: string
  constraints: string
  timeline: string
  budget: string
}

interface ChecklistItem {
  id: string
  label: string
  status: ItemStatus
  quote: string | null
  quote_verified: boolean
  question: string | null
  priority: Priority
}

interface Ambiguity {
  term: string
  reason: string
  clarification: string
}

interface AnalyzeResponse {
  original_request: string
  brief: BriefMetadata
  items: ChecklistItem[]
  ambiguities: Ambiguity[]
  deliverables_checklist: string[]
}

const API_BASE_URL = (
  import.meta.env.VITE_API_BASE_URL || 'http://localhost:8000'
).replace(/\/+$/, '')

const MAX_REQUEST_CHARS = 10_000

const DENTAL_CLINIC_SAMPLE =
  'We run a small dental clinic and patients keep calling to book. We need a website where patients can book and cancel appointments online. It should be fast, user-friendly and secure. Reception staff need to see the daily schedule. SMS reminders would be nice, maybe. We want it live before March. Budget is not decided yet.'

const BRIEF_FIELDS: Array<{
  key: keyof BriefMetadata
  label: string
  multiline?: boolean
  fullWidth?: boolean
}> = [
  { key: 'project_title', label: 'Project Title', fullWidth: true },
  { key: 'problem_statement', label: 'Problem Statement', multiline: true },
  { key: 'objectives', label: 'Objectives', multiline: true },
  { key: 'target_users', label: 'Target Users', fullWidth: true },
  { key: 'constraints', label: 'Constraints', multiline: true },
  { key: 'timeline', label: 'Timeline' },
  { key: 'budget', label: 'Budget' },
]

const STATUS_BADGE_STYLES: Record<ItemStatus, string> = {
  Confirmed: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  Unclear: 'bg-amber-50 text-amber-800 border-amber-200',
  Missing: 'bg-rose-50 text-rose-800 border-rose-200',
}

const PRIORITY_BADGE_STYLES: Record<Priority, string> = {
  High: 'bg-rose-50 text-rose-700 border-rose-200',
  Medium: 'bg-amber-50 text-amber-700 border-amber-200',
  Low: 'bg-slate-100 text-slate-700 border-slate-200',
}

const PRIORITY_ORDER: Record<Priority, number> = {
  High: 0,
  Medium: 1,
  Low: 2,
}

function normalizeText(value: string): string {
  return value.toLowerCase().trim().replace(/\s+/g, ' ')
}

function buildMarkdownBrief(
  brief: BriefMetadata,
  items: ChecklistItem[],
  ambiguities: Ambiguity[],
  deliverables: string[],
  checkedDeliverables: Record<number, boolean>,
  approved: boolean,
): string {
  const statusText = approved ? 'Approved' : 'Draft — Pending Approval'
  const lines: string[] = [
    `# ${brief.project_title || 'Project Brief'}`,
    '',
    `**Approval Status:** ${statusText}`,
    '',
    '## Brief Summary',
    `- **Project Title:** ${brief.project_title || 'To be confirmed'}`,
    `- **Problem Statement:** ${brief.problem_statement || 'To be confirmed'}`,
    `- **Objectives:** ${brief.objectives || 'To be confirmed'}`,
    `- **Target Users:** ${brief.target_users || 'To be confirmed'}`,
    `- **Constraints:** ${brief.constraints || 'To be confirmed'}`,
    `- **Timeline:** ${brief.timeline || 'To be confirmed'}`,
    `- **Budget:** ${brief.budget || 'To be confirmed'}`,
    '',
    '## Requirements & Evidence',
  ]

  for (const item of items) {
    const verification = item.quote_verified
      ? 'Quote verified'
      : 'Unverified / Downgraded'
    lines.push(
      `- **${item.label}** — *${item.status}* | Priority: ${item.priority} | ${verification}`,
    )
    if (item.quote) {
      lines.push(`  - Quote: "${item.quote}"`)
    }
    if (item.question) {
      lines.push(`  - Question: ${item.question}`)
    }
  }

  if (ambiguities.length > 0) {
    lines.push('', '## Flagged Vague Terms')
    for (const amb of ambiguities) {
      lines.push(`- **"${amb.term}"**: ${amb.reason} *Clarify:* ${amb.clarification}`)
    }
  }

  const questions = items
    .filter((item) => item.question && item.question.trim())
    .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority])

  if (questions.length > 0) {
    lines.push('', '## Client Questions')
    for (const q of questions) {
      lines.push(`- [${q.priority}] **${q.label}:** ${q.question}`)
    }
  }

  if (deliverables.length > 0) {
    lines.push('', '## Confirmed Deliverables Checklist')
    deliverables.forEach((deliverable, idx) => {
      const mark = checkedDeliverables[idx] ? 'x' : ' '
      lines.push(`- [${mark}] ${deliverable}`)
    })
  }

  return lines.join('\n')
}

export default function App() {
  const [requestText, setRequestText] = useState('')
  const [originalRequest, setOriginalRequest] = useState<string | null>(null)
  const [brief, setBrief] = useState<BriefMetadata | null>(null)
  const [items, setItems] = useState<ChecklistItem[]>([])
  const [ambiguities, setAmbiguities] = useState<Ambiguity[]>([])
  const [deliverables, setDeliverables] = useState<string[]>([])
  const [checkedDeliverables, setCheckedDeliverables] = useState<
    Record<number, boolean>
  >({})
  const [approved, setApproved] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const isAnalyzed = originalRequest !== null && brief !== null

  const statusCounts = useMemo(() => {
    return items.reduce(
      (acc, item) => {
        acc[item.status] += 1
        return acc
      },
      { Confirmed: 0, Unclear: 0, Missing: 0 },
    )
  }, [items])

  const groupedQuestions = useMemo(() => {
    const withQuestions = items.filter(
      (item) => item.question && item.question.trim().length > 0,
    )
    return {
      High: withQuestions.filter((item) => item.priority === 'High'),
      Medium: withQuestions.filter((item) => item.priority === 'Medium'),
      Low: withQuestions.filter((item) => item.priority === 'Low'),
    }
  }, [items])

  const checkedCount = useMemo(
    () => deliverables.filter((_, idx) => checkedDeliverables[idx]).length,
    [deliverables, checkedDeliverables],
  )

  const handleLoadSample = () => {
    if (isAnalyzed) return
    setRequestText(DENTAL_CLINIC_SAMPLE)
    setError(null)
  }

  const handleNewRequest = () => {
    setRequestText('')
    setOriginalRequest(null)
    setBrief(null)
    setItems([])
    setAmbiguities([])
    setDeliverables([])
    setCheckedDeliverables({})
    setApproved(false)
    setError(null)
    setCopied(false)
  }

  const handleAnalyze = async () => {
    setError(null)
    if (!requestText.trim()) {
      setError('Please enter a client request before reviewing the brief.')
      return
    }
    if (requestText.length > MAX_REQUEST_CHARS) {
      setError(
        `Request text must not exceed ${MAX_REQUEST_CHARS.toLocaleString()} characters.`,
      )
      return
    }

    setIsLoading(true)
    try {
      const response = await fetch(`${API_BASE_URL}/api/analyze`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ request_text: requestText }),
      })

      if (!response.ok) {
        let message = `Server returned HTTP ${response.status}.`
        try {
          const data = (await response.json()) as { detail?: string }
          if (data?.detail) {
            message = data.detail
          }
        } catch {
          // Keep default HTTP status message
        }
        throw new Error(message)
      }

      const data = (await response.json()) as AnalyzeResponse
      setOriginalRequest(data.original_request)
      setRequestText(data.original_request)
      setBrief(data.brief)
      setItems(data.items)
      setAmbiguities(data.ambiguities)
      setDeliverables(data.deliverables_checklist)
      setCheckedDeliverables({})
      setApproved(false)
      setCopied(false)
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Could not reach the BriefReady backend.'
      setError(
        `Failed to analyze request: ${message} (API: ${API_BASE_URL})`,
      )
    } finally {
      setIsLoading(false)
    }
  }

  const handleBriefFieldChange = (key: keyof BriefMetadata, value: string) => {
    setBrief((prev) => (prev ? { ...prev, [key]: value } : prev))
    setApproved(false)
  }

  const handleItemChange = <K extends keyof ChecklistItem>(
    id: string,
    field: K,
    value: ChecklistItem[K],
  ) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== id) return item
        const updated: ChecklistItem = { ...item, [field]: value }
        if (field === 'quote' && originalRequest !== null) {
          const quoteStr = typeof value === 'string' ? value : ''
          const normalizedQuote = normalizeText(quoteStr)
          updated.quote_verified =
            normalizedQuote.length > 0 &&
            normalizeText(originalRequest).includes(normalizedQuote)
        }
        return updated
      }),
    )
    setApproved(false)
  }

  const handleToggleDeliverable = (index: number) => {
    setCheckedDeliverables((prev) => ({
      ...prev,
      [index]: !prev[index],
    }))
  }

  const handleCopyBrief = async () => {
    if (!brief) return
    const markdown = buildMarkdownBrief(
      brief,
      items,
      ambiguities,
      deliverables,
      checkedDeliverables,
      approved,
    )
    try {
      await navigator.clipboard.writeText(markdown)
    } catch {
      const temp = document.createElement('textarea')
      temp.value = markdown
      document.body.appendChild(temp)
      temp.select()
      document.execCommand('copy')
      document.body.removeChild(temp)
    }
    setCopied(true)
    window.setTimeout(() => setCopied(false), 2000)
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Header */}
      <header className="bg-[#0B1F3A] text-white border-b border-[#16345C] sticky top-0 z-10">
        <div className="max-w-[1600px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="h-9 w-9 rounded-lg bg-white/10 border border-white/20 flex items-center justify-center font-bold text-sm tracking-tight">
              BR
            </div>
            <div>
              <h1 className="text-lg font-semibold leading-tight tracking-tight">
                BriefReady
              </h1>
              <p className="text-xs text-slate-300 leading-tight">
                Turn raw client requests into structured, evidence-checked briefs
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {isAnalyzed && (
              <>
                <button
                  type="button"
                  onClick={() => setApproved((prev) => !prev)}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium border transition cursor-pointer ${
                    approved
                      ? 'bg-emerald-500 text-white border-emerald-400 hover:bg-emerald-600'
                      : 'bg-white/10 text-white border-white/25 hover:bg-white/20'
                  }`}
                >
                  {approved ? '✓ Brief Approved' : 'Approve Brief'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyBrief}
                  className="px-3 py-1.5 rounded-lg text-sm font-medium bg-white text-[#0B1F3A] hover:bg-slate-100 transition cursor-pointer"
                >
                  {copied ? 'Copied!' : 'Copy Brief'}
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {/* Banners */}
      {(error || isLoading) && (
        <div className="max-w-[1600px] w-full mx-auto px-4 sm:px-6 pt-4">
          {isLoading && (
            <div
              role="status"
              className="flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-[#0B1F3A]"
            >
              <span className="h-4 w-4 rounded-full border-2 border-[#0B1F3A] border-t-transparent animate-spin shrink-0" />
              <span>
                Analyzing request, verifying quotes, and flagging ambiguities...
              </span>
            </div>
          )}
          {error && (
            <div
              role="alert"
              className="flex items-start justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800"
            >
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setError(null)}
                className="text-rose-600 hover:text-rose-900 font-medium shrink-0 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}
        </div>
      )}

      {/* Split-Screen Workspace */}
      <main className="flex-1 max-w-[1600px] w-full mx-auto px-4 sm:px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Panel: Original Request */}
        <section className="lg:col-span-5 xl:col-span-4 bg-white rounded-xl border border-slate-200 shadow-sm lg:sticky lg:top-22 flex flex-col">
          <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                Original Request
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isAnalyzed
                  ? 'Locked as unmodified source evidence'
                  : 'Paste a raw client email, note, or message'}
              </p>
            </div>
            {isAnalyzed && (
              <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                Read-only
              </span>
            )}
          </div>

          <div className="p-5 flex flex-col gap-4">
            <textarea
              value={isAnalyzed ? originalRequest : requestText}
              onChange={(e) => setRequestText(e.target.value)}
              readOnly={isAnalyzed}
              placeholder="Paste the client's project request here..."
              rows={12}
              className={`w-full rounded-lg border px-3.5 py-3 text-sm leading-relaxed resize-y focus:outline-none transition ${
                isAnalyzed
                  ? 'bg-slate-50 border-slate-200 text-slate-700 cursor-default'
                  : 'bg-white border-slate-300 text-slate-900 focus:border-[#0B1F3A] focus:ring-2 focus:ring-[#0B1F3A]/15'
              }`}
            />

            <div className="flex items-center justify-between text-xs text-slate-500">
              <span>
                {(isAnalyzed ? originalRequest : requestText).length.toLocaleString()}{' '}
                / {MAX_REQUEST_CHARS.toLocaleString()} characters
              </span>
              {!isAnalyzed && (
                <button
                  type="button"
                  onClick={handleLoadSample}
                  className="font-medium text-[#0B1F3A] hover:underline cursor-pointer"
                >
                  Load Dental Clinic Sample
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-2.5 pt-1">
              {!isAnalyzed ? (
                <button
                  type="button"
                  onClick={handleAnalyze}
                  disabled={isLoading}
                  className="flex-1 px-4 py-2.5 rounded-lg bg-[#0B1F3A] text-white text-sm font-medium hover:bg-[#143059] disabled:opacity-60 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  {isLoading ? 'Reviewing...' : 'Review Brief'}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={handleNewRequest}
                  className="flex-1 px-4 py-2.5 rounded-lg border border-[#0B1F3A] text-[#0B1F3A] bg-white text-sm font-medium hover:bg-slate-50 transition cursor-pointer"
                >
                  New Request
                </button>
              )}
            </div>

            <div className="text-[11px] text-slate-400 pt-1 border-t border-slate-100">
              API endpoint: <code className="text-slate-500">{API_BASE_URL}</code>
            </div>
          </div>
        </section>

        {/* Right Panel: Structured Brief */}
        <section className="lg:col-span-7 xl:col-span-8 flex flex-col gap-6">
          {!isAnalyzed ? (
            <div className="bg-white rounded-xl border border-dashed border-slate-300 p-12 text-center">
              <div className="mx-auto mb-3 h-12 w-12 rounded-full bg-slate-100 text-[#0B1F3A] flex items-center justify-center font-semibold">
                BR
              </div>
              <h2 className="text-lg font-semibold text-[#0B1F3A]">
                Ready to review a client request
              </h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto mt-1.5">
                Paste a raw project request on the left—or click{' '}
                <strong className="text-slate-700">
                  Load Dental Clinic Sample
                </strong>
                —then click{' '}
                <strong className="text-slate-700">Review Brief</strong> to
                extract metadata, verify quotes, and flag ambiguities.
              </p>
            </div>
          ) : (
            <>
              {/* Approval + Summary Bar */}
              <div
                className={`rounded-xl border px-5 py-4 flex flex-wrap items-center justify-between gap-4 ${
                  approved
                    ? 'bg-emerald-50 border-emerald-200'
                    : 'bg-white border-slate-200 shadow-sm'
                }`}
              >
                <div className="flex flex-wrap items-center gap-2.5 text-xs font-medium">
                  <span className="px-2.5 py-1 rounded-full bg-emerald-50 text-emerald-800 border border-emerald-200">
                    {statusCounts.Confirmed} Confirmed
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                    {statusCounts.Unclear} Unclear
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-rose-50 text-rose-800 border border-rose-200">
                    {statusCounts.Missing} Missing
                  </span>
                  <span className="px-2.5 py-1 rounded-full bg-slate-100 text-slate-700 border border-slate-200">
                    {ambiguities.length} Vague Terms
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span
                    className={`text-xs font-semibold ${
                      approved ? 'text-emerald-800' : 'text-slate-500'
                    }`}
                  >
                    {approved ? 'Approved for kickoff' : 'Draft — not approved'}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={approved}
                    onClick={() => setApproved((prev) => !prev)}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition cursor-pointer ${
                      approved ? 'bg-emerald-600' : 'bg-slate-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition ${
                        approved ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Editable Brief Metadata */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                    Structured Brief Metadata
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Edit any field directly before approving or copying the brief
                  </p>
                </div>
                <div className="p-5 grid grid-cols-1 md:grid-cols-2 gap-4">
                  {BRIEF_FIELDS.map(({ key, label, multiline, fullWidth }) => (
                    <div
                      key={key}
                      className={multiline || fullWidth ? 'md:col-span-2' : undefined}
                    >
                      <label
                        htmlFor={`brief-${key}`}
                        className="block text-xs font-semibold text-slate-700 mb-1.5"
                      >
                        {label}
                      </label>
                      {multiline ? (
                        <textarea
                          id={`brief-${key}`}
                          rows={2}
                          value={brief[key]}
                          onChange={(e) =>
                            handleBriefFieldChange(key, e.target.value)
                          }
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#0B1F3A] focus:ring-2 focus:ring-[#0B1F3A]/15"
                        />
                      ) : (
                        <input
                          id={`brief-${key}`}
                          type="text"
                          value={brief[key]}
                          onChange={(e) =>
                            handleBriefFieldChange(key, e.target.value)
                          }
                          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-[#0B1F3A] focus:ring-2 focus:ring-[#0B1F3A]/15"
                        />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              {/* Brief Items with Evidence & Inline Editing */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                    Brief Items & Quote Verification
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Every item is inline-editable and checked against the original
                    request text
                  </p>
                </div>
                <div className="divide-y divide-slate-200">
                  {items.map((item) => (
                    <div key={item.id} className="p-5 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span
                            className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${STATUS_BADGE_STYLES[item.status]}`}
                          >
                            {item.status}
                          </span>
                          <span
                            className={`text-xs font-medium px-2.5 py-0.5 rounded-full border ${
                              item.quote_verified
                                ? 'bg-sky-50 text-sky-800 border-sky-200'
                                : 'bg-slate-100 text-slate-700 border-slate-300'
                            }`}
                          >
                            {item.quote_verified
                              ? 'Quote verified'
                              : 'Unverified / Downgraded'}
                          </span>
                        </div>

                        <div className="flex items-center gap-2">
                          <select
                            aria-label={`${item.label} status`}
                            value={item.status}
                            onChange={(e) =>
                              handleItemChange(
                                item.id,
                                'status',
                                e.target.value as ItemStatus,
                              )
                            }
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:outline-none focus:border-[#0B1F3A]"
                          >
                            <option value="Confirmed">Confirmed</option>
                            <option value="Unclear">Unclear</option>
                            <option value="Missing">Missing</option>
                          </select>
                          <select
                            aria-label={`${item.label} priority`}
                            value={item.priority}
                            onChange={(e) =>
                              handleItemChange(
                                item.id,
                                'priority',
                                e.target.value as Priority,
                              )
                            }
                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:outline-none focus:border-[#0B1F3A]"
                          >
                            <option value="High">High</option>
                            <option value="Medium">Medium</option>
                            <option value="Low">Low</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                            Label
                          </label>
                          <input
                            type="text"
                            value={item.label}
                            onChange={(e) =>
                              handleItemChange(item.id, 'label', e.target.value)
                            }
                            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-medium text-[#0B1F3A] focus:outline-none focus:border-[#0B1F3A] focus:ring-2 focus:ring-[#0B1F3A]/15"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                            Supporting Quote (verbatim from request)
                          </label>
                          <input
                            type="text"
                            value={item.quote ?? ''}
                            placeholder="No verbatim quote attached"
                            onChange={(e) =>
                              handleItemChange(
                                item.id,
                                'quote',
                                e.target.value === '' ? null : e.target.value,
                              )
                            }
                            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 focus:outline-none focus:border-[#0B1F3A] focus:ring-2 focus:ring-[#0B1F3A]/15"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                            Follow-up Question
                          </label>
                          <input
                            type="text"
                            value={item.question ?? ''}
                            placeholder="No follow-up question needed"
                            onChange={(e) =>
                              handleItemChange(
                                item.id,
                                'question',
                                e.target.value === '' ? null : e.target.value,
                              )
                            }
                            className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-700 focus:outline-none focus:border-[#0B1F3A] focus:ring-2 focus:ring-[#0B1F3A]/15"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Flagged Vague Terms */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                    Flagged Vague Terms ({ambiguities.length})
                  </h2>
                </div>
                <div className="p-5">
                  {ambiguities.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No vague terms were flagged in this request.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {ambiguities.map((amb, idx) => (
                        <div
                          key={`${amb.term}-${idx}`}
                          className="rounded-lg border border-amber-200 bg-amber-50/60 p-3.5 space-y-1.5"
                        >
                          <span className="inline-block text-xs font-semibold px-2 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-200">
                            “{amb.term}”
                          </span>
                          <p className="text-xs text-slate-700">{amb.reason}</p>
                          <p className="text-xs text-[#0B1F3A] font-medium">
                            Ask: {amb.clarification}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Client Questions by Priority */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="px-5 py-4 border-b border-slate-200">
                  <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                    Client Questions by Priority
                  </h2>
                </div>
                <div className="p-5 space-y-4">
                  {(['High', 'Medium', 'Low'] as Priority[]).map((priority) => {
                    const list = groupedQuestions[priority]
                    if (list.length === 0) return null
                    return (
                      <div key={priority} className="space-y-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-xs font-semibold px-2.5 py-0.5 rounded-full border ${PRIORITY_BADGE_STYLES[priority]}`}
                          >
                            {priority} Priority
                          </span>
                          <span className="text-xs text-slate-500">
                            {list.length} question{list.length === 1 ? '' : 's'}
                          </span>
                        </div>
                        <ul className="space-y-2">
                          {list.map((item) => (
                            <li
                              key={item.id}
                              className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm"
                            >
                              <span className="font-semibold text-[#0B1F3A]">
                                {item.label}:
                              </span>{' '}
                              <span className="text-slate-700">
                                {item.question}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  })}
                  {groupedQuestions.High.length === 0 &&
                    groupedQuestions.Medium.length === 0 &&
                    groupedQuestions.Low.length === 0 && (
                      <p className="text-sm text-slate-500">
                        No open client questions remaining.
                      </p>
                    )}
                </div>
              </div>

              {/* Confirmed Deliverables Checklist */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm">
                <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                  <h2 className="text-sm font-semibold text-[#0B1F3A] uppercase tracking-wider">
                    Confirmed Deliverables Checklist
                  </h2>
                  <span className="text-xs font-medium text-slate-500">
                    {checkedCount} / {deliverables.length} checked
                  </span>
                </div>
                <div className="p-5">
                  {deliverables.length === 0 ? (
                    <p className="text-sm text-slate-500">
                      No deliverables generated.
                    </p>
                  ) : (
                    <ul className="space-y-2.5">
                      {deliverables.map((deliverable, idx) => {
                        const checked = Boolean(checkedDeliverables[idx])
                        return (
                          <li key={idx}>
                            <label className="flex items-start gap-3 rounded-lg border border-slate-200 px-3.5 py-2.5 hover:bg-slate-50 cursor-pointer transition">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={() => handleToggleDeliverable(idx)}
                                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-[#0B1F3A] accent-[#0B1F3A]"
                              />
                              <span
                                className={`text-sm ${
                                  checked
                                    ? 'line-through text-slate-400'
                                    : 'text-slate-800'
                                }`}
                              >
                                {deliverable}
                              </span>
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                  )}
                </div>
              </div>

              {/* Bottom Action Bar */}
              <div className="flex flex-wrap items-center justify-end gap-3 pb-4">
                <button
                  type="button"
                  onClick={() => setApproved((prev) => !prev)}
                  className={`px-4 py-2.5 rounded-lg text-sm font-medium border transition cursor-pointer ${
                    approved
                      ? 'bg-emerald-600 text-white border-emerald-600 hover:bg-emerald-700'
                      : 'bg-white text-[#0B1F3A] border-[#0B1F3A] hover:bg-slate-50'
                  }`}
                >
                  {approved ? '✓ Brief Approved' : 'Approve Brief'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyBrief}
                  className="px-4 py-2.5 rounded-lg text-sm font-medium bg-[#0B1F3A] text-white hover:bg-[#143059] transition cursor-pointer"
                >
                  {copied ? 'Copied!' : 'Copy Brief'}
                </button>
              </div>
            </>
          )}
        </section>
      </main>
    </div>
  )
}
