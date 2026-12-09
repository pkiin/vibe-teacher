import { Link, useParams } from 'react-router';
import type { Account, AccountSummaryResponse, Project } from '@vibe-teacher/shared';
import { Breadcrumb } from '../components/Layout';
import { ErrorBox, Loading, Notice, fmtDate } from '../components/Notice';
import { useApi } from '../hooks/useApi';
import { useAuth } from '../context/AuthContext';
import { ko } from '../i18n/ko';

export function ProjectsPage() {
  const { accountId = '' } = useParams();
  const account = useApi<Account>(`/api/accounts/${accountId}`);
  const projects = useApi<Project[]>(`/api/accounts/${accountId}/projects`);
  const summary = useApi<AccountSummaryResponse>(`/api/accounts/${accountId}/summary`);
  const { me } = useAuth();

  return (
    <div className="page">
      <Breadcrumb items={[{ label: ko.accounts.title, to: '/accounts' }, { label: account.data?.username ?? '…' }]} />
      <div className="page-head">
        <h1>
          {account.data?.username ?? ''} <span className="muted h-sub">{ko.projects.title}</span>
        </h1>
        {me?.canUpload && <Link className="btn" to="/upload">{ko.nav.upload}</Link>}
      </div>
      {account.data?.kind === 'upload' ? (
        <p className="muted">{ko.upload.accountNote} <Link to="/upload">{ko.nav.upload}</Link></p>
      ) : (
        <p className="muted">
          {ko.projects.subtitle} <span className="mono">{account.data?.homePath}</span>
        </p>
      )}
      {projects.loading && <Loading />}
      {projects.error && <ErrorBox error={projects.error} onRetry={projects.reload} />}
      {projects.data && projects.data.length === 0 && (
        <Notice kind="warn">
          {ko.projects.empty} {account.data?.kind === 'upload' ? <Link to="/upload">{ko.nav.upload}</Link> : <Link to="/sources">{ko.nav.sources}</Link>}
        </Notice>
      )}
      {projects.data && projects.data.length > 0 && (
        <div className="table-scroll"><table className="table">
          <thead>
            <tr>
              <th>{ko.projects.title}</th>
              <th>경로</th>
              <th>도구</th>
              <th className="num">{ko.common.sessions}</th>
              <th>{ko.common.lastActivity}</th>
            </tr>
          </thead>
          <tbody>
            {projects.data.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/projects/${p.id}`} className="session-title">
                    {p.name}
                  </Link>
                  {p.origin === 'upload' ? <span className={`pill ${p.repo ? 'pill-green' : 'pill-yellow'}`}>{p.repo ? ko.upload.repo.linked : ko.upload.repo.need}</span>
                    : !p.exists && <span className="pill pill-gray">{ko.projects.folderMissing}</span>}
                </td>
                <td className="mono small">{p.rootPath}</td>
                <td>
                  {p.providers.map((pr) => (
                    <span key={pr} className="pill pill-outline">
                      {ko.provider[pr] ?? pr}
                    </span>
                  ))}
                </td>
                <td className="num">{p.sessionCount}</td>
                <td className="nowrap">{fmtDate(p.lastActivityAt)}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}

      <section className="section">
        <h2>{ko.projects.summaryTitle}</h2>
        {summary.loading && <Loading text={ko.projects.loadSummary} />}
        {summary.error && <ErrorBox error={summary.error} onRetry={summary.reload} />}
        {summary.data && (
          <>
            <div className="stat-row">
              <div className="stat">
                <div className="stat-num">{summary.data.totals.sessions}</div>
                <div className="stat-label">{ko.common.sessions}</div>
              </div>
              <div className="stat">
                <div className="stat-num">{summary.data.totals.humanMessages}</div>
                <div className="stat-label">{ko.common.messages}</div>
              </div>
              <div className="stat">
                <div className="stat-num">{summary.data.totals.filesCreated}</div>
                <div className="stat-label">{ko.built.filesCreated}</div>
              </div>
              <div className="stat">
                <div className="stat-num">{summary.data.totals.filesModified}</div>
                <div className="stat-label">{ko.built.filesModified}</div>
              </div>
              <div className="stat">
                <div className="stat-num">{summary.data.totals.packages}</div>
                <div className="stat-label">{ko.built.packages}</div>
              </div>
              <div className="stat">
                <div className="stat-num">{summary.data.totals.commits}</div>
                <div className="stat-label">{ko.built.commits}</div>
              </div>
            </div>
            {summary.data.topConcepts.length > 0 && (
              <div>
                <h3>{ko.projects.topConcepts}</h3>
                <div className="chips">
                  {summary.data.topConcepts.map((c) => (
                    <span key={c.id} className="chip">
                      {c.name} <span className="muted small">×{c.count}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {summary.data.projects.length > 0 && (
              <div className="table-scroll"><table className="table">
                <thead>
                  <tr>
                    <th>{ko.projects.title}</th>
                    <th className="num">{ko.common.sessions}</th>
                    <th className="num">{ko.common.messages}</th>
                    <th className="num">{ko.built.filesCreated}</th>
                    <th className="num">{ko.built.filesModified}</th>
                    <th className="num">{ko.built.packages}</th>
                    <th className="num">{ko.built.commits}</th>
                    <th>{ko.projects.topConcepts}</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.data.projects.map((r) => (
                    <tr key={r.project.id}>
                      <td>
                        <Link to={`/projects/${r.project.id}`}>{r.project.name}</Link>
                      </td>
                      <td className="num">{r.sessions}</td>
                      <td className="num">{r.humanMessages}</td>
                      <td className="num">{r.filesCreated}</td>
                      <td className="num">{r.filesModified}</td>
                      <td className="num">{r.packages}</td>
                      <td className="num">{r.commits}</td>
                      <td className="small">{r.topConcepts.map((c) => c.name).join(', ')}</td>
                    </tr>
                  ))}
                </tbody>
              </table></div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
