import { useState } from 'react';
import type { Account, Member } from '@vibe-teacher/shared';
import { apiPut } from '../api/client';
import { Breadcrumb } from '../components/Layout';
import { ErrorBox, Loading } from '../components/Notice';
import { useAuth } from '../context/AuthContext';
import { useApi } from '../hooks/useApi';
import { ko } from '../i18n/ko';

const crumbs = <Breadcrumb items={[{ label: ko.nav.admin, to: '/admin' }, { label: ko.members.nav }]} />;

export function MembersPage() {
  const { me } = useAuth();
  if (me?.mode !== 'supabase' || !me.isAdmin) return <div className="page">{crumbs}<p className="notice">{ko.members.forbidden}</p></div>;
  return <Members />;
}

function Members() {
  const { me } = useAuth();
  const ssh = me?.deployment === 'ssh';
  const members = useApi<Member[]>('/api/members');
  const accounts = useApi<Account[]>(ssh ? null : '/api/members/accounts');
  return <div className="page members-page">{crumbs}<h1>{ko.members.title}</h1><p className="muted">{ko.members.subtitle}</p>
    {ssh && <p className="muted small">{ko.members.sshApprove}</p>}
    {ssh && <p className="muted small">{ko.members.sshAccounts}</p>}
    {members.loading && <Loading />}{members.error && <ErrorBox error={members.error} onRetry={members.reload} />}
    {accounts.error && <ErrorBox error={accounts.error} onRetry={accounts.reload} />}
    {members.data && !members.data.length && <p className="muted">{ko.adminUsage.table.empty}</p>}
    {!!members.data?.length && <div className="table-scroll">
      <table className="table member-table">
        <thead>
          <tr>
            <th scope="col">{ko.adminUsage.table.member}</th>
            <th scope="col" className="member-approve">{ko.members.approve}</th>
            {!ssh && <th scope="col" className="member-os">{ko.members.accounts}</th>}
            <th scope="col" className="member-save"><span className="sr-only">{ko.members.save}</span></th>
          </tr>
        </thead>
        <tbody>{members.data.map((member) => <MemberCard key={`${member.user_id}:${member.approved}:${member.account_ids.join(',')}`} member={member} accounts={accounts.data ?? []} ssh={ssh} onSaved={members.reload} />)}</tbody>
      </table>
    </div>}
  </div>;
}

/** 회원 한 명을 표의 한 줄로 그린다. 고친 줄만 저장 버튼을 강조한다 */
function MemberCard({ member, accounts, ssh, onSaved }: { member: Member; accounts: Account[]; ssh: boolean; onSaved: () => void }) {
  const [approved, setApproved] = useState(member.approved);
  const [ids, setIds] = useState(member.account_ids);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try { await apiPut('/api/members', { userId: member.user_id, approved, accountIds: ids }); onSaved(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const changed = approved !== member.approved || ids.length !== member.account_ids.length || ids.some((id) => !member.account_ids.includes(id));
  return <>
    <tr className={error ? 'has-error' : undefined}>
      <th scope="row" className="member-who">
        <span className="member-email">{member.email}</span>
        {member.is_admin && <span className="pill pill-gray">{ko.login.admin}</span>}
        {!member.approved && !ssh && <span className="pill pill-yellow">{ko.adminUsage.table.pending}</span>}
        <p className="muted small">{ko.members.keyUserId} <code>{member.user_id}</code></p>
      </th>
      <td className="member-approve"><label className="checkbox" data-label={ko.members.approve}><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} /><span className="sr-only">{member.email} {ko.members.approve}</span></label></td>
      {!ssh && <td className="member-os" data-label={ko.members.accounts}><fieldset className="member-accounts"><legend className="sr-only">{member.email} {ko.members.accounts}</legend>
        {!accounts.length && <p className="muted small">{ko.members.noAccounts}</p>}
        {accounts.map((a) => <label className="member-account" key={a.id}><input type="checkbox" checked={ids.includes(a.id)} onChange={(e) => setIds(e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))} />{a.username} <span className="muted small mono">{a.homePath}</span></label>)}
      </fieldset></td>}
      <td className="member-save"><button className={changed ? 'btn btn-small btn-primary' : 'btn btn-small'} disabled={busy} onClick={() => void save()}>{busy ? ko.common.loading : ko.members.save}</button></td>
    </tr>
    {error && <tr className="member-error"><td colSpan={ssh ? 3 : 4}><p role="alert" className="notice notice-error">{error}</p></td></tr>}
  </>;
}
