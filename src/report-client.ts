import { icon } from './expense-icons.js';
import { currencyOptions, escape, formatDate, money } from './client-format.js';

type ReportRow = { paid: number; share: number };
export type Report = {
  group: { id: string; name: string }; filters: { currency: string; q?: string; category?: string; person?: string; from?: string; to?: string };
  members: { id: string; name: string }[]; currencies: string[]; categoryOptions: string[];
  spending: { group: number; yours: number; percent: number | null };
  totalPaid: number; totalShare: number; repaid: number; outstanding: number;
  people: (ReportRow & { id: string; name: string; paidPercent: number; sharePercent: number; sent: number; received: number; outstanding: number })[];
  categories: (ReportRow & { name: string })[]; months: (ReportRow & { name: string })[];
  entries: (ReportRow & { id: string; title: string; category: string; date: string })[];
};

export function reportPage(report: Report, importNotice: string) {
  const { group, filters, members, currencies, people, entries, categories, months } = report;
  const currency = filters.currency;
  const value = (input: number) => money(input, currency);
  const percent = (input: number) => new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(input) + '%';
  const available = [...new Set([...currencies, currency])];
  const path = '/groups/' + group.id + '/reports';
  const query = new URLSearchParams(Object.entries(filters)).toString();
  const link = (changes: Record<string, string>) => {
    const params = new URLSearchParams(query);
    for (const [key, val] of Object.entries(changes)) {
      if (val) params.set(key, val);
      else params.delete(key);
    }
    return path + (params.size ? '?' + escape(params.toString()) : '');
  };
  const month = (date: Date) => new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(date);
  const monthRange = (date: Date, offset = 0) => {
    const year = date.getUTCFullYear();
    const index = date.getUTCMonth() + offset;
    const day = (monthIndex: number, day: number) => new Date(Date.UTC(year, monthIndex, day)).toISOString().slice(0, 10);
    return { from: day(index, 1), to: day(index + 1, 0) };
  };
  const date = filters.from ? new Date(filters.from) : new Date();
  const range = monthRange(date);
  const monthly = filters.from === range.from && filters.to === range.to;
  const period = monthly ? month(date) : filters.from || filters.to
    ? [filters.from && 'From ' + formatDate(filters.from), filters.to && 'Until ' + formatDate(filters.to)].filter(Boolean).join(' · ')
    : 'All time';
  const sharePercent = report.spending.percent;
  const percentage = sharePercent === null ? 'No percentage at zero spending' : percent(sharePercent) + ' of group spending';
  const chart = sharePercent !== null && sharePercent >= 0 && sharePercent <= 100;
  const buckets = (title: string, rows: (ReportRow & { name: string })[]) => {
    const max = Math.max(1, ...rows.flatMap(row => [Math.abs(row.paid), Math.abs(row.share)]));
    return `<section class="panel"><h2>${title}</h2>
      ${rows.length ? `<table aria-label="${title}"><thead><tr><th scope="col">Name</th><th scope="col">Paid</th><th scope="col">Share</th></tr></thead>
        <tbody>${rows.map(row => `<tr><th scope="row">${escape(row.name)}</th>
          <td>${value(row.paid)}<meter aria-hidden="true" max="${max}" value="${Math.abs(row.paid)}"></meter></td>
          <td>${value(row.share)}<meter aria-hidden="true" max="${max}" value="${Math.abs(row.share)}"></meter></td></tr>`).join('')}</tbody></table>`
        : '<p class="empty">No matching expenses.</p>'}</section>`;
  };
  return `
    <a href="/groups/${group.id}" data-nav class="back-link" aria-label="Back to ${escape(group.name)}">${icon('back')} ${escape(group.name)}</a>
    <div class="page-heading"><h1 tabindex="-1">Totals</h1><p class="hint">${period} · ${currency}</p></div>
    <nav class="actions report-period" aria-label="Spending period">
      <a class="button" data-nav href="${link({ from: '', to: '' })}" ${period === 'All time' ? 'aria-current="true"' : ''}>All time</a>
      ${monthly ? `<a class="button" data-nav href="${link(monthRange(date, -1))}" aria-label="Previous month">${icon('back')}</a>
        <span>${month(date)}</span>
        <a class="button" data-nav href="${link(monthRange(date, 1))}" aria-label="Next month">${icon('forward')}</a>`
        : `<a class="button" data-nav href="${link(monthRange(new Date()))}">This month</a>`}
    </nav>
    ${available.length > 1 ? `<form class="currency-picker" data-report-currency>
      <label>Spending currency<select name="currency">${currencyOptions(currency, available)}</select></label>
    </form>` : ''}
    ${filters.person || filters.category || filters.q ? `<p class="hint">Filtered expenses
      ${filters.person ? ' · ' + escape(members.find(person => person.id === filters.person)!.name) : ''}
      ${filters.category ? ' · ' + escape(filters.category) : ''}${filters.q ? ' · ' + escape(filters.q) : ''}</p>` : ''}
    <section class="panel spending-card" aria-label="Spending summary">
      ${chart ? `<svg class="spending-ring" role="img" aria-label="Your share is ${percentage}" viewBox="0 0 120 120">
        <circle class="ring-track" cx="60" cy="60" r="49"></circle>
        <circle class="ring-share" cx="60" cy="60" r="49" pathLength="100" stroke-dasharray="${sharePercent} 100"></circle>
      </svg>` : ''}
      <div>
        <p>Group spending<strong>${value(report.spending.group)}</strong></p>
        <p>Your share<strong>${value(report.spending.yours)}</strong><small>${percentage}</small></p>
      </div>
    </section>
    ${importNotice ? `<p role="status">${escape(importNotice)}</p>` : ''}
    <details class="panel disclosure" ${filters.person || filters.category || filters.q ? 'open' : ''}>
      <summary>Filters</summary>
    <form class="report-filters" data-form="report-filters" data-id="${group.id}">
      <div class="form-pair">
        <input type="hidden" name="currency" value="${currency}">
        <label>Person<select name="person"><option value="">Everyone</option>${members.map(person => `
          <option value="${person.id}" ${filters.person === person.id ? 'selected' : ''}>${escape(person.name)}</option>`).join('')}</select></label>
        <label>Category<select name="category"><option value="">All categories</option>${report.categoryOptions.map(category => `
          <option value="${escape(category)}" ${filters.category === category ? 'selected' : ''}>${escape(category)}</option>`).join('')}</select></label>
        <label>Search expenses<input type="search" name="q" maxlength="120" value="${escape(filters.q ?? '')}"></label>
        <label>From date<input type="date" name="from" value="${filters.from ?? ''}"></label>
        <label>To date<input type="date" name="to" value="${filters.to ?? ''}"></label>
      </div>
      <p class="error" role="alert" data-error hidden></p>
      <button>Apply filters</button>
    </form></details>
    <details class="panel disclosure"><summary>Breakdowns</summary>
    <section class="metrics report-metrics" aria-label="Report totals">
      <div><span>Paid</span><strong>${value(report.totalPaid)}</strong></div>
      <div><span>Allocated share</span><strong>${value(report.totalShare)}</strong></div>
      <div><span>Repayments sent</span><strong>${value(report.repaid)}</strong></div>
      <div><span>Current outstanding</span><strong>${value(report.outstanding)}</strong></div>
    </section>
    <section class="panel report-section">
      <h2>People</h2>
      <table aria-label="People"><thead><tr>
        <th scope="col">Person</th><th scope="col">Paid</th><th scope="col">Share</th><th scope="col">Balance</th>
      </tr></thead><tbody>${people.map(person => `<tr>
        <th scope="row"><span>${escape(person.name)}</span><small>Sent ${value(person.sent)}</small><small>Received ${value(person.received)}</small></th>
        <td>${value(person.paid)}<small>${percent(person.paidPercent)}</small></td>
        <td>${value(person.share)}<small>${percent(person.sharePercent)}</small></td>
        <td>${value(person.outstanding)}</td></tr>`).join('')}</tbody></table>
    </section>
    <div class="split-page report-section">${buckets('Categories', categories)}${buckets('Months', months)}</div>
    <section class="panel report-section"><h2>Matching expenses</h2>
      ${entries.length ? `<table aria-label="Matching expenses"><thead><tr>
        <th scope="col">Expense</th><th scope="col">Paid</th><th scope="col">Share</th>
      </tr></thead><tbody>${entries.map(entry => `<tr>
        <th scope="row"><a data-nav href="/groups/${group.id}#expense-${entry.id}">${escape(entry.title)}</a>
          <small>${formatDate(entry.date)} · ${escape(entry.category)}</small></th>
        <td>${value(entry.paid)}</td><td>${value(entry.share)}</td></tr>`).join('')}</tbody></table>`
        : '<p class="empty">No matching expenses.</p>'}
    </section></details>
    <details class="panel disclosure"><summary>More actions</summary>
      <div class="actions">
        <a class="button" href="/api/groups/${group.id}/expenses.csv?${escape(query)}" download>Export CSV</a>
        <button type="button" data-action="import-csv" data-id="${group.id}">Import CSV</button>
      </div>
    </details>`;
}
