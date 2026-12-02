import { icon } from './expense-icons.js';
import {
  createMembershipActions, invitationControls, invitationPage, isInvitationPath, memberControls, type Member
} from './membership-client.js';
import { currencyOptions, digits, escape, formatDate, money, plainAmount, requiredLabel } from './client-format.js';
import { reportPage, type Report } from './report-client.js';
import { openRepaymentForm, submitRepayment } from './repayment-client.js';
import { upiId, upiIdFormatError, upiIdMaxLength } from './upi.js';
import { openUpiForm } from './upi-client.js';
import { createExpenseForm, expenseList, type Expense } from './expense-client.js';
import type { Transfer, Conversion } from './ledger.js';

type Account = { id: string; name: string; email: string };
type Group = { id: string; name: string; currency: string; role: 'member' | 'admin' };
type InboxItem = { id: string; read: boolean; title: string; author: string; expenseId: string; groupId: string };
type Repayment = Transfer & { id: string; creatorId: string; date: string; currency: string; accounting: Transfer & { currency: string }; conversion: Conversion | null };
type Page = { current: number; total: number; count: number };
type Balance = { balances: Record<string, number>; suggestions: Transfer[]; spending: number };
type GroupDetails = Group & { members: Member[]; expenses: Expense[]; repayments: Repayment[];
  ledgers: Record<string, Balance>; conversions: Conversion[];
  pages: Record<'expenses' | 'repayments', Page>; hasRecurring: boolean; unconvertedCurrencies: string[];
  defaultSplit: Pick<Expense, 'mode' | 'participants'> | null };

type HistoryEvent = { action: string; changedAt: string; snapshot: { title: string; total: number; currency?: string } };
type ImportPreview = { errors: { row: number; message: string }[];
  rows: { title: string; date: string; total: number; currency: string }[] };

const main = document.querySelector<HTMLElement>('#main')!;
const feedAction = document.querySelector<HTMLElement>('#feed-action')!;
feedAction.querySelector('button')!.insertAdjacentHTML('afterbegin', icon('add'));
const menu = document.querySelector<HTMLElement>('#account-menu')!;
const dialog = document.querySelector<HTMLDialogElement>('#dialog')!;
let account: Account | null = null;
let currentGroup: GroupDetails | null = null;
let showRegistration = false;
const hostedAuth = document.documentElement.hasAttribute('data-sites');
let renderVersion = 0;
let settingsNotice = '';
let openExpense = location.hash.startsWith('#expense-') ? location.hash.slice(9) : '';
let expensePage = 1;
let repaymentPage = 1;
let recurringNotice = '';
let ledgerCurrency = '';
let defaultNotice = '';
let importNotice = '';

