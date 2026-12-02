import { icon } from './expense-icons.js';
import { currencyOptions, escape, formatDate, money } from './client-format.js';

type ReportRow = { paid: number; share: number };
export type Report = {
  group: { id: string; name: string }; filters: { currency: string; q?: string; category?: string; person?: string; from?: string; to?: string };
  members: { id: string; name: string }[]; currencies: string[]; categoryOptions: string[];
  spending: { group: number; yours: number; percent: number | null };
  repaid: number; outstanding: number;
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
  const person = members.find(member => member.id === filters.person)?.name;
  const titleSearch = filters.q?.trim();
  const expenseScope = [
    person && 'Full cost of matching expenses ' + person + ' paid toward or shared',
    filters.category && 'Category: ' + filters.category,
    titleSearch && 'Title contains “' + titleSearch + '”'
  ].filter(Boolean).join(' · ');
  const spendingDetails = [currency, period, expenseScope || 'All expenses'].join(' · ');
  const repaymentScope = person ? 'Sent by ' + person : 'Whole group';
  const balanceScope = person || 'Whole group';
  const balanceLabel = !person ? 'Outstanding debt' : report.outstanding < 0 ? 'Amount owed'
    : report.outstanding > 0 ? 'Amount to receive' : 'Outstanding balance';
  const sharePercent = report.spending.percent;
  const filteredSpending = Boolean(expenseScope || filters.from || filters.to);
  const spendingScope = filteredSpending ? 'spending on matching expenses' : 'group spending';
  const percentage = sharePercent === null ? '' : percent(sharePercent) + ' of ' + spendingScope;
  const chart = sharePercent !== null && sharePercent >= 0 && sharePercent <= 100;
  const totalRow = (id: string, label: string, amount: number, scope: string) => `
    <div class="report-total" role="group" aria-labelledby="${id}-label ${id}-scope">
      <span id="${id}-label">${label}</span><strong>${value(amount)}</strong>
      <small id="${id}-scope">${escape(scope)}</small>
    </div>`;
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
    <div class="page-heading"><h1 tabindex="-1">Totals</h1></div>
    <nav class="actions report-period" aria-label="Report period"
      aria-description="Applies to spending and recorded repayments. Outstanding debt is current.">
      <a class="button" data-nav href="${link({ from: '', to: '' })}" ${period === 'All time' ? 'aria-current="true"' : ''}>All time</a>
      ${monthly ? `<a class="button" data-nav href="${link(monthRange(date, -1))}" aria-label="Previous month">${icon('back')}</a>
        <span>${month(date)}</span>
        <a class="button" data-nav href="${link(monthRange(date, 1))}" aria-label="Next month">${icon('forward')}</a>`
        : `<a class="button" data-nav href="${link(monthRange(new Date()))}">This month</a>`}
    </nav>
    ${available.length > 1 ? `<form class="currency-picker" data-report-currency>
      <label>Report currency<select name="currency">${currencyOptions(currency, available)}</select></label>
    </form>` : ''}
    <section class="panel spending-card" aria-label="Totals summary">
      <div class="spending-expenses">
        ${totalRow('report-spending', 'Group spending', report.spending.group, spendingDetails)}
        <div class="spending-share" role="group" aria-labelledby="report-share-label" aria-describedby="report-spending-scope">
          ${chart ? `<svg class="spending-ring" aria-hidden="true" focusable="false" viewBox="0 0 120 120">
            <circle class="ring-track" cx="60" cy="60" r="49"></circle>
            <circle class="ring-share" cx="60" cy="60" r="49" pathLength="100" stroke-dasharray="${sharePercent} 100"></circle>
          </svg>` : ''}
          <div><span id="report-share-label">Your share</span> <strong>${value(report.spending.yours)}</strong>${percentage ? ` <small>${percentage}</small>` : ''}</div>
        </div>
      </div>
      ${totalRow('report-repayments', 'Recorded repayments', report.repaid, currency + ' · ' + period + ' · ' + repaymentScope)}
      ${totalRow('report-balance', balanceLabel, Math.abs(report.outstanding), currency + ' · Current · ' + balanceScope)}
    </section>
    <p class="hint">Repayments change balances. Spending adds up expenses.</p>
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
