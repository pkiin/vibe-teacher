import { useState, type FormEvent } from 'react';
import type { Project, UploadStatusResponse } from '@vibe-teacher/shared';
import { api, apiPost, apiPut } from '../api/client';
import { useApi } from '../hooks/useApi';
import { ko } from '../i18n/ko';
import { fmtBytes } from '../lib/upload';
import { fmtDate } from './Notice';

const t = ko.upload.repo;

/**
 * 올린 기록 프로젝트에 코드를 붙인다. 올린 본인에게만 보인다.
 * 저장소 주소를 넣으면 서버가 그 주소의 압축 파일을 받아 풀어 두고, 주소 대신 코드 zip 파일을 올릴 수도 있다.
 * 어느 쪽이든 레포 위키는 서버에 풀어 둔 사본만 읽는다.
 * 비공개 저장소는 액세스 토큰을 함께 보낸다. 토큰은 요청 본문으로만 보내고 브라우저에도 서버에도 저장하지 않으므로,
 * 다시 받을 때는 다시 묻는다.
 */
export function RepoLinkPanel({ project, onChange }: { project: Project; onChange: () => void }) {
  const status = useApi<UploadStatusResponse>('/api/uploads');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  /** 토큰으로 받은 저장소를 다시 받으려고 토큰을 묻는 중 */
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  /** zip 파일을 올리고 푸는 중 (busy 와 함께 켜진다) */
  const [zipping, setZipping] = useState(false);
  const [error, setError] = useState('');
  if (project.origin !== 'upload' || !status.data || status.data.accountId !== project.accountId) return null;
  const canFetch = status.data.enabled;
  const maxZip = status.data.limits.maxRepoZipBytes;
  const repo = project.repo;
  const secret = token.trim();

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true); setError('');
    try { await work(); onChange(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); setZipping(false); }
  };
  // 받아 온 뒤에는 화면에 토큰을 남기지 않는다 (실패하면 고쳐서 다시 시도할 수 있게 둔다)
  const done = () => { setUrl(''); setToken(''); setAsking(false); };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url.trim()) void run(() => apiPut<Project>(`/api/projects/${project.id}/repo-link`, { url: url.trim(), ...(secret ? { token: secret } : {}) }).then(done));
  };
  const refresh = () => void run(() => apiPost<Project>(`/api/projects/${project.id}/repo-link/refresh`, secret ? { token: secret } : {}).then(done));
  const unlink = () => {
    if (window.confirm(t.unlinkConfirm)) void run(() => api(`/api/projects/${project.id}/repo-link`, { method: 'DELETE' }).then(done));
  };
  const uploadZip = (file: File | undefined) => {
    if (!file) return;
    // 서버도 같은 상한에서 멈추지만, 큰 파일을 다 올린 뒤에 알리지 않도록 먼저 본다
    if (maxZip && file.size > maxZip) { setError(t.zipTooLarge(fmtBytes(maxZip))); return; }
    setZipping(true);
    void run(() => api<Project>(`/api/projects/${project.id}/repo-archive?name=${encodeURIComponent(file.name)}`, { method: 'PUT', headers: { 'content-type': 'application/octet-stream' }, body: file }).then(done));
  };
  const tokenInput = (
    <label className="field">{t.tokenLabel}
      <input type="password" value={token} maxLength={255} onChange={(e) => setToken(e.target.value)} placeholder={t.tokenPlaceholder} disabled={busy || !canFetch} autoComplete="off" spellCheck={false} />
    </label>
  );
  // 고르면 바로 올린다. 입력 칸은 화면에서만 가려 키보드로도 고를 수 있게 둔다
  const zipButton = (label: string) => (
    <label className={`btn${busy || !canFetch ? ' btn-disabled' : ''}`}>
      {zipping ? t.zipUploading : label}
      <input type="file" className="sr-only" accept=".zip,application/zip" disabled={busy || !canFetch} onChange={(e) => { uploadZip(e.target.files?.[0]); e.target.value = ''; }} />
    </label>
  );

  return (
    <section className="card repo-link" aria-label={t.title}>
      <div className="card-head">
        <span className="card-title">{t.title}</span>
        <span className={`pill ${repo ? 'pill-green' : 'pill-yellow'}`}>{repo ? t.linked : t.need}</span>
      </div>
      {repo ? (
        <>
          {repo.url
            ? <p><a href={repo.url} target="_blank" rel="noreferrer noopener" className="mono">{repo.url}</a></p>
            : <p className="mono">{repo.archiveName ?? 'zip'}</p>}
          <p className="small muted meta-line">
            {repo.ref && <span>{t.branch} <span className="mono">{repo.ref}</span></span>}
            {repo.head && <span>{t.commit} <span className="mono">{repo.head.slice(0, 12)}</span></span>}
            <span>{repo.url ? t.info(repo.files, fmtDate(repo.fetchedAt)) : t.zipInfo(repo.files, fmtDate(repo.fetchedAt))}</span>
            {repo.skipped > 0 && <span>{t.skipped(repo.skipped)}</span>}
            {repo.tokenUsed && <span>{t.tokenUsed}</span>}
            {!repo.url && <span>{t.zipUsed}</span>}
          </p>
          <p className="small muted">{repo.url ? t.after : t.afterZip} {t.privacy}{repo.tokenUsed ? ` ${t.privateNote}` : ''}</p>
          {asking ? (
            <form onSubmit={(e) => { e.preventDefault(); if (secret) refresh(); }} className="form-grid repo-token">
              <p className="small muted">{t.tokenAgain}</p>
              {tokenInput}
              <div className="upload-actions">
                <button type="submit" className="btn btn-primary" disabled={busy || !canFetch || !secret}>{busy ? t.linking : t.refresh}</button>
                <button type="button" className="btn" disabled={busy} onClick={() => { setAsking(false); setToken(''); setError(''); }}>{t.cancel}</button>
              </div>
            </form>
          ) : (
            <div className="upload-actions">
              {repo.url
                ? <button type="button" className="btn" disabled={busy || !canFetch} onClick={() => (repo.tokenUsed ? setAsking(true) : refresh())}>{busy ? t.linking : t.refresh}</button>
                : zipButton(t.zipAgain)}
              <button type="button" className="btn btn-danger" disabled={busy} onClick={unlink}>{t.unlink}</button>
            </div>
          )}
        </>
      ) : (
        <form onSubmit={submit} className="form-grid">
          <p className="muted">{t.intro}</p>
          <label className="field">{t.label}
            <input value={url} maxLength={500} onChange={(e) => setUrl(e.target.value)} placeholder={t.placeholder} disabled={busy || !canFetch} inputMode="url" autoComplete="off" spellCheck={false} />
          </label>
          <p className="small muted">{t.hint} {t.privacy}</p>
          <details className="repo-token">
            <summary>{t.privateTitle}</summary>
            <p className="small muted">{t.tokenHelp}</p>
            {tokenInput}
            <ul className="small muted">
              <li>{t.tokenGithub}</li>
              <li>{t.tokenGitlab}</li>
            </ul>
            <p className="small muted">{t.tokenNote} {t.privateNote}</p>
          </details>
          <div className="upload-actions"><button type="submit" className="btn btn-primary" disabled={busy || !canFetch || !url.trim()}>{busy && !zipping ? t.linking : t.link}</button></div>
          <details className="repo-token">
            <summary>{t.zipTitle}</summary>
            <p className="small muted">{t.zipHelp(fmtBytes(maxZip))}</p>
            <div className="upload-actions">{zipButton(t.zipPick)}</div>
          </details>
          {!canFetch && status.data.reason && <p className="small muted">{status.data.reason}</p>}
        </form>
      )}
      {error && <p role="alert" className="notice notice-error">{error}</p>}
    </section>
  );
}
