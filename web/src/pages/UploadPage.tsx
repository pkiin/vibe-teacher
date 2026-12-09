import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { Link } from 'react-router';
import { UPLOAD_LOCATIONS, type UploadFileResult, type UploadStatusResponse } from '@vibe-teacher/shared';
import { api, ApiError, apiDelete, apiPost } from '../api/client';
import { Breadcrumb } from '../components/Layout';
import { ErrorBox, Loading, Notice } from '../components/Notice';
import { useApi } from '../hooks/useApi';
import { ko } from '../i18n/ko';
import { filesFromDrop, filesFromInput, fmtBytes, planUpload, type PickedFile } from '../lib/upload';
import { expandZips } from '../lib/zip';

const t = ko.upload;
type Os = 'windows' | 'mac' | 'linux';

function guessOs(): Os {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /Windows/i.test(ua) ? 'windows' : /Mac/i.test(ua) ? 'mac' : 'linux';
}

/** 도구별 기록 폴더 위치와 숨김 폴더를 여는 방법 */
export function UploadLocations({ initialOs }: { initialOs?: Os }) {
  const [os, setOs] = useState<Os>(initialOs ?? guessOs());
  const [copied, setCopied] = useState('');
  const copy = (path: string) => void navigator.clipboard.writeText(path).then(() => setCopied(path)).catch(() => setCopied(''));
  return (
    <section className="card upload-where">
      <h2>{t.whereTitle}</h2>
      <p className="muted">{t.whereNote}</p>
      <div className="upload-os" role="group" aria-label="OS">
        {(['windows', 'mac', 'linux'] as Os[]).map((id) => (
          <button key={id} type="button" className={`btn btn-small${os === id ? ' btn-primary' : ''}`} aria-pressed={os === id} onClick={() => setOs(id)}>{t.os[id]}</button>
        ))}
      </div>
      <div className="table-scroll"><table className="table">
        <thead><tr><th>{t.tool}</th><th>{t.folder}</th><th /></tr></thead>
        <tbody>
          {UPLOAD_LOCATIONS.map((row) => (
            <tr key={row.provider}>
              <td>{ko.provider[row.provider] ?? row.provider}</td>
              <td className="mono small">{row[os]}</td>
              <td><button type="button" className="btn btn-small" onClick={() => copy(row[os])}>{copied === row[os] ? ko.common.copied : t.copyPath}</button></td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <p className="small muted">{t.hidden[os]}</p>
    </section>
  );
}

interface Outcome {
  stored: number;
  skipped: { path: string; reason: string }[];
  stopped?: string;
}

export function UploadPage() {
  const status = useApi<UploadStatusResponse>('/api/uploads');
  const [picked, setPicked] = useState<PickedFile[] | null>(null);
  const [off, setOff] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState(false);
  /** 읽지 못한 zip 파일 이름 */
  const [zipFailed, setZipFailed] = useState<string[]>([]);
  const [progress, setProgress] = useState<{ done: number; total: number; refreshing?: boolean } | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [dragging, setDragging] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  // React 는 webkitdirectory 속성을 모르므로 직접 붙인다
  useEffect(() => { folderInput.current?.setAttribute('webkitdirectory', ''); }, [status.data?.enabled]);
  useEffect(() => () => abort.current?.abort(), []);

  const limits = status.data?.limits;
  const plan = useMemo(() => (picked && limits ? planUpload(picked, limits.maxFileBytes) : null), [picked, limits]);
  const chosen = plan ? plan.items.filter((item) => !off.has(item.group)) : [];
  const busy = !!progress;

  /** 고른 것을 목록으로 만든다. 직접 고른 zip 파일은 그 안의 파일들로 바꾼다 */
  const choose = async (files: PickedFile[] | Promise<PickedFile[]>) => {
    setOff(new Set()); setOutcome(null); setError(''); setMessage(''); setZipFailed([]);
    setReading(true);
    try {
      const expanded = await expandZips(await files);
      setPicked(expanded.files);
      setZipFailed(expanded.failed);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setReading(false);
    }
  };
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!busy) void choose(filesFromDrop(e.dataTransfer));
  };

  const upload = async () => {
    if (!chosen.length) return;
    const controller = new AbortController();
    abort.current = controller;
    const result: Outcome = { stored: 0, skipped: [] };
    setOutcome(null); setError('');
    setProgress({ done: 0, total: chosen.length });
    try {
      for (const [index, item] of chosen.entries()) {
        if (controller.signal.aborted) { result.stopped = t.stopped; break; }
        try {
          // zip 안의 파일은 여기서 하나씩 푼다
          const res = await api<UploadFileResult>(`/api/uploads/files?path=${encodeURIComponent(item.path)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: await item.blob(), signal: controller.signal });
          if (res.status === 'stored') result.stored += 1;
          else result.skipped.push({ path: item.path, reason: res.reason });
        } catch (e) {
          if (controller.signal.aborted) { result.stopped = t.stopped; break; }
          // 용량 초과·권한 문제는 남은 파일도 같으므로 멈춘다
          if (e instanceof ApiError && [401, 403, 413].includes(e.status)) { result.stopped = e.message; break; }
          result.skipped.push({ path: item.path, reason: (e as Error).message || t.failed });
        }
        setProgress({ done: index + 1, total: chosen.length });
      }
      if (result.stored) {
        setProgress((p) => (p ? { ...p, refreshing: true } : p));
        await apiPost('/api/uploads/refresh', {});
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      abort.current = null;
      setProgress(null);
      setOutcome(result);
      setPicked(null);
      status.reload();
    }
  };

  const removeAll = async () => {
    if (!window.confirm(t.deleteAllConfirm)) return;
    setError(''); setMessage('');
    try { await apiDelete('/api/uploads'); setMessage(t.deleted); setOutcome(null); status.reload(); } catch (e) { setError((e as Error).message); }
  };

  return (
    <div className="page upload-page">
      <Breadcrumb items={[{ label: ko.accounts.title, to: '/accounts' }, { label: t.title }]} />
      <h1>{t.title}</h1>
      <p>{t.intro}</p>
      <p className="small muted">{t.privacy}</p>
      {status.loading && !status.data && <Loading />}
      {status.error && <ErrorBox error={status.error} onRetry={status.reload} />}
      {status.data && !status.data.enabled && <Notice kind="warn">{t.unavailable}{status.data.reason ? `: ${status.data.reason}` : ''}</Notice>}

      {status.data?.enabled && limits && (
        <>
          <UploadLocations />
          <section className="card upload-pick">
            <h2>{t.pickTitle}</h2>
            <div className={`upload-drop${dragging ? ' upload-drop-over' : ''}`} onDragOver={(e) => { e.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)} onDrop={drop}>
              <div className="upload-buttons">
                <label className={`btn btn-primary${busy ? ' btn-disabled' : ''}`}>
                  {t.pickFolder}
                  <input ref={folderInput} type="file" multiple className="sr-only" disabled={busy} onChange={(e) => { void choose(filesFromInput(e.target.files)); e.target.value = ''; }} />
                </label>
                <label className={`btn${busy ? ' btn-disabled' : ''}`}>
                  {t.pickFiles}
                  <input type="file" multiple className="sr-only" accept=".jsonl,.json,.zip" disabled={busy} onChange={(e) => { void choose(filesFromInput(e.target.files)); e.target.value = ''; }} />
                </label>
              </div>
              <p className="muted small">{t.dropHint}</p>
            </div>
            <p className="small muted">{t.pickNote} {t.fileLimit(fmtBytes(limits.maxFileBytes))}</p>
            {reading && <Loading text={t.reading} />}
            {zipFailed.length > 0 && <Notice kind="warn">{t.zipFailed(zipFailed.join(', '))}</Notice>}

            {plan && !busy && (
              <div className="upload-plan" role="status">
                {plan.items.length === 0 ? <Notice kind="warn">{t.nothing}</Notice> : (
                  <>
                    <p><strong>{t.found(plan.items.length, fmtBytes(plan.items.reduce((n, i) => n + i.size, 0)))}</strong></p>
                    <div className="table-scroll"><table className="table">
                      <thead><tr><th>{t.include}</th><th>{t.group}</th><th className="num">{t.files}</th><th className="num">{t.size}</th></tr></thead>
                      <tbody>
                        {plan.groups.map((g) => (
                          <tr key={g.name}>
                            <td><input type="checkbox" aria-label={`${t.include}: ${g.name}`} checked={!off.has(g.name)} onChange={(e) => setOff((prev) => { const next = new Set(prev); if (e.target.checked) next.delete(g.name); else next.add(g.name); return next; })} /></td>
                            <td className="mono small">{g.name}</td>
                            <td className="num">{g.count}</td>
                            <td className="num">{fmtBytes(g.bytes)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table></div>
                  </>
                )}
                <p className="small muted">
                  {plan.ignored > 0 && <span>{t.ignored(plan.ignored)} </span>}
                  {plan.tooLarge > 0 && <span>{t.tooLarge(plan.tooLarge, fmtBytes(limits.maxFileBytes))}</span>}
                </p>
                <div className="upload-actions">
                  <button type="button" className="btn btn-primary" disabled={!chosen.length} onClick={() => void upload()}>{t.start(chosen.length)}</button>
                  <button type="button" className="btn" onClick={() => setPicked(null)}>{t.clear}</button>
                </div>
              </div>
            )}

            {progress && (
              <div className="work-progress" role="status" aria-live="polite">
                <div className="work-heading"><strong>{progress.refreshing ? t.refreshing : t.uploading(progress.done, progress.total)}</strong></div>
                <progress max={progress.total} value={progress.done} aria-label={t.title} />
                {!progress.refreshing && <div className="work-footer"><button type="button" className="btn btn-small" onClick={() => abort.current?.abort()}>{t.stop}</button></div>}
              </div>
            )}

            {outcome && (
              <div className="upload-result">
                <Notice kind={outcome.stored ? 'success' : 'warn'}>{t.done(outcome.stored, outcome.skipped.length)}{outcome.stopped ? ` (${outcome.stopped})` : ''}</Notice>
                {outcome.stored > 0 && <p><Link className="btn btn-primary" to={`/accounts/${status.data.accountId}`}>{t.open}</Link> <span className="small muted">{t.next}</span></p>}
                {outcome.skipped.length > 0 && (
                  <details className="evidence">
                    <summary>{t.skippedTitle} ({outcome.skipped.length})</summary>
                    <ul>{outcome.skipped.slice(0, 200).map((s) => <li key={s.path}><span className="mono small">{s.path}</span>: {s.reason}</li>)}</ul>
                  </details>
                )}
              </div>
            )}
          </section>
        </>
      )}

      {status.data && (status.data.fileCount > 0 || status.data.enabled) && (
        <section className="card upload-usage">
          <h2>{t.usageTitle}</h2>
          <p>{status.data.limits.maxTotalBytes ? t.usage(fmtBytes(status.data.usedBytes), fmtBytes(status.data.limits.maxTotalBytes)) : fmtBytes(status.data.usedBytes)}</p>
          {status.data.limits.maxTotalBytes > 0 && <progress max={status.data.limits.maxTotalBytes} value={status.data.usedBytes} aria-label={t.usageTitle} />}
          {status.data.fileCount > 0 && (
            <div className="upload-actions">
              <Link className="btn" to={`/accounts/${status.data.accountId}`}>{t.open}</Link>
              <button type="button" className="btn btn-danger" disabled={busy} onClick={() => void removeAll()}>{t.deleteAll}</button>
            </div>
          )}
        </section>
      )}
      {message && <Notice kind="success">{message}</Notice>}
      {error && <p role="alert" className="notice notice-error">{error}</p>}
    </div>
  );
}
