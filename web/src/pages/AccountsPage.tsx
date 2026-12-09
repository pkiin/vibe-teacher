import { useEffect } from 'react';
import { Link, useNavigate } from 'react-router';
import type { Account } from '@vibe-teacher/shared';
import { AccountCard } from '../components/AccountCard';
import { Breadcrumb } from '../components/Layout';
import { ErrorBox, Loading, Notice } from '../components/Notice';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { ko } from '../i18n/ko';

export function AccountsPage() {
  const { data, error, loading, reload } = useApi<Account[]>('/api/accounts');
  const navigate = useNavigate();
  const { me } = useAuth();
  const readable = (data ?? []).filter((a) => a.readable === 'ok');

  useEffect(() => {
    if (data && data.length === 1 && readable.length === 1 && readable[0]) navigate(`/accounts/${readable[0].id}`, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data]);

  return (
    <div className="page">
      <Breadcrumb items={[{ label: ko.accounts.title }]} />
      <div className="page-head">
        <h1>{ko.accounts.title}</h1>
        {me?.canUpload && <Link className="btn" to="/upload">{ko.nav.upload}</Link>}
      </div>
      {loading && <Loading />}
      {error && <ErrorBox error={error} onRetry={reload} />}
      {data && readable.length === 0 && <Notice kind="warn">{me?.canUpload && !me.canManageInstallation ? ko.upload.emptyStart : ko.accounts.empty}</Notice>}
      {data && me?.canUpload && readable.length > 0 && !data.some((a) => a.kind === 'upload') && <p className="muted">{ko.upload.emptyStart}</p>}
      <div className="card-grid">{data?.map((a) => <AccountCard key={a.id} account={a} />)}</div>
    </div>
  );
}
