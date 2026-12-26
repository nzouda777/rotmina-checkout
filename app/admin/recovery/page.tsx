'use client'

import { useCallback, useEffect, useState } from 'react'
import { AlertCircle, CheckCircle2, ExternalLink, LifeBuoy, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { useAdmin } from '@/lib/admin-context'
import { useAdminLanguage } from '@/lib/admin-language-context'
import type { RecoveryResult, RecoveryRow, StepStatus } from '@/lib/order-recovery'

type Tab = 'incomplete' | 'unconfirmed'

function Step({ label, status }: { label: string; status: StepStatus }) {
  const done = status === 'done'
  return (
    <span className={`inline-flex items-center gap-1 text-xs px-2 py-0.5 rounded-full border ${
      done ? 'text-green-700 bg-green-50 border-green-200' : 'text-red-700 bg-red-50 border-red-200'
    }`}>
      {done ? <CheckCircle2 className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />}
      {label}
    </span>
  )
}

export default function RecoveryPage() {
  const { apiFetch } = useAdmin()
  const { t, lang } = useAdminLanguage()
  const locale = lang === 'he' ? 'he-IL' : 'en-GB'

  const [tab, setTab] = useState<Tab>('incomplete')
  const [lists, setLists] = useState<Record<Tab, RecoveryRow[]>>({ incomplete: [], unconfirmed: [] })
  const [isLoading, setIsLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const [ref, setRef] = useState('')
  const [runningId, setRunningId] = useState<string | null>(null)
  const [message, setMessage] = useState<{ ok: boolean; lines: string[] } | null>(null)

  const load = useCallback(async () => {
    setIsLoading(true)
    setLoadError('')
    try {
      const res = await apiFetch('/api/admin/recovery')
      const data = await res.json()
      if (!res.ok) { setLoadError(data.error || t('recovery.loadFailed')); return }
      setLists({ incomplete: data.incomplete, unconfirmed: data.unconfirmed })
    } catch {
      setLoadError(t('recovery.networkError'))
    } finally {
      setIsLoading(false)
    }
  }, [apiFetch, t])

  useEffect(() => { load() }, [load])

  const open = (id: string | null) => { setOpenId(id); setRef('') }

  const run = async (row: RecoveryRow) => {
    setRunningId(row.id)
    setMessage(null)
    const who = row.customerName || row.email
    try {
      const res = await apiFetch('/api/admin/recovery', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: row.id, ...(row.confirmed ? {} : { transactionRef: ref.trim() }) }),
      })
      const data = await res.json()
      if (!res.ok) {
        setMessage({ ok: false, lines: [`${who}: ${data.error || t('recovery.failed')}`] })
        return
      }
      const result = data as RecoveryResult
      setMessage({
        ok: result.success && result.warnings.length === 0,
        lines: [
          result.success
            ? t('recovery.success', { name: who, order: result.orderName || '' })
            : t('recovery.partial', { name: who }),
          ...result.errors.map(e => `${t(`recovery.step_${e.step}`)}: ${e.message}`),
          ...result.warnings,
        ],
      })
      open(null)
    } catch {
      setMessage({ ok: false, lines: [`${who}: ${t('recovery.interrupted')}`] })
    } finally {
      setRunningId(null)
      load()
    }
  }

  const money = (row: RecoveryRow) =>
    new Intl.NumberFormat(locale, { style: 'currency', currency: row.currency }).format(row.amount)
  const rows = lists[tab]

  return (
    <div className="p-6 max-w-5xl mx-auto space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-xl bg-black flex items-center justify-center flex-shrink-0">
            <LifeBuoy className="h-4 w-4 text-white" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-gray-900">{t('recovery.title')}</h1>
            <p className="text-xs text-gray-500">{t('recovery.subtitle')}</p>
          </div>
        </div>
        <button
          onClick={load} disabled={isLoading}
          className="flex items-center gap-1.5 text-sm text-gray-500 hover:text-gray-800 disabled:opacity-40"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          {t('recovery.refresh')}
        </button>
      </div>

      <div className="flex gap-1 bg-white border border-gray-200 rounded-xl p-1 w-fit max-w-full overflow-x-auto">
        {(['incomplete', 'unconfirmed'] as Tab[]).map(key => (
          <button
            key={key}
            onClick={() => { setTab(key); open(null) }}
            className={`px-3 py-1.5 rounded-lg text-sm whitespace-nowrap ${
              tab === key ? 'bg-gray-900 text-white' : 'text-gray-500 hover:bg-gray-100'
            }`}
          >
            {t(`recovery.tab_${key}`)} ({lists[key].length})
          </button>
        ))}
      </div>
      <p className="text-sm text-gray-600">{t(`recovery.help_${tab}`)}</p>

      {loadError && (
        <div className="flex items-center gap-2 p-4 bg-red-50 border border-red-100 rounded-xl text-sm text-red-700">
          <AlertCircle className="h-4 w-4 flex-shrink-0" />{loadError}
        </div>
      )}
      {message && (
        <div role="status" className={`p-4 rounded-xl border text-sm ${
          message.ok ? 'bg-green-50 border-green-200 text-green-800' : 'bg-amber-50 border-amber-200 text-amber-900'
        }`}>
          {message.lines.map((line, i) => <p key={i} className="break-words">{line}</p>)}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-gray-200 divide-y divide-gray-100">
        {isLoading && rows.length === 0 && (
          <div className="py-10"><Loader2 className="h-5 w-5 animate-spin text-gray-300 mx-auto" /></div>
        )}
        {!isLoading && !loadError && rows.length === 0 && (
          <p className="py-10 text-center text-sm text-gray-400">{t(`recovery.empty_${tab}`)}</p>
        )}
        {rows.map(row => {
          const todo = [
            row.order !== 'done' && t('recovery.do_order'),
            row.emailStatus !== 'done' && t('recovery.do_email', { email: row.email }),
            row.receipt !== 'done' && t('recovery.do_receipt', { amount: money(row) }),
          ].filter(Boolean) as string[]
          const running = runningId === row.id
          return (
            <div key={row.id} className="p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium text-gray-900">
                    {row.customerName || '—'} · {money(row)}
                  </p>
                  <p className="text-xs text-gray-500 break-words">
                    {new Date(row.createdAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })}
                    {' · '}{row.email}{row.phone && <> · <bdi dir="ltr">{row.phone}</bdi></>}
                  </p>
                  <p className="text-xs text-gray-500">{row.items.join(', ')}</p>
                  {row.transactionRef && (
                    <p className="text-xs text-gray-500">{t('recovery.ref')}: <bdi className="font-mono">{row.transactionRef}</bdi></p>
                  )}
                </div>
                {openId !== row.id && (
                  <button
                    onClick={() => open(row.id)} disabled={runningId !== null}
                    className="text-sm px-4 py-2 rounded-lg bg-black text-white hover:bg-gray-900 disabled:opacity-40"
                  >
                    {t(row.confirmed ? 'recovery.recover' : 'recovery.confirmPaid')}
                  </button>
                )}
              </div>

              {row.confirmed && (
                <div className="flex flex-wrap items-center gap-2">
                  <Step label={t('recovery.step_order')} status={row.order} />
                  <Step label={t('recovery.step_email')} status={row.emailStatus} />
                  <Step label={t('recovery.step_receipt')} status={row.receipt} />
                  {row.orderId && (
                    <a
                      href={`https://${row.shop}/admin/orders/${row.orderId}`} target="_blank" rel="noreferrer"
                      className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-700"
                    >
                      {t('recovery.viewOrder')} <ExternalLink className="h-3 w-3" />
                    </a>
                  )}
                </div>
              )}
              {row.receiptError && <p className="text-xs text-red-600 break-words">{row.receiptError}</p>}

              {openId === row.id && (
                <form
                  onSubmit={e => { e.preventDefault(); run(row) }}
                  className="bg-gray-50 border border-gray-200 rounded-xl p-4 space-y-3 text-sm text-gray-700"
                >
                  {!row.confirmed && (
                    <label className="block space-y-1">
                      <span>{t('recovery.refLabel', { amount: money(row) })}</span>
                      <input
                        value={ref} onChange={e => setRef(e.target.value)} required autoFocus dir="ltr"
                        pattern="[A-Za-z0-9\-]{4,40}" disabled={running}
                        className="block w-full max-w-xs px-3 py-2 rounded-lg border border-gray-300 bg-white font-mono"
                      />
                    </label>
                  )}
                  <div>
                    <p className="font-medium text-gray-900">{t('recovery.willDo')}</p>
                    <ul className="list-disc ps-5 mt-1">{todo.map(line => <li key={line} className="break-words">{line}</li>)}</ul>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="submit" disabled={running}
                      className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-black text-white hover:bg-gray-900 disabled:opacity-60"
                    >
                      {running && <Loader2 className="h-4 w-4 animate-spin" />}
                      {t(running ? 'recovery.running' : 'recovery.confirm')}
                    </button>
                    <button
                      type="button" onClick={() => open(null)} disabled={running}
                      className="px-4 py-2 rounded-lg text-gray-600 hover:bg-gray-100 disabled:opacity-40"
                    >
                      {t('recovery.cancel')}
                    </button>
                  </div>
                </form>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
