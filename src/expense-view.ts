import { expenseIcon, icon } from './expense-icons.js';
import { escape, formatDate, money, plainAmount, requiredLabel } from './client-format.js';
import { receiptFields } from './receipt-client.js';
import { createExpenseSplitView } from './expense-split-view.js';
import type { Expense, ExpenseFormGroup } from './expense-client.js';

type ExpenseListGroup = Pick<ExpenseFormGroup, 'id' | 'members'> & {
  role: 'member' | 'admin';
  expenses: Expense[];
};

export function expenseList(group: ExpenseListGroup, accountId: string, openExpense: string,
  defaultNotice: string, name: (id: string) => string) {
  return group.expenses.length ? `<ul class="entries" aria-label="Expenses">${group.expenses.map((expense, index) => {
  const { currency, total, allocations, payers } = expense.accounting;
  const paid = payers.filter(payer => payer.amount);
  const contribution = paid.find(payer => payer.user === accountId)?.amount ?? 0;
  const allocation = allocations.find(share => share.user === accountId);
  const impact = contribution - (allocation?.amount ?? 0);
  const payment = total < 0 ? 'received a refund' : 'paid';
  const payer = paid.length === 1 ? `${paid[0].user === accountId ? 'You' : name(paid[0].user)} ${payment}` : `${paid.length} people ${payment}`;
  const symbol = expenseIcon(expense.category, expense.title);
  return `
  <li class="entry expense-row">
    ${index === 0 || group.expenses[index - 1].date !== expense.date
      ? `<time class="expense-date" datetime="${expense.date}">${formatDate(expense.date)}</time>` : ''}
    <details id="expense-${expense.id}" ${openExpense === expense.id ? 'open' : ''}>
      <summary class="expense-summary" aria-label="Details for ${escape(expense.title)}" aria-describedby="paid-${expense.id} impact-${expense.id}">
        <span class="tile-mark expense-icon icon-${symbol}" aria-hidden="true">
          ${icon(symbol)}
        </span>
        <span><strong>${escape(expense.title)}</strong><small id="paid-${expense.id}">${payer} · ${money(total, currency)}</small></span>
        <span id="impact-${expense.id}" class="expense-impact ${impact > 0 ? 'credit' : impact < 0 ? 'debt' : ''}">
          ${impact ? `<small>${impact > 0 ? 'You lent' : 'You borrowed'}</small>
            <strong>${money(Math.abs(impact), currency)}</strong>`
            : allocation || contribution ? 'Your share paid' : 'Not involved'}
        </span>
      </summary>
      <div class="expense-details">
      <p>Recorded by ${name(expense.creatorId)} · ${escape(expense.category)}</p>
      <dl class="detail-list"><dt>Paid</dt><dd>${expense.accounting.payers.map(share => name(share.user) + ' · ' + money(share.amount, expense.accounting.currency)).join('<br>')}</dd>
      <dt>Saved shares</dt><dd>${expense.allocations.map(share => `
        <span>${name(share.user)} · ${plainAmount(share.amount, expense.currency)} ${expense.currency}</span>`).join('<br>')}</dd></dl>
      <p><a data-nav href="/groups/${group.id}/balances">View group balances</a></p>
      ${expense.conversion ? `<p>Original amount ${plainAmount(expense.total, expense.currency)} ${expense.currency}</p>
        <p>Converted amount ${plainAmount(total, currency)} ${currency}</p>
        <p>${escape(expense.conversion.source)} · Exchange rate 1 ${expense.conversion.from} = ${escape(expense.conversion.rate)} ${expense.conversion.to} · ${formatDate(expense.conversion.date)}</p>` : ''}
      ${expense.receiptId ? `<p><a href="/api/groups/${group.id}/receipts/${expense.receiptId}" target="_blank" rel="noopener">View receipt</a></p>` : ''}
      ${expense.repeat ? `<p>Repeats ${expense.repeat}.</p>` : ''}
      <button type="button" class="subtle" data-action="expense-history" data-id="${expense.id}">View history</button>
      ${group.role === 'admin' ? `<form data-form="default-split" data-id="${expense.id}">
        <button class="subtle">Use this split by default</button>
        <p class="error" role="alert" data-error hidden></p>
        ${openExpense === expense.id && defaultNotice ? `<p role="status">${escape(defaultNotice)}</p>` : ''}
      </form>` : ''}
      <h3>Comments</h3>
      ${expense.comments.length ? `<ul class="lines comments">${expense.comments.map(comment => `
        <li><div><strong>${name(comment.creatorId)}</strong><p>${escape(comment.text)}</p>
          ${comment.mentions.map(user => '<small>@' + name(user) + '</small>').join(' ')}</div></li>`).join('')}</ul>` : ''}
      <form data-form="comment" data-id="${expense.id}">
        <label>${requiredLabel('Comment')}<textarea name="text" required maxlength="2000" rows="2"></textarea></label>
        <details><summary>Mention someone</summary>
          ${group.members.filter(member => member.active && member.id !== accountId).map(member => `
            <label class="checkbox"><input type="checkbox" name="mentions" value="${member.id}"
              aria-label="Mention ${escape(member.name)}"> ${escape(member.name)}</label>`).join('')}
        </details>
        <p class="error" role="alert" data-error hidden></p>
        <button type="submit">Post comment</button>
      </form>
    ${expense.creatorId === accountId ? `<div class="entry-actions">
      <button class="subtle" data-action="edit-expense" data-id="${expense.id}" aria-label="Edit ${escape(expense.title)}">Edit</button>
      <button class="subtle danger" data-action="delete-expense" data-id="${expense.id}" aria-label="Delete ${escape(expense.title)}">Delete</button>
    </div>` : ''}
      </div>
    </details>
  </li>`; }).join('')}</ul>` : '<p class="empty">No expenses yet.</p>';
}

