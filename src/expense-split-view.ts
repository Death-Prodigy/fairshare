import { requiredLabel } from './client-format.js';
import type { Expense, ExpenseFormGroup, ExpenseMode } from './expense-client.js';
import type { Item } from './ledger.js';

export const modes: Record<ExpenseMode, string> = {
  equal: 'Equal', exact: 'Exact amounts', percentage: 'Percentage', shares: 'Units', adjustment: 'Adjustments', itemized: 'Items'
};

function modeOption(value: ExpenseMode, selected: ExpenseMode) {
  return `<option value="${value}" ${value === selected ? 'selected' : ''}>${modes[value]}</option>`;
}

export function createExpenseSplitView(escape: (value: string) => string, plainAmount: (value: number, currency?: string) => string) {
  function itemRow(group: ExpenseFormGroup, item?: Item, currency = 'INR') {
    return `<fieldset data-item><legend>Item</legend>
      <div class="form-pair">
        <label>${requiredLabel('Item name')}<input name="item-title" required maxlength="120" value="${escape(item?.title ?? '')}"></label>
        <label>${requiredLabel('Item amount')}<input name="item-amount" required inputmode="decimal" value="${item ? plainAmount(item.amount, currency) : ''}"></label>
      </div>
      ${group.members.filter(member => member.active || item?.users.includes(member.id)).map(member => `
        <label class="checkbox"><input type="checkbox" name="item-user" value="${member.id}"
          ${item?.users.includes(member.id) ? 'checked' : ''}> ${escape(member.name)}</label>`).join('')}
      <button type="button" class="subtle danger" data-action="remove-item">Remove item</button>
    </fieldset>`;
  }

  function renderSplitControls(group: ExpenseFormGroup, mode: ExpenseMode, currency: string, expense?: Expense) {
    return `<details class="form-options" data-change-split><summary>Change split</summary>
          <label>Split method<select name="mode">${['equal', 'percentage', 'shares', 'exact'].map(value =>
            modeOption(value as ExpenseMode, mode)).join('')}
            <optgroup label="Advanced splits">${modeOption('adjustment', mode)}${modeOption('itemized', mode)}</optgroup>
          </select></label>
          <fieldset data-items hidden><legend>Items and charges</legend>
            <div data-item-list>${expense?.items.length ? expense.items.map(item => itemRow(group, item, currency)).join('') : itemRow(group)}</div>
            <button type="button" data-action="add-item">Add item</button>
            <div class="form-pair">
              ${(['tax', 'tip', 'discount'] as const).map(field => `<label>${field[0].toUpperCase() + field.slice(1)}
                <input name="${field}" inputmode="decimal" value="${expense?.[field] ? plainAmount(expense[field], currency) : ''}"></label>`).join('')}
            </div>
          </fieldset>
        </details>`;
  }

  return { itemRow, renderSplitControls };
}
