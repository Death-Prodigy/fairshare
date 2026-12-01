import { escape, money } from './client-format.js';

export type Member = { id: string; name: string; role: 'member' | 'admin'; active: boolean };

export const isInvitationPath = (path: string) => path.startsWith('/invite/');

export function memberControls(members: Member[]) {
  return `<ul class="lines">${members.filter(member => member.active).map(member => `
      <li><div><strong>${escape(member.name)}</strong> · ${member.role}
        <form data-form="member-role" data-id="${member.id}">
          <input type="hidden" name="role" value="${member.role === 'admin' ? 'member' : 'admin'}">
          <button class="subtle">Make ${escape(member.name)} ${member.role === 'admin' ? 'member' : 'admin'}</button>
          <p class="error" role="alert" data-error hidden></p>
        </form>
        <button class="subtle danger" data-action="remove-member" data-id="${member.id}">Remove ${escape(member.name)}</button>
      </div></li>`).join('')}</ul>`;
}

export function invitationControls() {
  return `<section class="panel">
  <h2>Invite friends</h2>
  <form data-form="invite">
    <div class="actions"><button>Create invite link</button></div>
    <p class="error" role="alert" data-error hidden></p>
    <p id="invite-status" role="status" hidden></p>
    <div id="invite-result" hidden>
      <label>Invite link<input readonly id="invite-link"></label>
      <p class="hint">The link expires in 7 days.</p>
      <div class="actions"><button type="button" data-action="copy-invite">Copy link</button></div>
    </div>
    <div class="actions"><button type="button" class="subtle danger" data-action="revoke-invites">Revoke all links</button></div>
  </form>
</section>`;
}

export function invitationPage() {
  return `<section class="panel single-panel"><h1>Group invitation</h1>
    <form data-form="join"><p class="error" role="alert" data-error hidden></p><button class="primary">Join group</button></form></section>`;
}

type Dependencies = {
  request: <T>(path: string, method?: string, payload?: unknown) => Promise<T>;
  go: (path: string) => void;
  openDialog: (title: string, contents: string) => void;
  notify: (form: HTMLElement, message: string) => void;
  membershipChanged: (notice: string) => Promise<void>;
};

export function createMembershipActions({ request, go, openDialog, notify, membershipChanged }: Dependencies) {
  return {
    async join() {
      const joined = await request<{ id: string }>('/join', 'POST', { token: location.pathname.slice(8) });
      go('/groups/' + joined.id);
    },
    async createInvite(path: string, form: HTMLFormElement) {
      const { token } = await request<{ token: string }>(path + '/invites', 'POST', {});
      form.querySelector<HTMLInputElement>('#invite-link')!.value = location.origin + '/invite/' + token;
      form.querySelector<HTMLElement>('#invite-result')!.hidden = false;
      form.querySelector<HTMLElement>('#invite-status')!.hidden = true;
      form.querySelector<HTMLElement>('[data-action="copy-invite"]')!.textContent = 'Copy link';
    },
    async changeRole(path: string, form: HTMLFormElement, data: FormData) {
      await request(path + '/members/' + form.dataset.id, 'PATCH', Object.fromEntries(data));
      await membershipChanged('');
    },
    async removeMember(path: string, form: HTMLFormElement, members: Member[]) {
      await request(path + '/members/' + form.dataset.id, 'DELETE');
      await membershipChanged(members.find(member => member.id === form.dataset.id)!.name + ' removed.');
    },
    confirmRemoval(members: Member[], id: string, ledgers: Record<string, { balances: Record<string, number> }>) {
      const name = members.find(member => member.id === id)!.name;
      const outstanding = Object.entries(ledgers).flatMap(([currency, { balances }]) => {
        const amount = balances[id] ?? 0;
        return amount ? [`<li>${escape(name)} ${amount < 0 ? 'owes' : 'is owed'} ${money(Math.abs(amount), currency)} (${currency}).</li>`] : [];
      });
      openDialog('Remove ' + name, `
        <form data-form="remove-member" data-id="${id}">
          ${outstanding.length ? `<div><strong>Outstanding balance</strong><ul>${outstanding.join('')}</ul></div>` : ''}
          <p>Removing a member revokes current invite links and stops expenses that repeat with them. Their recorded expenses and balances stay in the group.</p>
          <p class="error" role="alert" data-error hidden></p>
          <div class="actions"><button class="danger">Confirm removal</button>
            <button type="button" data-action="close-dialog" autofocus>Cancel</button></div>
        </form>`);
    },
    async copyInvite(target: HTMLElement) {
      const input = document.querySelector<HTMLInputElement>('#invite-link')!;
      try {
        await navigator.clipboard.writeText(input.value);
        target.textContent = 'Link copied';
      } catch {
        input.select();
      }
    },
    async revokeInvites(groupId: string, target: HTMLElement) {
      const form = target.closest('form')!;
      target.setAttribute('disabled', '');
      try {
        await request('/groups/' + groupId + '/invites', 'DELETE');
        form.querySelector<HTMLElement>('#invite-result')!.hidden = true;
        const status = form.querySelector<HTMLElement>('#invite-status')!;
        status.textContent = 'Invite links revoked.';
        status.hidden = false;
      } catch (error) {
        notify(form, (error as Error).message);
      } finally {
        target.removeAttribute('disabled');
      }
    },
  };
}
