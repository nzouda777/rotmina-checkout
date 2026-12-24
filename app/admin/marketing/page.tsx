'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, ChevronDown, Clock, Loader2, RefreshCw, XCircle } from 'lucide-react'
import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { useAdmin } from '@/lib/admin-context'
import { useAdminLanguage } from '@/lib/admin-language-context'
import type { Dimension, MarketingResponse, Revenue, TrafficFilter } from '@/lib/marketing/report'

const PERIODS = ['7', '30', '90', 'all'] as const
type Period = (typeof PERIODS)[number]

const DIMENSION_TABS: Dimension[] = ['source', 'campaign', 'ad', 'medium', 'landing']
const KNOWN_SOURCES = ['meta', 'google', 'direct', 'unknown']

// Chart series colors (colorblind-validated pair).
const CHECKOUTS_COLOR = '#257de0'
const ORDERS_COLOR = '#f47230'

const FIELD_LABELS: Record<string, string> = {
  fbc: 'Click ID (fbc)',
  fbp: 'Browser ID (fbp)',
  em: 'Email',
  ph: 'Phone',
  fn: 'First name',
  ln: 'Last name',
  ct: 'City',
  zp: 'Postal code',
  country: 'Country',
  external_id: 'External ID',
  client_ip_address: 'IP',
  client_user_agent: 'User agent',
}

const CARD = 'bg-white rounded-2xl border border-gray-200 shadow-sm'
const TH = 'px-4 py-2.5 text-start text-xs font-medium text-gray-500 whitespace-nowrap'
const TD = 'px-4 py-3 text-sm text-gray-700'

// Unicode isolates keep amounts and dates readable inside Hebrew text.
const ltr = (text: string) => `\u2066${text}\u2069`

function fmtMoney(amount: number, currency: string): string {
  return ltr(new Intl.NumberFormat('en-IL', { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount))
}

function fmtRevenue(revenue: Revenue): string {
  const parts = Object.entries(revenue).sort((a, b) => b[1] - a[1]).map(([c, v]) => fmtMoney(v, c))
  return parts.length ? parts.join(' + ') : '—'
}

function fmtDate(iso: string): string {
  return ltr(new Date(iso).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))
}

function fmtDay(day: string): string {
  return new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' })
}

