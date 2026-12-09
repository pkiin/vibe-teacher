import { Navigate, useParams, useSearchParams } from 'react-router';
import type { Account, Project, SessionSummary, UploadStatusResponse } from '@vibe-teacher/shared';
import { useState } from 'react';
import { apiDelete } from '../api/client';
import { RepoLinkPanel } from '../components/RepoLinkPanel';
import { Breadcrumb } from '../components/Layout';
import { ErrorBox, Loading, Notice } from '../components/Notice';
import { KnowledgeList } from '../components/KnowledgeList';
import { RepoWikiView } from '../components/RepoWikiView';
import { SessionRow } from '../components/SessionRow';
import { SessionAnalysisIndex } from '../components/SessionAnalysisTree';
import { Tabs } from '../components/Tabs';
import { useApi } from '../hooks/useApi';
import { ko } from '../i18n/ko';

export function SessionsPage() {
  const { projectId = '' } = useParams();
  return <ProjectSessions key={projectId} projectId={projectId} />;
}

function ProjectSessions({ projectId }: { projectId: string }) {
  const project = useApi<Project>(`/api/projects/${projectId}`);
  const account = useApi<Account>(project.data ? `/api/accounts/${project.data.accountId}` : null, [project.data?.accountId]);
  const sessions = useApi<SessionSummary[]>(`/api/projects/${projectId}/sessions`);
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'sessions' || params.get('tab') === 'knowledge' ? params.get('tab')! : 'wiki';
  const setTab = (t: string) => setParams({ tab: t }, { replace: true });
  const uploaded = project.data?.origin === 'upload';
  // 올린 기록은 올린 본인만 지운다
  const upload = useApi<UploadStatusResponse>(uploaded ? '/api/uploads' : null, [uploaded]);
  const mine = uploaded && upload.data?.accountId === project.data?.accountId;
  const [deleteError, setDeleteError] = useState('');
  const removeSession = async (s: SessionSummary) => {
    if (!window.confirm(ko.upload.deleteSessionConfirm)) return;
    setDeleteError('');
    try { await apiDelete(`/api/uploads/sessions/${encodeURIComponent(s.key)}`); sessions.reload(); project.reload(); } catch (e) { setDeleteError((e as Error).message); }
  };

  if (project.data && project.data.id !== projectId) return <Navigate replace to={{ pathname: `/projects/${project.data.id}`, search: params.toString() }} />;

  return (
    <div className="page">
      <Breadcrumb
        items={[
          { label: ko.accounts.title, to: '/accounts' },
          { label: account.data?.username ?? '…', to: project.data ? `/accounts/${project.data.accountId}` : undefined },
          { label: project.data?.name ?? '…' },
        ]}
      />
      <h1>{project.data?.name ?? ''}</h1>
      <p className="muted mono small">{uploaded && <span className="pill pill-blue">{ko.upload.pill}</span>}{project.data?.rootPath}</p>
      {project.data && uploaded && <RepoLinkPanel project={project.data} onChange={project.reload} />}
      <Tabs
        tabs={[
          { id: 'wiki', label: ko.repo.tab },
          { id: 'sessions', label: ko.repo.sessionsTab, badge: sessions.data?.length },
          { id: 'knowledge', label: ko.repo.knowledgeTab },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'wiki' && (
        <div className="tab-body">
          <SessionAnalysisIndex projectId={projectId} />
          <RepoWikiView key={`${projectId}:${project.data?.repo?.fetchedAt ?? ''}`} projectId={projectId} />
        </div>
      )}
      {tab === 'knowledge' && (
        <div className="tab-body">
          <KnowledgeList projectId={projectId} />
        </div>
      )}
      {tab === 'sessions' && (
        <div className="tab-body">
          {sessions.loading && <Loading />}
          {sessions.error && <ErrorBox error={sessions.error} onRetry={sessions.reload} />}
          {sessions.data && sessions.data.length === 0 && <Notice kind="warn">{ko.sessions.empty}</Notice>}
          {deleteError && <p role="alert" className="notice notice-error">{deleteError}</p>}
          {sessions.data && sessions.data.length > 0 && (
            <div className="table-scroll"><table className="table">
              <thead>
                <tr>
                  <th>{ko.sessions.title}</th>
                  <th>{ko.sessions.startedAt}</th>
                  <th>{ko.sessions.duration}</th>
                  <th className="num">{ko.common.messages}</th>
                  <th className="num">{ko.common.toolCalls}</th>
                  <th>{ko.sessions.models}</th>
                  {mine && <th aria-label={ko.upload.deleteSessionLabel} />}
                </tr>
              </thead>
              <tbody>
                {sessions.data.map((s) => (
                  <SessionRow key={s.key} s={s} deleteColumn={!!mine} {...(mine && s.uploaded ? { onDelete: () => void removeSession(s) } : {})} />
                ))}
              </tbody>
            </table></div>
          )}
        </div>
      )}
    </div>
  );
}