type ExpenseFormViewHelpers = {
  escape: (value: string) => string;
  plainAmount: (value: number, currency?: string) => string;
  currencyOptions: (selected: string) => string;
  today: () => string;
};

export function createExpenseFormView({ escape, plainAmount, currencyOptions, today }: ExpenseFormViewHelpers) {
  const { itemRow, renderSplitControls } = createExpenseSplitView(escape, plainAmount);

  function renderExpenseForm(group: ExpenseFormGroup, ledgerCurrency: string, expense?: Expense) {
    const currency = expense?.currency ?? ledgerCurrency;
    const defaults = !expense ? group.defaultSplit : null;
    const activeDefaults = defaults?.participants.filter(share => group.members.some(member => member.id === share.user && member.active)) ?? [];
    const useDefaults = !!defaults && defaults.mode !== 'itemized' && activeDefaults.length > 0 &&
      (activeDefaults.length === defaults.participants.length || ['equal', 'shares'].includes(defaults.mode));
    const mode = expense?.mode ?? (useDefaults ? defaults.mode : 'equal');
    return `
      <form novalidate data-form="expense" data-id="${expense?.id ?? ''}" data-key="${crypto.randomUUID()}">
        ${expense ? `<input type="hidden" name="revision" value="${expense.revision}">` : ''}
        <label>${requiredLabel('Expense name')}<input name="title" maxlength="120" value="${escape(expense?.title ?? '')}" required></label>
        <label><span class="amount-label">${requiredLabel('Total amount')}<small id="expense-currency-note" aria-hidden="true"></small></span>
          <input name="total" inputmode="decimal" aria-describedby="expense-currency-note" value="${expense ? plainAmount(expense.total, currency) : ''}" required></label>
        <p class="hint" data-expense-summary></p>
        <label>${requiredLabel('Date')}<input type="date" name="date" min="0001-01-01" max="9999-12-31" value="${expense?.date ?? today()}" required></label>
        <fieldset data-participants><legend>Participants</legend>
          <p class="hint" id="split-hint" hidden></p>
          <div class="expense-participants">
            ${group.members.filter(member => member.active || expense?.participants.some(share => share.user === member.id)).map(member => {
              const share = (expense?.participants ?? (useDefaults ? activeDefaults : [])).find(participant => participant.user === member.id);
              const value = share ? mode === 'shares' ? String(share.amount) : plainAmount(share.amount, mode === 'percentage' ? 'INR' : currency) : '';
              return `<div class="person-field">
                <label class="checkbox"><input type="checkbox" name="included:${member.id}" aria-label="Include ${escape(member.name)}" ${share || (!expense && !useDefaults && member.active) ? 'checked' : ''}> ${escape(member.name)}</label>
                <label hidden>${requiredLabel('<span data-share-unit></span>')}
                  <input name="share:${member.id}" inputmode="decimal" value="${value}" data-share="Share for ${escape(member.name)}" hidden>
                </label>
              </div>`;
            }).join('')}
          </div>
        </fieldset>
        <details class="form-options">
          <summary>Change expense details</summary>
          ${expense?.conversion ? `<input type="hidden" name="currency" value="${currency}"><p>Original currency ${currency}</p>`
            : `<label>Expense currency<select name="currency">${currencyOptions(currency)}</select></label>`}
          <details data-payers><summary>Payers</summary>
            <fieldset aria-label="Payers">
              <p class="hint">${expense ? 'Payer amounts must add up to the total.' : 'You cover the rest.'}</p>
              ${group.members.filter(member => member.active || expense?.payers.some(payer => payer.user === member.id)).map(member => {
                const paid = expense?.payers.find(payer => payer.user === member.id);
                return `<label class="person-field">${escape(member.name)}
                  <input aria-label="Paid by ${escape(member.name)}" name="paid:${member.id}" inputmode="decimal" value="${paid ? plainAmount(paid.amount, currency) : ''}">
                </label>`;
              }).join('')}
            </fieldset>
            <p class="hint" aria-live="polite" data-payer-summary hidden></p>
          </details>
        </details>
        ${renderSplitControls(group, mode, currency, expense)}
        <details class="form-options"><summary>More options</summary>
          ${receiptFields(expense?.receiptId)}
          <label>Category<input name="category" maxlength="120" value="${escape(expense?.category === 'Uncategorized' ? '' : expense?.category ?? '')}"></label>
          ${!expense || expense.repeat ? `<label>Repeat
            <select name="repeat"><option value="">Does not repeat</option>
              ${['weekly', 'monthly'].filter(cadence => !expense || expense.repeat === cadence).map(cadence => `
                <option value="${cadence}" ${expense ? 'selected' : ''}>${cadence === 'weekly' ? 'Weekly' : 'Monthly'}</option>`).join('')}
            </select>
          </label>` : ''}
          <details><summary>Details about rounding</summary><p>Extra minor units go to the largest fractional shares. Ties follow a fixed order for each group.</p></details>
          <details><summary>Record a refund</summary>
            <p>Use negative amounts for the total, payers and exact shares.</p>
          </details>
        </details>
        <p id="expense-error" class="error" role="alert" data-error hidden></p>
        <div class="actions"><button class="primary">Save expense</button><button type="button" data-action="close-dialog">Cancel</button></div>
      </form>`;
  }

  return { itemRow, renderExpenseForm };
}
