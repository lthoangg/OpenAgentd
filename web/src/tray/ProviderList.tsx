import { useId, type ReactNode } from 'react'
import { ChevronRight, Clock } from 'lucide-react'
import { clampPercent } from './usage'
import { shortReset, tightestRow, type ProviderGroup } from './providerGroups'
import type { MeterRow, ProviderView, Row } from './providerView'

/**
 * One provider in the popup's list. One account: its limits, one row each.
 * Several accounts: a row per account standing for its fullest limit, which
 * unfolds into that account's limits. Colour marks only a limit that needs
 * attention; a bar in the normal state is neutral.
 */
export function ProviderGroupView({ group, openAccounts, onToggleAccount, onManage }: {
  group: ProviderGroup
  /** Keys of the accounts unfolded; kept by the popup for as long as it runs. */
  openAccounts: ReadonlySet<string>
  onToggleAccount: (key: string) => void
  onManage: () => void
}) {
  if (group.views.length === 1) return <ProviderSection view={group.views[0]!} onManage={onManage} />
  const alert = [group.near > 0 && `${group.near} near limit`, group.reached > 0 && `${group.reached} at limit`].filter(Boolean).join(' · ')
  return (
    <section className="group" role="group" aria-label={group.label}>
      <header className="group-head">
        <span className="group-name">{group.label}</span>
        <span className="group-sub">{group.views.length} accounts</span>
        {alert && <span className="group-meta"><span className="group-alert">{alert}</span></span>}
      </header>
      {group.views.map((view) => (
        <AccountRow key={view.key} view={view} open={openAccounts.has(view.key)} onToggle={() => onToggleAccount(view.key)} onManage={onManage} />
      ))}
    </section>
  )
}

/** The provider's name, then its account muted. */
function Name({ view }: { view: ProviderView }) {
  return (
    <span className="group-title">
      <span className="group-name">{view.label}</span>
      {view.account && <span className="group-sub">{view.account}</span>}
    </span>
  )
}

function ProviderSection({ view, onManage }: { view: ProviderView; onManage: () => void }) {
  const [only] = view.rows
  if (view.status || (view.rows.length === 1 && only?.kind === 'value')) {
    return (
      <section className="group line" role="group" aria-label={view.name}>
        <Name view={view} />
        <span className="line-end">
          {view.status ? <StatusEnd view={view} onManage={onManage} /> : only?.kind === 'value' && (
            <>
              {view.stale && <StaleMark view={view} />}
              <span className="line-muted">{only.label}</span>
              <span className="line-value" data-tone={only.tone}>{only.value}</span>
            </>
          )}
        </span>
      </section>
    )
  }
  const alert = view.reached ? 'Limit reached' : view.tone === 'crit' ? 'Near limit' : null
  return (
    <section className="group" role="group" aria-label={view.name}>
      <header className="group-head">
        <Name view={view} />
        <span className="group-meta">
          {view.stale && <StaleMark view={view} />}
          {alert && <span className="group-alert">{alert}</span>}
          {view.plan && <span>{view.plan}</span>}
        </span>
      </header>
      <Limits view={view} />
    </section>
  )
}

/** An account's limits, the bars lined up in one column. */
function Limits({ view }: { view: ProviderView }) {
  return (
    <div className="limits">
      {view.rows.map((row) => <LimitRow key={row.key} row={row} owner={view.name} />)}
    </div>
  )
}

function LimitRow({ row, owner }: { row: Row; owner: string }) {
  if (row.kind === 'value') {
    return (
      <div className="limit">
        <span className="limit-label">{row.label}</span>
        <span />
        <span className="line-value" data-tone={row.tone}>{row.value}</span>
      </div>
    )
  }
  const percent = Math.round(row.percent)
  const tone = row.reached ? 'crit' : row.tone
  const reset = shortReset(row.reset)
  const pace = row.nowLine === null ? '' : ` · ${Math.round(row.nowLine)}% of the window gone`
  return (
    <div className="limit">
      <span className="limit-label">{row.label}</span>
      <span
        className="meter"
        role="meter"
        aria-label={`${owner} ${row.label}`}
        aria-valuenow={percent}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={`${percent}% used${row.reset ? `, ${row.reset.toLowerCase()}` : ''}`}
        title={`${percent}% used${row.reset ? ` · ${row.reset}` : ''}${pace}`}
      >
        <MeterFill row={row} tone={tone} />
        {row.nowLine !== null && <span className="meter-now" style={{ left: `${row.nowLine}%` }} />}
      </span>
      <span className="row-figures">
        <span className="row-percent" data-tone={tone}>{percent}%</span>
        {reset && <span> · {reset}</span>}
      </span>
      {row.detail && <p className="row-detail">{row.detail}</p>}
    </div>
  )
}