export default function MarketingPage() {
  const { apiFetch } = useAdmin()
  const { t } = useAdminLanguage()
  const [period, setPeriod] = useState<Period>('30')
  const [traffic, setTraffic] = useState<TrafficFilter>('all')
  const [data, setData] = useState<MarketingResponse | null>(null)
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(false)
  const [dimension, setDimension] = useState<Dimension>('source')
  const [openJourney, setOpenJourney] = useState<string | null>(null)
  const requestId = useRef(0)

  const load = useCallback(async () => {
    const id = ++requestId.current
    setIsLoading(true)
    setError(false)
    try {
      const res = await apiFetch(`/api/admin/marketing?period=${period}&traffic=${traffic}`)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = (await res.json()) as MarketingResponse
      // Ignore an answer for a period the user has already left.
      if (id === requestId.current) setData(body)
    } catch {
      if (id === requestId.current) setError(true)
    } finally {
      if (id === requestId.current) setIsLoading(false)
    }
  }, [apiFetch, period, traffic])

  useEffect(() => { load() }, [load])

  const sourceLabel = (key: string) => (KNOWN_SOURCES.includes(key) ? t(`marketing.src_${key}`) : key)
  const rowLabel = (key: string) =>
    dimension === 'source' ? sourceLabel(key) : key === 'none' ? t('marketing.none') : key

  return (
    <div className="px-4 sm:px-6 py-8 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">{t('marketing.title')}</h1>
          <p className="text-sm text-gray-500 mt-0.5">{t('marketing.subtitle')}</p>
        </div>
        <button
          onClick={load}
          disabled={isLoading}
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg text-sm text-gray-600 hover:bg-gray-100 border border-gray-200 disabled:opacity-60"
        >
          <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
          {t('marketing.refresh')}
        </button>
      </div>

      <Tabs options={PERIODS.map((p) => ({ value: p, label: t(`marketing.period${p}`) }))} value={period} onChange={setPeriod} />

      {error && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {t('marketing.failedToLoad')}
          <button onClick={load} className="font-medium underline">{t('marketing.retry')}</button>
        </div>
      )}

      {!data && isLoading && (
        <div className="flex items-center justify-center min-h-96"><Loader2 className="h-6 w-6 animate-spin text-gray-400" /></div>
      )}

      {data && (
        <div className={`space-y-6 transition-opacity ${isLoading || error ? 'opacity-50' : ''}`}>
          {data.alerts.map((alert) => (
            <div key={alert} className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
              {t(`marketing.alert_${alert}`)}
            </div>
          ))}

          {/* Traffic type: scopes everything below */}
          <section>
            <h2 className="text-sm font-medium text-gray-900 mb-3">{t('marketing.trafficTitle')}</h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <TrafficCard
                label={t('marketing.traffic_all')}
                checkouts={data.traffic.reduce((n, x) => (x.type === 'test' ? n : n + x.checkouts), 0)}
                detail={t('marketing.ordersCount', { n: data.traffic.reduce((n, x) => (x.type === 'test' ? n : n + x.orders), 0) })}
                active={traffic === 'all'}
                onClick={() => setTraffic('all')}
              />
              {data.traffic.map((x) => (
                <TrafficCard
                  key={x.type}
                  label={t(`marketing.traffic_${x.type}`)}
                  checkouts={x.checkouts}
                  detail={`${t('marketing.ordersCount', { n: x.orders })} · ${x.conversion}%`}
                  active={traffic === x.type}
                  onClick={() => setTraffic(x.type)}
                />
              ))}
            </div>
            <p className="text-xs text-gray-500 mt-3">{t('marketing.trafficNote')}</p>
          </section>

          {/* Key figures */}
          <div className="grid grid-cols-2 xl:grid-cols-3 gap-4">
            <Stat label={t('marketing.checkouts')} value={data.totals.checkouts} />
            <Stat
              label={t('marketing.details')}
              value={data.totals.details}
              detail={t('marketing.ofCheckouts', { p: data.totals.checkouts ? Math.round((data.totals.details / data.totals.checkouts) * 1000) / 10 : 0 })}
            />
            <Stat label={t('marketing.orders')} value={data.totals.orders} detail={t('marketing.ofCheckouts', { p: data.totals.conversion })} />
            <Stat label={t('marketing.revenue')} value={fmtRevenue(data.totals.revenue)} />
            <Stat label={t('marketing.metaOrders')} value={data.totals.metaOrders} detail={fmtRevenue(data.totals.metaRevenue)} />
            <Stat
              label={t('marketing.fbcRate')}
              value={data.totals.captured ? `${data.totals.fbcRate}%` : '—'}
              detail={t('marketing.fbcDetail', { n: data.totals.withFbc, total: data.totals.captured })}
            />
          </div>
          <p className="text-xs text-gray-500">
            {t('marketing.cohortNote')}
            {data.truncated && ` ${t('marketing.truncated')}`}
          </p>

          {/* Trend */}
          <section className={`${CARD} p-5`}>
            <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
              <h2 className="text-sm font-medium text-gray-900">{t('marketing.trend')}</h2>
              <div className="flex gap-4 text-xs text-gray-600">
                <LegendItem color={CHECKOUTS_COLOR} label={t('marketing.checkouts')} />
                <LegendItem color={ORDERS_COLOR} label={t('marketing.orders')} />
              </div>
            </div>
            <div className="h-56" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={data.daily} margin={{ top: 4, right: 8, bottom: 0, left: -24 }}>
                  <CartesianGrid vertical={false} stroke="#eeeeee" />
                  <XAxis dataKey="day" tickFormatter={fmtDay} tick={{ fontSize: 11, fill: '#666666' }} tickLine={false} axisLine={{ stroke: '#dddddd' }} minTickGap={32} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#666666' }} tickLine={false} axisLine={false} />
                  <Tooltip
                    cursor={{ stroke: '#999999', strokeWidth: 1 }}
                    content={({ active, payload, label }) =>
                      active && payload?.length ? (
                        <div className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-xs shadow-md">
                          <p className="text-gray-500 mb-1">{fmtDay(String(label))}</p>
                          {payload.map((p) => (
                            <p key={String(p.dataKey)} className="flex items-center gap-2">
                              <span className="h-0.5 w-3" style={{ background: p.color }} />
                              <strong className="text-gray-900">{p.value}</strong>
                              <span className="text-gray-500">{p.name}</span>
                            </p>
                          ))}
                        </div>
                      ) : null
                    }
                  />
                  <Line type="linear" dataKey="checkouts" name={t('marketing.checkouts')} stroke={CHECKOUTS_COLOR} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#ffffff', strokeWidth: 2 }} isAnimationActive={false} />
                  <Line type="linear" dataKey="orders" name={t('marketing.orders')} stroke={ORDERS_COLOR} strokeWidth={2} dot={false} activeDot={{ r: 4, stroke: '#ffffff', strokeWidth: 2 }} isAnimationActive={false} />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          {/* Attribution */}
          <section className={`${CARD} overflow-hidden`}>
            <div className="px-5 py-4 border-b border-gray-100 space-y-3">
              <h2 className="text-sm font-medium text-gray-900">{t('marketing.attribution')}</h2>
              <Tabs options={DIMENSION_TABS.map((d) => ({ value: d, label: t(`marketing.dim_${d}`) }))} value={dimension} onChange={setDimension} />
              <p className="text-xs text-gray-500">{t('marketing.attributionNote')}</p>
            </div>
            {data.breakdowns[dimension].length === 0 ? (
              <Empty text={t('marketing.noData')} />
            ) : (
              <div className="overflow-auto max-h-[28rem]">
                <table className="w-full">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className={TH}>{t(`marketing.dim_${dimension}`)}</th>
                      <th className={TH}>{t('marketing.checkouts')}</th>
                      <th className={TH}>{t('marketing.details')}</th>
                      <th className={TH}>{t('marketing.orders')}</th>
                      <th className={TH}>{t('marketing.conversion')}</th>
                      <th className={TH}>{t('marketing.revenue')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.breakdowns[dimension].map((row) => (
                      <tr key={row.key}>
                        <td className={`${TD} font-medium text-gray-900 max-w-xs break-words`}><bdi>{rowLabel(row.key)}</bdi></td>
                        <td className={`${TD} tabular-nums`}>{row.checkouts}</td>
                        <td className={`${TD} tabular-nums`}>{row.details}</td>
                        <td className={`${TD} tabular-nums`}>{row.orders}</td>
                        <td className={`${TD} tabular-nums`}>{row.conversion}%</td>
                        <td className={`${TD} tabular-nums whitespace-nowrap`}><bdi>{fmtRevenue(row.revenue)}</bdi></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Meta */}
          <div className="grid lg:grid-cols-3 gap-6">
            <section className={`${CARD} p-5`}>
              <h2 className="text-sm font-medium text-gray-900 mb-4">{t('marketing.metaTitle')}</h2>
              <dl className="space-y-3 text-sm">
                <Row label={t('marketing.pixel')} value={<bdi>{data.config.pixelId ?? t('marketing.missing')}</bdi>} />
                <Row label={t('marketing.token')} value={t(data.config.tokenSet ? 'marketing.set' : 'marketing.missing')} />
                <Row label="Graph API" value={data.config.graphVersion ?? '—'} />
                <Row label={t('marketing.mode')} value={data.config.graphVersion ? t(data.config.testMode ? 'marketing.test' : 'marketing.live') : '—'} />
              </dl>
            </section>

            <section className={`${CARD} p-5 lg:col-span-2`}>
              <h2 className="text-sm font-medium text-gray-900">{t('marketing.serverEvents')}</h2>
              <p className="text-xs text-gray-500 mt-1 mb-4">{t('marketing.serverNote')}</p>
              <div className="grid sm:grid-cols-2 gap-6">
                {data.events.map((event) => (
                  <div key={event.name}>
                    <p className="text-sm font-medium text-gray-900"><bdi>{event.name}</bdi></p>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 mt-1 mb-4">
                      <EventStatus status="sent" label={`${event.sent} ${t('marketing.sent')}`} />
                      <EventStatus status="failed" label={`${event.failed} ${t('marketing.failed')}`} />
                      {event.pending > 0 && <EventStatus status="pending" label={`${event.pending} ${t('marketing.pending')}`} />}
                    </div>
                    <p className="text-xs text-gray-500 mb-2">
                      {t('marketing.coverage')}
                      {event.measured > 0 && ` · ${t('marketing.coverageOf', { n: event.measured })}`}
                    </p>
                    {event.measured === 0 ? (
                      <p className="text-xs text-gray-500">{t('marketing.coverageNone')}</p>
                    ) : (
                      <ul className="space-y-1.5">
                        {Object.entries(event.coverage).map(([field, pct]) => (
                          <li key={field} className="flex items-center gap-2 text-xs text-gray-600">
                            <span className="w-28 flex-shrink-0" dir="ltr">{FIELD_LABELS[field] ?? field}</span>
                            <span className="flex-1 h-1.5 rounded bg-gray-100 overflow-hidden">
                              <span className="block h-full rounded" style={{ width: `${pct}%`, background: CHECKOUTS_COLOR }} />
                            </span>
                            <span className="w-12 text-end tabular-nums text-gray-900">{pct}%</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </div>

          {/* Latest events */}
          <section className={`${CARD} overflow-hidden`}>
            <h2 className="px-5 py-4 border-b border-gray-100 text-sm font-medium text-gray-900">{t('marketing.recentEvents')}</h2>
            {data.recentEvents.length === 0 ? (
              <Empty text={t('marketing.noEvents')} />
            ) : (
              <div className="overflow-auto max-h-96">
                <table className="w-full">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className={TH}>{t('marketing.date')}</th>
                      <th className={TH}>{t('marketing.event')}</th>
                      <th className={TH}>{t('marketing.status')}</th>
                      <th className={TH}>{t('marketing.fields')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.recentEvents.map((e) => (
                      <tr key={e.event_id}>
                        <td className={`${TD} whitespace-nowrap`}>{fmtDate(e.claimed_at)}</td>
                        <td className={TD}>
                          <bdi>{e.event_name}</bdi>
                          {e.test_mode && <span className="ms-2 rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 text-xs text-amber-900">{t('marketing.test')}</span>}
                        </td>
                        <td className={TD}><EventStatus status={e.status} label={t(`marketing.${e.status}`)} /></td>
                        <td className={`${TD} text-xs break-words max-w-md`} dir="ltr">{e.last_error ?? e.user_data_keys?.join(', ') ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Journeys */}
          <section className={`${CARD} overflow-hidden`}>
            <h2 className="px-5 py-4 border-b border-gray-100 text-sm font-medium text-gray-900">{t('marketing.journeys')}</h2>
            {data.journeys.length === 0 ? (
              <Empty text={t('marketing.noData')} />
            ) : (
              <div className="overflow-auto max-h-[32rem]">
                <table className="w-full">
                  <thead className="bg-gray-50 sticky top-0">
                    <tr>
                      <th className={TH}>{t('marketing.date')}</th>
                      <th className={TH}>{t('marketing.customer')}</th>
                      <th className={TH}>{t('marketing.trafficTitle')}</th>
                      <th className={TH}>{t('marketing.dim_source')}</th>
                      <th className={TH}>{t('marketing.dim_campaign')}</th>
                      <th className={TH}>{t('marketing.stage')}</th>
                      <th className={TH}>{t('marketing.value')}</th>
                      <th className={TH}><span className="sr-only">{t('marketing.fields')}</span></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {data.journeys.map((j) => {
                      const open = openJourney === j.id
                      return (
                        <Fragment key={j.id}>
                          <tr>
                            <td className={`${TD} whitespace-nowrap`}>{fmtDate(j.createdAt)}</td>
                            <td className={TD}><bdi>{j.name || t('marketing.visitor')}</bdi></td>
                            <td className={TD}>{t(`marketing.traffic_${j.traffic}`)}</td>
                            <td className={TD}><bdi>{sourceLabel(j.source)}</bdi></td>
                            <td className={`${TD} max-w-xs break-words`}><bdi>{j.campaign ?? '—'}</bdi></td>
                            <td className={TD}>
                              <span className={`inline-block rounded-full border px-2 py-0.5 text-xs whitespace-nowrap ${j.stage === 'paid' ? 'border-green-100 bg-green-50 text-green-700' : 'border-gray-200 bg-gray-50 text-gray-600'}`}>
                                {t(`marketing.stage_${j.stage}`)}
                              </span>
                            </td>
                            <td className={`${TD} whitespace-nowrap tabular-nums`}>{fmtMoney(j.value, j.currency)}</td>
                            <td className={TD}>
                              <button
                                onClick={() => setOpenJourney(open ? null : j.id)}
                                aria-expanded={open}
                                aria-label={t('marketing.attribution')}
                                className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100"
                              >
                                <ChevronDown className={`h-4 w-4 transition-transform ${open ? 'rotate-180' : ''}`} />
                              </button>
                            </td>
                          </tr>
                          {open && (
                            <tr className="bg-gray-50">
                              <td colSpan={8} className="px-4 py-4">
                                <dl className="grid sm:grid-cols-2 gap-x-8 gap-y-2 text-xs">
                                  <Row label={t('marketing.dim_medium')} value={j.medium} />
                                  <Row label={t('marketing.dim_ad')} value={j.ad} />
                                  <Row label={t('marketing.term')} value={j.term} />
                                  <Row label={t('marketing.referrer')} value={j.referrer} />
                                  <Row label={t('marketing.dim_landing')} value={j.landing} />
                                  <Row label={FIELD_LABELS.fbc} value={j.fbc} />
                                  <Row label={FIELD_LABELS.fbp} value={j.fbp} />
                                  <Row label={t('marketing.orders')} value={j.orderId} />
                                </dl>
                              </td>
                            </tr>
                          )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function Tabs<T extends string>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map((o) => (
        <button
          key={o.value}
          onClick={() => onChange(o.value)}
          aria-pressed={o.value === value}
          className={`px-3 py-1.5 rounded-lg text-sm transition-colors ${o.value === value ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-100'}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

function TrafficCard({ label, checkouts, detail, active, onClick }: { label: string; checkouts: number; detail: string; active: boolean; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      aria-pressed={active}
      className={`rounded-xl border p-4 text-start transition-colors ${active ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-200 bg-white text-gray-900 hover:border-gray-400'}`}
    >
      <span className={`block text-xs ${active ? 'text-gray-300' : 'text-gray-500'}`}>{label}</span>
      <span className="block text-xl font-semibold mt-1 tabular-nums">{checkouts}</span>
      <span className={`block text-xs mt-1 ${active ? 'text-gray-300' : 'text-gray-500'}`}><bdi>{detail}</bdi></span>
    </button>
  )
}

function Stat({ label, value, detail }: { label: string; value: string | number; detail?: string }) {
  return (
    <div className={`${CARD} p-5`}>
      <p className="text-xs text-gray-500">{label}</p>
      <p className="text-xl sm:text-2xl font-semibold text-gray-900 mt-1 break-words"><bdi>{value}</bdi></p>
      {detail && <p className="text-xs text-gray-500 mt-1"><bdi>{detail}</bdi></p>}
    </div>
  )
}

function LegendItem({ color, label }: { color: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="h-0.5 w-4" style={{ background: color }} />
      {label}
    </span>
  )
}

function EventStatus({ status, label }: { status: 'sent' | 'failed' | 'pending'; label: string }) {
  const Icon = status === 'sent' ? CheckCircle2 : status === 'failed' ? XCircle : Clock
  const color = status === 'sent' ? 'text-green-600' : status === 'failed' ? 'text-red-600' : 'text-amber-600'
  return (
    <span className="inline-flex items-center gap-1.5 text-sm text-gray-700 whitespace-nowrap">
      <Icon className={`h-4 w-4 ${color}`} />
      {label}
    </span>
  )
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-gray-500 flex-shrink-0">{label}</dt>
      <dd className="text-gray-900 text-end break-all min-w-0"><bdi>{value || '—'}</bdi></dd>
    </div>
  )
}

function Empty({ text }: { text: string }) {
  return <p className="py-12 text-center text-sm text-gray-500">{text}</p>
}