const today = () => {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(path: string, method = 'GET', payload?: unknown, key?: string): Promise<T> {
  let result: Response;
  try {
    const headers = new Headers();
    if (payload !== undefined) headers.set('Content-Type', 'application/json');
    if (key) headers.set('Idempotency-Key', key);
    result = await fetch('/api' + path, {
      method, headers,
      body: payload === undefined ? undefined : JSON.stringify(payload)
    });
  } catch {
    throw Error('Check your connection and try again.');
  }
  const data = await result.json();
  if (!result.ok) throw new ApiError(data.error, result.status);
  return data as T;
}

function go(path: string, expenseId = '') {
  openExpense = expenseId;
  expensePage = repaymentPage = 1;
  recurringNotice = '';
  if (location.pathname.split('/')[2] !== path.split('/')[2]) ledgerCurrency = '';
  defaultNotice = '';
  importNotice = '';
  settingsNotice = '';
  const address = path + (expenseId ? '#expense-' + expenseId : '');
  if (location.pathname + location.search + location.hash !== address) history.pushState(null, '', address);
  window.scrollTo(0, 0);
  main.scrollTop = 0;
  void render().then(focusPage);
}

function notify(target: HTMLElement, message = '') {
  const error = target.querySelector<HTMLElement>('[data-error]')!;
  error.textContent = message;
  error.hidden = !message;
}

function phoneField(phone: string | null, help: string) {
  return `<label>Phone number
    <input name="phone" type="tel" autocomplete="tel" maxlength="40" placeholder="+91"
      value="${escape(phone ?? '')}" aria-describedby="phone-help"></label>
    <p class="hint" id="phone-help">${help}</p>`;
}

function accountUpiHelp(id: string | null) {
  return id && upiId(id) ? 'Group members can use this ID to pay you.'
    : 'Add the UPI ID from your payment app to receive payments by ID.';
}

function authPage(profile?: { name: string } | null) {
  const destination = new URL(location.href);
  const recovery = destination.searchParams.get('sign-in');
  if (hostedAuth && (!profile || recovery === 'canceled' || recovery === 'failed')) {
    destination.searchParams.delete('sign-in');
    const message = recovery === 'canceled' ? 'Google sign-in was canceled.'
      : recovery === 'failed' ? 'Google sign-in didn’t finish.' : '';
    const returnTo = encodeURIComponent(destination.pathname + destination.search + destination.hash);
    main.innerHTML = `<section class="auth"><div class="panel auth-panel">
      <h1>Sign in to Fairshare</h1>
      ${message ? `<p role="status">${message}</p>` : ''}
      <a class="button primary" href="/api/auth/google?returnTo=${returnTo}">Continue with Google</a>
      <footer><a href="/privacy">Privacy notice</a></footer>
    </div></section>`;
    return;
  }
  const completing = Boolean(profile);
  const registration = showRegistration || completing;
  main.innerHTML = `
    <section class="auth">
      <div class="panel auth-panel">
        <h1>${completing ? 'Finish your profile' : registration ? 'Create your account' : 'Sign in to Fairshare'}</h1>
        <form data-form="${completing ? 'complete-profile' : registration ? 'register' : 'login'}" ${registration ? 'novalidate' : ''}>
          ${registration ? `<label>${requiredLabel('Display name')}<input name="name" maxlength="120" autocomplete="name" value="${escape(profile?.name ?? '')}" required></label>` : ''}
          ${completing ? '' : `<label>${requiredLabel('Email')}<input type="email" name="email" autocomplete="email" maxlength="254" required></label>
          <label>${requiredLabel('Password')}<input type="password" name="password" autocomplete="${registration ? 'new-password' : 'current-password'}" ${registration ? 'minlength="8"' : ''} maxlength="256" required></label>`}
          ${registration ? `
            <label>${requiredLabel('UPI ID')}
              <input name="upiId" type="text" maxlength="${upiIdMaxLength}" required
                autocomplete="off" autocapitalize="none" autocorrect="off" spellcheck="false"
                aria-describedby="signup-upi-help signup-upi-error">
            </label>
            <p class="hint" id="signup-upi-help">Use the UPI ID from your payment app, for example name@provider.</p>
            <p class="error" id="signup-upi-error" aria-live="polite"></p>
            ${phoneField(null, 'Optional. Include the country code for numbers outside India.')}
          ` : ''}
          <p class="error" role="alert" data-error hidden></p>
          <button class="primary" type="submit">${completing ? 'Save profile' : registration ? 'Register' : 'Sign in'}</button>
        </form>
        ${completing ? '' : `<button class="subtle" type="button" data-action="switch-auth">${registration ? 'Back to sign in' : 'Create account'}</button>`}
      </div>
    </section>`;
  const input = main.querySelector<HTMLInputElement>('input[name="upiId"]');
  if (input) {
    input.addEventListener('blur', () => validateSignupUpi(input));
    input.addEventListener('input', () => {
      if (input.hasAttribute('aria-invalid')) validateSignupUpi(input);
    });
  }
}

function validateSignupUpi(input: HTMLInputElement) {
  const message = upiId(input.value) ? '' : upiIdFormatError;
  input.setCustomValidity(message);
  if (message) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
  document.getElementById('signup-upi-error')!.textContent = message;
}

function groupList(groups: Group[]) {
  main.innerHTML = `
    <div class="page-heading"><h1>Your groups</h1></div>
    <div class="split-page">
      <section aria-label="Groups" class="group-list">
        ${groups.length ? groups.map(group => `
          <a href="/groups/${group.id}" data-nav class="panel group-card">
            <span class="tile-mark" aria-hidden="true">${escape([...group.name][0].toUpperCase())}</span>
            <strong>${escape(group.name)}</strong>
            ${icon('forward')}
          </a>`).join('') : '<p class="empty panel">Create a group or open an invite link from a friend.</p>'}
      </section>
      <section class="panel">
        <h2>Create a group</h2>
        <form data-form="group">
          <label>${requiredLabel('Group name')}<input name="name" maxlength="120" required></label>
          <p class="error" role="alert" data-error hidden></p>
          <button class="primary">Create group</button>
        </form>
      </section>
    </div>`;
}

const memberName = (group: GroupDetails, id: string) => escape(group.members.find(member => member.id === id)!.name);

function pageControls(name: 'expenses' | 'repayments', page: Page) {
  if (page.total < 2) return '';
  return `<nav class="pagination" aria-label="${name === 'expenses' ? 'Expense' : 'Repayment'} pages">
    <button type="button" data-action="ledger-page" data-id="${name}" data-page="${page.current - 1}"
      aria-label="Previous ${name} page" ${page.current === 1 ? 'disabled' : ''}>Previous</button>
    <span role="status">Page ${page.current} of ${page.total}</span>
    <button type="button" data-action="ledger-page" data-id="${name}" data-page="${page.current + 1}"
      aria-label="Next ${name} page" ${page.current === page.total ? 'disabled' : ''}>Next</button>
  </nav>`;
}

function backToGroup(group: GroupDetails) {
  return `<a class="back-link" data-nav href="/groups/${group.id}" aria-label="Back to ${escape(group.name)}">${icon('back')} ${escape(group.name)}</a>`;
}

function balancePicker(group: GroupDetails) {
  const currencies = Object.keys(group.ledgers).sort();
  return currencies.length > 1 ? `<label class="currency-picker">Balance currency
    <select id="balance-currency">${currencyOptions(ledgerCurrency, currencies)}</select></label>` : '';
}

function groupPage(group: GroupDetails, refreshing: boolean) {
  const root = '/groups/' + group.id;
  const { balances, spending } = group.ledgers[ledgerCurrency];
  const balance = balances[account!.id] ?? 0;
  const members = group.members.filter(member => member.active).length;
  const name = (id: string) => memberName(group, id);
  feedAction.hidden = false;
  const memberCount = `${members} ${members === 1 ? 'member' : 'members'}`;
  const cover = `
    <section class="group-cover">
      ${group.role === 'admin' ? `<div class="cover-controls">
        <a href="${root}/settings" data-nav class="back-link">Group settings</a>
      </div>` : ''}
      <h1>${escape(group.name)}</h1>
      <span class="member-chip">${memberCount}</span>
    </section>`;
  const feed = `
    <section class="balance-summary" aria-label="Your balance">
      <div class="${balance < 0 ? 'debt' : balance > 0 ? 'credit' : ''}">
        ${balance ? `<span>${balance < 0 ? 'You owe' : 'You get back'}</span>
          <strong>${money(Math.abs(balance), ledgerCurrency)}</strong>` : '<strong>All settled up</strong>'}
      </div>
      ${balancePicker(group)}
    </section>
    <nav class="group-actions" aria-label="Group actions">
      <a class="button" data-nav href="${root}/balances">${icon('balances')} Balances</a>
      ${group.members.length > 1 ? `<a class="button" data-nav href="${root}/settle">${icon('settle')} Settle up</a>` : ''}
      <a class="button" data-nav href="${root}/reports">${icon('totals')} Totals</a>
    </nav>
    <section class="panel feed" aria-labelledby="expense-heading">
      <div class="feed-heading">
        <h2 id="expense-heading">Expenses</h2>
        <button class="primary desktop-add-expense" type="button" data-action="new-expense" aria-label="Add expense">${icon('add')} Add expense</button>
      </div>
      ${group.hasRecurring ? `<form data-form="recurring">
        <button>Add due recurring expenses</button>
        <p class="error" role="alert" data-error hidden></p>
      </form>` : ''}
      ${recurringNotice ? `<p role="status">${escape(recurringNotice)}</p>` : ''}
      ${expenseList(group, account!.id, openExpense, defaultNotice, name)}
      ${pageControls('expenses', group.pages.expenses)}
      <details class="ledger-details"><summary>Ledger details</summary>
        <p>Group spending <strong>${money(spending, ledgerCurrency)}</strong></p>
        <button type="button" class="subtle" data-action="ledger-history">View ledger history</button>
      </details>
    </section>`;
  const liveCover = refreshing && main.querySelector('.group-cover');
  if (liveCover && Boolean(liveCover.querySelector('.cover-controls')) === (group.role === 'admin')) {
    // A background update can land between pointer-down and pointer-up on Group settings.
    liveCover.querySelector('h1')!.textContent = group.name;
    liveCover.querySelector('.member-chip')!.textContent = memberCount;
    while (liveCover.nextSibling) liveCover.nextSibling.remove();
    liveCover.insertAdjacentHTML('afterend', feed);
  } else {
    main.innerHTML = cover + feed;
  }
}

function balancePage(group: GroupDetails, settling: boolean) {
  const { balances, suggestions } = group.ledgers[ledgerCurrency];
  const name = (id: string) => memberName(group, id);
  main.innerHTML = `
    ${backToGroup(group)}
    <div class="page-heading"><h1 id="settlement-heading" tabindex="-1">${settling ? 'Settle up' : 'Group balances'}</h1></div>
    ${balancePicker(group)}
    ${!settling ? `<ul class="lines panel member-balances" aria-label="Member balances">${group.members.map(member => {
      const amount = balances[member.id] ?? 0;
      return `<li>
        <span class="tile-mark avatar" aria-hidden="true">${escape([...member.name][0].toUpperCase())}</span>
        <strong>${escape(member.name)}</strong>
        <span class="${amount < 0 ? 'debt' : 'credit'}">${amount
          ? (amount < 0 ? 'owes ' : 'gets back ') + money(Math.abs(amount), ledgerCurrency)
          : 'Settled up'}</span></li>`;
    }).join('')}</ul>` : ''}
    <section class="panel settlement">
      <h2>Suggested repayments</h2>
      ${suggestions.length ? `<ul class="suggestions" aria-label="Suggested repayments">${suggestions.map((item, index) => `
        <li><span>${name(item.from)} pays ${name(item.to)} ${money(item.amount, ledgerCurrency)}</span>
          <div class="actions">
            ${settling && ledgerCurrency === 'INR' && item.from === account!.id && group.members.some(member => member.id === item.to && member.active)
              ? `<button class="primary" type="button" data-action="upi-repayment" data-index="${index}">Pay with UPI</button>` : ''}
            <button type="button" data-action="suggested-repayment" data-index="${index}">Record payment</button>
          </div></li>`).join('')}</ul>` : '<p class="empty">Everyone is settled up.</p>'}
      ${settling && ledgerCurrency !== 'INR' ? '<p class="hint">UPI is available for INR repayments.</p>' : ''}
      <div class="actions">
        ${group.members.length > 1 ? '<button type="button" data-action="new-repayment">Record repayment</button>' : ''}
      </div>
      ${group.role === 'admin' && group.unconvertedCurrencies.length ? `<details><summary>More actions</summary>
        <button type="button" data-action="convert">Convert currency</button></details>` : ''}
    </section>
        ${group.repayments.length ? `<section class="panel">
          <h2>Repayments</h2>
          <ul class="entries">${group.repayments.map(item => `
            <li class="entry"><div class="entry-head"><div><strong>${name(item.from)} paid ${name(item.to)}</strong>
              <time datetime="${item.date}">${formatDate(item.date)}</time></div><strong>${money(item.accounting.amount, item.accounting.currency)}</strong></div>
              ${item.conversion ? `<details><summary>Repayment details</summary>
                <p>Original amount ${money(item.amount, item.currency)}</p>
                <p>${escape(item.conversion.source)} · ${escape(item.conversion.rate)} · ${formatDate(item.conversion.date)}</p>
              </details>` : ''}
              ${item.creatorId === account!.id ? `<button class="subtle danger" data-action="delete-repayment" data-id="${item.id}">Delete repayment</button>` : ''}
            </li>`).join('')}</ul>
          ${pageControls('repayments', group.pages.repayments)}
        </section>` : ''}
  `;
}

function groupSettings(group: GroupDetails) {
  main.innerHTML = `
    ${backToGroup(group)}
    <div class="page-heading"><h1>Group settings</h1></div>
    ${invitationControls()}
    <section class="panel"><h2>Members</h2>
      ${memberControls(group.members)}
      <p role="status">${escape(settingsNotice)}</p>
    </section>
    <section class="panel" aria-label="Group preferences"><h2>Preferences</h2>
            <form data-form="rename-group">
              <label>${requiredLabel('Group name')}<input name="name" required maxlength="120" value="${escape(group.name)}"></label>
              <label>Default currency<select name="currency">${currencyOptions(group.currency)}</select></label>
              <button class="primary">Save group settings</button><p class="error" role="alert" data-error hidden></p>
            </form>
            ${group.defaultSplit ? `<form data-form="default-split">
              <button class="subtle">Clear default split</button>
              <p class="error" role="alert" data-error hidden></p>
            </form>` : ''}
    </section>`;
}

function renderGroup(group: GroupDetails, refreshing = false) {
  if (!group.ledgers[ledgerCurrency]) ledgerCurrency = group.currency;
  const view = location.pathname.split('/')[3];
  if (view === 'balances' || view === 'settle') balancePage(group, view === 'settle');
  else if (view === 'settings' && group.role === 'admin') groupSettings(group);
  else {
    if (view === 'settings') history.replaceState(null, '', '/groups/' + group.id);
    groupPage(group, refreshing);
  }
}

function importForm(groupId: string) {
  openDialog('Import expenses', `
    <form data-form="import-csv" data-id="${groupId}" data-key="${crypto.randomUUID()}">
      <label>CSV file<input type="file" accept=".csv,text/csv" data-import-file></label>
      <label>${requiredLabel('CSV data')}<textarea name="csv" required maxlength="1000000" rows="7"></textarea></label>
      <div data-import-preview></div>
      <p class="error" role="alert" data-error hidden></p>
      <div class="actions"><button class="primary">Preview import</button>
        <button type="button" data-action="close-dialog">Cancel</button></div>
    </form>`);
}

function fetchGroup(path: string) {
  const query = new URLSearchParams({ expensePage: String(expensePage), repaymentPage: String(repaymentPage) });
  if (openExpense) query.set('entry', openExpense);
  return request<GroupDetails>(path.split('/').slice(0, 3).join('/') + '?' + query);
}

function showGroup(group: GroupDetails, refreshing = false) {
  expensePage = group.pages.expenses.current;
  repaymentPage = group.pages.repayments.current;
  currentGroup = group;
  renderGroup(group, refreshing);
}

async function refreshGroup() {
  if (!currentGroup) return;
  const version = ++renderVersion;
  const group = await fetchGroup(location.pathname).catch(() => null);
  if (!group || version !== renderVersion) return;

  // The dialog lives outside main. Keep editable inline forms and their disclosures too.
  const forms = Array.from(main.querySelectorAll<HTMLFormElement>(
    'details[open] > .expense-details form[data-form="comment"], form[data-form="rename-group"]'));
  const disclosures = Array.from(main.querySelectorAll<HTMLDetailsElement>('details[id][open]'));
  showGroup(group, true);
  for (const details of disclosures) {
    const updated = document.getElementById(details.id) as HTMLDetailsElement | null;
    if (updated) updated.open = true;
  }
  for (const form of forms) {
    const selector = form.dataset.id ? `[data-id="${form.dataset.id}"]` : '';
    main.querySelector(`form[data-form="${form.dataset.form}"]${selector}`)?.replaceWith(form);
  }
}

async function render() {
  const version = ++renderVersion;
  currentGroup = null;
  if (dialog.open) dialog.close();
  const path = location.pathname;
  if (!/^\/groups\/[^/]+$/.test(path)) feedAction.hidden = true;
  feedAction.inert = true;
  main.setAttribute('aria-busy', 'true');
  main.inert = true;
  try {
    const user = await request<Account>('/me').catch(error => {
      if (error instanceof ApiError && error.status === 401) return null;
      throw error;
    });
    if (version !== renderVersion) return;
    account = user;
    menu.hidden = !user;
    menu.innerHTML = user ? ([
      ['/', 'Groups', 'groups'], ['/activity', 'Activity', 'activity'], ['/account', 'Account', 'account']
    ] as const).map(([href, label, symbol]) => `<a href="${href}" data-nav
      ${path === href || (href === '/' && path.startsWith('/groups/')) ? 'aria-current="page"' : ''}>
      ${icon(symbol)}${label}</a>`).join('') : '';
    if (!user) {
      feedAction.hidden = true;
      const profile = hostedAuth ? await request<{ name: string } | null>('/auth/profile') : null;
      if (version !== renderVersion) return;
      authPage(profile);
      return;
    }
    if (isInvitationPath(path)) {
      main.innerHTML = invitationPage();
      return;
    }
    if (path === '/account') {
      const [{ phone }, { upiId }] = await Promise.all([
        request<{ phone: string | null }>('/me/phone'),
        request<{ upiId: string | null }>('/me/upi')
      ]);
      if (version !== renderVersion) return;
      main.innerHTML = `<div class="page-heading"><h1>Account</h1></div>
        <section class="panel account-card"><span class="tile-mark avatar" aria-hidden="true">${escape([...user.name][0].toUpperCase())}</span>
        <div><h2>${escape(user.name)}</h2><p>${escape(user.email)}</p></div>
        <button type="button" data-action="signout">Sign out</button></section>
        <section class="panel account-upi" aria-labelledby="receive-upi-heading">
          <h2 id="receive-upi-heading">Receive UPI payments</h2>
          <form data-form="account-phone">
            ${phoneField(phone, 'Optional. To remove your number, clear the field and save.')}
            <p class="error" data-error role="alert" hidden></p>
            <div class="actions"><button type="submit" class="primary">Save phone</button><p role="status"></p></div>
          </form>
          <form data-form="account-upi">
            <label>UPI ID<input name="upiId" maxlength="${upiIdMaxLength}" placeholder="name@provider" value="${escape(upiId ?? '')}"
              autocomplete="off" autocapitalize="none" spellcheck="false" aria-describedby="account-upi-help"></label>
            <p class="hint" id="account-upi-help">${accountUpiHelp(upiId)}</p>
            <p class="error" data-error role="alert" hidden></p>
            <div class="actions"><button type="submit" class="primary">Save UPI ID</button><p role="status"></p></div>
          </form>
        </section>`;
    } else if (path === '/activity') {
      main.innerHTML = '<div class="page-heading"><h1>Activity</h1></div><section class="panel" aria-label="Notifications"><p role="status">Loading activity…</p></section>';
      await notifications(main.querySelector('p')!);
    } else if (path.endsWith('/reports')) {
      const report = await request<Report>(path.replace(/reports$/, 'report') + location.search);
      if (version === renderVersion) main.innerHTML = reportPage(report, importNotice);
    } else if (path.startsWith('/groups/')) {
      const response = await fetchGroup(path);
      if (version !== renderVersion) return;
      showGroup(response);
      if (openExpense) document.getElementById('expense-' + openExpense)?.scrollIntoView({ block: 'nearest' });
    } else {
      const groups = await request<Group[]>('/groups');
      if (version === renderVersion) groupList(groups);
    }
  } catch (error) {
    if (version !== renderVersion) return;
    feedAction.hidden = true;
    main.innerHTML = `<section class="panel single-panel"><h1>${path.startsWith('/groups/') ? 'Group unavailable' : 'Page unavailable'}</h1>
      <p role="alert">${escape((error as Error).message)}</p><a class="button" href="/" data-nav>Your groups</a></section>`;
  } finally {
    if (version === renderVersion) {
      main.inert = false;
      feedAction.inert = false;
      main.removeAttribute('aria-busy');
    }
  }
}

function focusPage() {
  const heading = main.querySelector('h1');
  if (!heading) return;
  heading.tabIndex = -1;
  heading.focus({ preventScroll: true });
}

function openDialog(title: string, content: string) {
  dialog.innerHTML = `<h2 id="dialog-title" tabindex="-1">${escape(title)}</h2>${content}`;
  const heading = dialog.querySelector('h2')!;
  if (!dialog.querySelector('[autofocus]')) heading.autofocus = true;
  dialog.showModal();
  dialog.scrollTop = 0;
  return dialog;
}

function confirmDeletion(type: 'expense' | 'repayment', id: string) {
  openDialog('Delete ' + type + '?', `
    <form data-form="delete" data-type="${type}s" data-id="${id}">
      <p>This will update the group’s balances.</p>
      <p class="error" data-error role="alert" hidden></p>
      <div class="actions"><button class="destructive">${type === 'expense' ? 'Delete expense' : 'Confirm deletion'}</button>
      <button type="button" data-action="close-dialog" autofocus>Cancel</button></div>
    </form>`);
}

function minorUnits(value: string, signed = false, currency = 'INR'): number {
  const text = value.trim();
  if (signed && text.startsWith('-')) return -minorUnits(text.slice(1), false, currency);
  const places = digits(currency);
  const number = /^(\d+)(?:\.(\d+))?$/.exec(text);
  const fraction = number?.[2] ?? '';
  if (!number || fraction.length > places) {
    throw Error(places ? `Enter amounts with up to ${places} decimal places.` : 'Enter whole amounts for this currency.');
  }
  const amount = Number(number[1]) * 10 ** places + Number(fraction.padEnd(places, '0'));
  if (amount > 2_147_483_647) throw Error('Enter a smaller amount.');
  return amount;
}

const expenseForm = createExpenseForm({
  dialog, escape, plainAmount, currencyOptions, today, openDialog, request, minorUnits, render
});

function conversionForm(group: GroupDetails) {
  const choices = group.unconvertedCurrencies;
  openDialog('Convert currency', `
    <form data-form="conversion" data-key="${crypto.randomUUID()}">
      <div class="form-pair">
        <label>From currency<select name="from">${currencyOptions(ledgerCurrency, choices)}</select></label>
        <label>To currency<select name="to">${currencyOptions(group.currency)}</select></label>
      </div>
      <button type="button" data-action="live-rate">Get live rate</button>
      <label>${requiredLabel('Exchange rate')}<input name="rate" inputmode="decimal" required></label>
      <label>${requiredLabel('Rate source')}<input name="source" required maxlength="120"></label>
      <label>${requiredLabel('Rate date')}<input name="date" type="date" required value="${today()}"></label>
      <p role="status" data-preview hidden></p>
      <p class="error" role="alert" data-error hidden></p>
      <div class="actions"><button class="primary">Preview conversion</button>
        <button type="button" data-action="close-dialog">Cancel</button></div>
    </form>`);
}

async function liveRate(button: HTMLButtonElement, group: GroupDetails) {
  const form = button.form!;
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
  button.disabled = true;
  notify(form);
  try {
    const query = new URLSearchParams({ from: input('from').value, to: input('to').value });
    const quote = await request<{ rate: string; date: string; source: string }>('/groups/' + group.id + '/rates?' + query);
    for (const field of ['rate', 'date', 'source'] as const) input(field).value = quote[field];
  } catch (error) {
    notify(form, (error as Error).message);
  } finally {
    button.disabled = false;
  }
}

async function showHistory(group: GroupDetails, expenseId?: string, page = 1) {
  openDialog(expenseId ? 'Expense history' : 'Ledger history',
    '<p role="status">Loading history…</p><button type="button" data-action="close-dialog">Close</button>');
  const content = dialog.querySelector('p')!;
  try {
    const path = '/groups/' + group.id;
    const result = expenseId
      ? { entries: await request<HistoryEvent[]>(path + '/expenses/' + expenseId + '/history'), more: false }
      : await request<{ entries: HistoryEvent[]; more: boolean }>(path + '/history?page=' + page);
    const verbs: Record<string, string> = { create: 'Added', edit: 'Edited', delete: 'Deleted', convert: 'Converted' };
    const entries = result.entries.length ? `<ul class="lines">${result.entries.map(item => `
      <li><div><strong>${verbs[item.action]} · ${escape(item.snapshot.title)}</strong><br>
      <small>${formatDate(item.changedAt)}</small></div><strong>${money(item.snapshot.total, item.snapshot.currency)}</strong></li>`).join('')}</ul>`
      : '<p>No expense changes yet.</p>';
    content.outerHTML = entries + (!expenseId && (page > 1 || result.more) ? `
      <nav class="pagination" aria-label="History pages">
        <button type="button" data-action="ledger-history" data-page="${page - 1}" ${page === 1 ? 'disabled' : ''}>Previous</button>
        <span role="status">Page ${page}</span>
        <button type="button" data-action="ledger-history" data-page="${page + 1}" ${!result.more ? 'disabled' : ''}>Next</button>
      </nav>` : '');
  } catch (error) {
    content.textContent = (error as Error).message;
  }
}

async function notifications(content: HTMLElement) {
  try {
    const list = await request<InboxItem[]>('/notifications');
    content.outerHTML = list.length ? `<ul class="lines">${list.map(item => `
      <li><div><p>${item.read ? '' : '<strong>New · </strong>'}${escape(item.author)} mentioned you on ${escape(item.title)}</p>
        <form data-form="open-notification" data-id="${item.id}" data-group="${item.groupId}" data-expense="${item.expenseId}">
          <button class="subtle">Open expense</button><p class="error" role="alert" data-error hidden></p>
        </form></div></li>`).join('')}</ul>` : '<p>No notifications yet.</p>';
  } catch (error) {
    content.textContent = (error as Error).message;
  }
}

document.addEventListener('change', async event => {
  const input = event.target as HTMLInputElement;
  if (input.hasAttribute('data-import-file') && input.files?.[0] && input.form) {
    const form = input.form;
    const file = input.files[0];
    if (file.size > 1_000_000) notify(form, 'Choose a CSV file up to 1 MB.');
    else {
      try {
        (form.elements.namedItem('csv') as HTMLTextAreaElement).value = await file.text();
        notify(form);
      } catch {
        notify(form, 'Choose the CSV file again.');
      }
    }
  }
  if (input.form?.hasAttribute('data-report-currency')) {
    const query = new URLSearchParams(location.search);
    query.set('currency', input.value);
    go(location.pathname + '?' + query);
  }
  if (input.id === 'balance-currency' && currentGroup) {
    ledgerCurrency = input.value;
    renderGroup(currentGroup);
    document.querySelector<HTMLElement>('#balance-currency')?.focus();
  }
});

const membership = createMembershipActions({
  request, go, openDialog, notify,
  async membershipChanged(notice) {
    settingsNotice = notice;
    await render();
  }
});

document.addEventListener('submit', async event => {
  const form = event.target as HTMLFormElement;
  const action = form.dataset.form;
  if (!action) return;
  event.preventDefault();
  notify(form);
  if (action === 'register' || action === 'complete-profile') {
    const upi = form.querySelector<HTMLInputElement>('input[name="upiId"]')!;
    validateSignupUpi(upi);
    const invalid = form.querySelector<HTMLInputElement>('input:invalid');
    if (invalid) {
      invalid.focus();
      if (invalid !== upi) invalid.reportValidity();
      return;
    }
  }
  const button = form.querySelector<HTMLButtonElement>('button:not([type="button"])')!;
  button.disabled = true;
  const data = new FormData(form);
  const group = currentGroup;
  const path = '/groups/' + group?.id;
  try {
    switch (action) {
      case 'register':
      case 'login':
      case 'complete-profile':
        await request(action === 'complete-profile' ? '/auth/profile' : '/' + action, 'POST', Object.fromEntries(data));
        showRegistration = false;
        if (location.pathname === '/') go('/');
        else await render();
        break;
      case 'group': {
        const created = await request<Group>('/groups', 'POST', Object.fromEntries(data));
        go('/groups/' + created.id);
        break;
      }
      case 'join':
        await membership.join();
        break;
      case 'invite':
        await membership.createInvite(path, form);
        break;
      case 'report-filters': {
        const query = new URLSearchParams();
        for (const [name, value] of data) if (String(value).trim()) query.set(name, String(value).trim());
        const root = '/groups/' + form.dataset.id;
        const report = await request<Report>(root + '/report?' + query);
        history.pushState(null, '', root + '/reports?' + query);
        importNotice = '';
        main.innerHTML = reportPage(report, importNotice);
        main.querySelector<HTMLDetailsElement>('.disclosure')!.open = true;
        main.querySelector<HTMLHeadingElement>('h1')?.focus();
        break;
      }
      case 'import-csv': {
        const root = '/groups/' + form.dataset.id + '/imports';
        const csv = String(data.get('csv'));
        if (form.dataset.confirm === csv) {
          const { added } = await request<{ added: number }>(root, 'POST', { csv, confirmed: true }, form.dataset.key);
          importNotice = `Imported ${added} ${added === 1 ? 'expense' : 'expenses'}.`;
          await render();
        } else {
          const preview = await request<ImportPreview>(root + '/preview', 'POST', { csv });
          const block = form.querySelector<HTMLElement>('[data-import-preview]')!;
          form.dataset.confirm = preview.errors.length ? '' : csv;
          button.textContent = preview.errors.length ? 'Preview import' : 'Confirm import';
          block.innerHTML = preview.errors.length
            ? `<p role="status">Fix the rows below and preview again.</p><ul>${preview.errors.map(error =>
                `<li>Row ${error.row}: ${escape(error.message)}</li>`).join('')}</ul>`
            : `<p role="status">${preview.rows.length} ${preview.rows.length === 1 ? 'expense ready' : 'expenses ready'} to import.</p>
              <ul class="lines">${preview.rows.map(row => `<li><span>${escape(row.title)}</span>
                <strong>${money(row.total, row.currency)}</strong></li>`).join('')}</ul>`;
        }
        break;
      }
      case 'default-split':
        await request(path + '/default-split', 'PUT', { expenseId: form.dataset.id || null });
        openExpense = form.dataset.id ?? '';
        defaultNotice = openExpense ? 'Default split saved.' : '';
        await render();
        break;
      case 'comment':
        await request(path + '/expenses/' + form.dataset.id + '/comments', 'POST', {
          text: data.get('text'), mentions: data.getAll('mentions')
        });
        openExpense = form.dataset.id!;
        await render();
        break;
      case 'open-notification':
        await request('/notifications/' + form.dataset.id, 'PATCH', {});
        go('/groups/' + form.dataset.group, form.dataset.expense);
        break;
      case 'rename-group':
        await request(path, 'PATCH', Object.fromEntries(data));
            settingsNotice = '';
        await render();
        break;
      case 'member-role':
        await membership.changeRole(path, form, data);
        break;
      case 'remove-member':
        await membership.removeMember(path, form, group!.members);
        break;
      case 'conversion': {
        const choice = Object.fromEntries(data);
        if (choice.from === choice.to) throw Error('Choose two different currencies.');
        if (!/^\d{1,9}(?:\.\d{1,12})?$/.test(String(choice.rate)) || !Number(choice.rate)) {
          throw Error('Enter a positive decimal exchange rate.');
        }
        const snapshot = JSON.stringify(choice);
        if (snapshot !== form.dataset.confirm) {
          form.dataset.confirm = snapshot;
          const preview = form.querySelector<HTMLElement>('[data-preview]')!;
          preview.textContent = `Review the conversion. 1 ${choice.from} becomes ${choice.rate} ${choice.to}.`;
          preview.hidden = false;
          button.textContent = 'Confirm conversion';
          break;
        }
        await request(path + '/conversions', 'POST', { ...choice, confirmed: true }, form.dataset.key);
        ledgerCurrency = String(choice.to);
        await render();
        break;
      }
      case 'account-phone': {
        const status = form.querySelector('[role="status"]')!;
        status.textContent = '';
        const { phone } = await request<{ phone: string | null }>('/me/phone', 'PUT', { phone: data.get('phone') });
        (form.elements.namedItem('phone') as HTMLInputElement).value = phone ?? '';
        status.textContent = phone ? 'Phone saved.' : 'Phone removed.';
        break;
      }
      case 'account-upi': {
        const status = form.querySelector('[role="status"]')!;
        status.textContent = '';
        const upiId = String(data.get('upiId')) || null;
        await request('/me/upi', 'PUT', { upiId });
        status.textContent = upiId ? 'UPI ID saved.' : 'UPI ID removed.';
        form.querySelector('#account-upi-help')!.textContent = accountUpiHelp(upiId);
        break;
      }
      case 'recurring': {
        const { added } = await request<{ added: number }>(path + '/recurring/run', 'POST', {});
        recurringNotice = added ? `Added ${added} recurring ${added === 1 ? 'expense' : 'expenses'}.` : 'No recurring expenses are due.';
        await render();
        break;
      }
      case 'expense':
        await expenseForm.submit(data, group!, form, account!.id);
        break;
      case 'repayment':
        await submitRepayment(data, path, form, { request, minorUnits, render });
        if (form.hasAttribute('data-suggested')) document.getElementById('settlement-heading')?.focus();
        break;
      case 'delete':
        await request(path + '/' + form.dataset.type + '/' + form.dataset.id, 'DELETE');
        await render();
        break;
    }
  } catch (error) {
    if (action === 'expense') {
      const message = error instanceof ApiError && error.status === 401
        ? 'Open a new tab to sign in, then try saving again.'
        : error instanceof SyntaxError ? 'Try saving the expense again.' : (error as Error).message;
      notify(form, message || 'Try saving the expense again.');
    } else if (error instanceof ApiError && error.status === 401 && action !== 'login') await render();
    else notify(form, (error as Error).message);
  } finally {
    button.disabled = false;
  }
});

document.addEventListener('click', async event => {
  const target = (event.target as Element).closest<HTMLElement>('[data-nav], [data-action]');
  if (!target) return;
  if (target instanceof HTMLAnchorElement) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    go(target.pathname + target.search, target.hash.startsWith('#expense-') ? target.hash.slice(9) : '');
    return;
  }
  const group = currentGroup;
  const id = target.dataset.id!;
  const action = target.dataset.action;
  switch (action) {
    case 'switch-auth':
      showRegistration = !showRegistration;
      authPage();
      break;
    case 'signout':
      target.setAttribute('disabled', '');
      try {
        await request('/logout', 'POST', {});
        go('/');
      } catch {
        target.textContent = 'Retry sign out';
        target.removeAttribute('disabled');
      }
      break;
    case 'close-dialog': dialog.close(); break;
    case 'remove-member':
      membership.confirmRemoval(group!.members, id, group!.ledgers);
      break;
    case 'ledger-page': {
      const page = Number(target.dataset.page);
      if (id === 'expenses') {
        expensePage = page;
        openExpense = '';
        if (location.hash) history.replaceState(null, '', location.pathname + location.search);
      } else repaymentPage = page;
      await render();
      const controls = document.querySelector<HTMLElement>(`.pagination [data-id="${id}"]:not(:disabled)`);
      controls?.focus();
      break;
    }
    case 'import-csv': importForm(id); break;
    case 'expense-history': await showHistory(group!, id); break;
    case 'ledger-history': await showHistory(group!, undefined, Number(target.dataset.page ?? 1)); break;
    case 'convert': conversionForm(group!); break;
    case 'live-rate': await liveRate(target as HTMLButtonElement, group!); break;
    case 'scan-receipt': await expenseForm.scan(target as HTMLButtonElement, group!); break;
    case 'add-item': expenseForm.addItem(group!); break;
    case 'remove-item': expenseForm.removeItem(target); break;
    case 'new-expense': expenseForm.open(group!, ledgerCurrency, account!.id); break;
    case 'edit-expense': expenseForm.open(group!, ledgerCurrency, account!.id, group!.expenses.find(entry => entry.id === id)); break;
    case 'upi-repayment': {
      const { from, to, amount } = group!.ledgers[ledgerCurrency].suggestions[Number(target.dataset.index)];
      openUpiForm({ from, to, name: group!.members.find(member => member.id === to)!.name, amount: plainAmount(amount, 'INR'),
        date: today(), path: '/groups/' + group!.id }, { openDialog, request, minorUnits, render });
      break;
    }
    case 'new-repayment':
    case 'suggested-repayment':
      openRepaymentForm(group!.members, ledgerCurrency, account!.id, { escape, currencyOptions, plainAmount, today, minorUnits, openDialog },
        group!.ledgers[ledgerCurrency].suggestions[Number(target.dataset.index)]);
      break;
    case 'delete-expense': confirmDeletion('expense', id); break;
    case 'delete-repayment': confirmDeletion('repayment', id); break;
    case 'copy-invite':
      await membership.copyInvite(target);
      break;
    case 'revoke-invites':
      await membership.revokeInvites(group!.id, target);
      break;
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void refreshGroup();
});

window.addEventListener('popstate', () => {
  expensePage = repaymentPage = 1;
  ledgerCurrency = '';
  openExpense = location.hash.startsWith('#expense-') ? location.hash.slice(9) : '';
  void render().then(focusPage);
});
void render();