function MeterFill({ row, tone }: { row: MeterRow; tone: string }) {
  return (
    <span className="meter-clip">
      <span className="meter-fill" data-tone={tone} style={{ transform: `scaleX(${clampPercent(row.percent) / 100})` }} />
    </span>
  )
}

/** One account of several: its fullest limit on one line; selecting it unfolds the rest. */
function AccountRow({ view, open, onToggle, onManage }: { view: ProviderView; open: boolean; onToggle: () => void; onManage: () => void }) {
  const bodyId = useId()
  const row = view.status ? null : tightestRow(view)
  const account = view.account ?? view.label
  let summary: ReactNode
  let spoken: string
  if (!row) {
    spoken = statusText(view)
    summary = <span className="account-note">{spoken}</span>
  } else if (row.kind === 'value') {
    spoken = `${row.label} ${row.value}`
    summary = (
      <>
        <span />
        <span className="row-figures">{row.label} <span className="line-value" data-tone={row.tone}>{row.value}</span></span>
      </>
    )
  } else {
    const percent = Math.round(row.percent)
    const tone = row.reached ? 'crit' : row.tone
    const reset = shortReset(row.reset)
    spoken = `${row.label} ${percent}% used${row.reset ? `, ${row.reset.toLowerCase()}` : ''}`
    summary = (
      <>
        <span className="meter" aria-hidden="true"><MeterFill row={row} tone={tone} /></span>
        <span className="row-figures">
          <span className="row-percent" data-tone={tone}>{percent}%</span> {lowerFirst(row.label)}{reset && ` · ${reset}`}
        </span>
      </>
    )
  }
  if (view.stale) spoken += ', last known'
  return (
    <div className="account">
      <button
        type="button"
        className="account-row"
        data-stale={view.stale ? '' : undefined}
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        aria-label={`${account}: ${spoken}`}
        onClick={onToggle}
      >
        <span className="account-name">{account}</span>
        {summary}
        <ChevronRight className="account-chev" size={12} aria-hidden="true" />
      </button>
      {open && (
        <div id={bodyId} className="account-open" role="group" aria-label={view.name}>
          {!view.status && (view.stale || view.plan) && (
            <p className="account-meta">
              {view.stale && <StaleMark view={view} />}
              {view.plan && <span>{view.plan}</span>}
            </p>
          )}
          {view.status ? <p className="account-status"><StatusEnd view={view} onManage={onManage} /></p> : <Limits view={view} />}
        </div>
      )}
    </div>
  )
}

function lowerFirst(text: string): string {
  return text ? text[0]!.toLowerCase() + text.slice(1) : text
}

function statusText(view: ProviderView): string {
  if (view.status === 'reconnect') return 'Reconnect to see limits'
  if (view.status === 'rate-limited') return throttleText(view)
  return view.status === 'unavailable' ? 'Unavailable' : 'No usage data'
}

function StatusEnd({ view, onManage }: { view: ProviderView; onManage: () => void }) {
  if (view.status === 'reconnect') {
    return (
      <button type="button" className="small-btn" onClick={onManage} aria-label={`Reconnect ${view.name}`}>
        Reconnect
      </button>
    )
  }
  return <span className="line-muted">{statusText(view)}</span>
}

function throttleText(view: ProviderView): string {
  return `Rate limited · ${view.retry ?? 'Retry later'}`
}

function StaleMark({ view }: { view: ProviderView }) {
  return (
    <>
      <span
        className="stale"
        title={view.rateLimited
          ? 'This provider is limiting usage checks; this is the last value seen'
          : 'The last refresh failed for this provider; this is the last value seen'}
      >
        <Clock size={12} strokeWidth={2} aria-hidden="true" />
        Last known
        {view.updated && <span title="When these numbers were read"> · {view.updated}</span>}
      </span>
      {view.rateLimited && <span className="stale">{throttleText(view)}</span>}
      {view.held && !view.rateLimited && <span className="stale">Unavailable</span>}
    </>
  )
}

/** Placeholders in the shape of a two-limit and a one-limit provider. */
export function ProviderSkeleton() {
  return (
    <div className="list skeleton" aria-label="Loading usage" aria-busy="true">
      {[2, 1].map((rows, group) => (
        <div key={group} className="group" aria-hidden="true">
          <div className="group-head">
            <span className="sk" style={{ width: 84 }} />
          </div>
          <div className="limits">
            {Array.from({ length: rows }, (_, row) => (
              <div key={row} className="limit">
                <span className="sk" style={{ width: 44 }} />
                <span className="meter" />
                <span className="sk" style={{ width: 52 }} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}
