import { Fragment } from 'react';
import type { SourceStatus } from '@vibe-teacher/shared';
import { ko } from '../i18n/ko';
import { fmtDate } from './Notice';

/** 긴 경로가 폴더 이름 사이에서 줄을 바꾸도록 구분자 뒤에서 나눈다 (글자는 그대로) */
const pathParts = (path: string): string[] => path.split(/(?<=[/\\])/);

/** 기록 위치 하나를 표의 한 줄로 그린다. 부르는 쪽이 `<table className="table source-table">`의 `<tbody>` 안에 넣는다 */
export function SourceCard({ source, busy, onToggle, onRemove }: { source: SourceStatus; busy: boolean; onToggle: (enabled: boolean) => void; onRemove?: () => void }) {
  const denied = source.readable === 'denied';
  const found = !denied && source.exists && source.sessionCount > 0;
  const statusText = denied ? ko.readable.denied : !source.exists ? ko.common.none : found ? ko.sources.sessionsFound(source.sessionCount) : source.note ?? '';
  // 색은 살펴봐야 하는 상태에만 쓴다: 권한 없음(빨강), 폴더는 있는데 세션이 없음(노랑). 나머지는 글자만
  const statusClass = denied ? 'pill pill-red' : !source.exists ? 'muted' : found ? undefined : 'pill pill-yellow';
  const note = source.note && source.exists && source.sessionCount === 0 && source.note !== statusText ? source.note : undefined;
  return (
    <tr className={source.enabled ? undefined : 'source-off'}>
      <td className="source-use">
        {source.kind !== 'upload' && (
          <label className="switch">
            <input type="checkbox" checked={source.enabled} disabled={busy} onChange={(e) => onToggle(e.target.checked)} />
            <span className="sr-only">{source.label} {source.enabled ? ko.sources.enabled : ko.sources.disabled}</span>
          </label>
        )}
      </td>
      <th scope="row" className="source-label">
        {source.label}
        <span className="meta-line muted small">
          <span>{ko.provider[source.provider] ?? source.provider}</span>
          <span>{source.kind === 'default' ? ko.sources.defaultSource : source.kind === 'upload' ? ko.sources.uploadSource : ko.sources.customSource}</span>
        </span>
      </th>
      <td className="source-path mono">{pathParts(source.path).map((part, i) => <Fragment key={i}>{i > 0 && <wbr />}{part}</Fragment>)}</td>
      <td className="source-status">
        {statusText && <span className={statusClass}>{statusText}</span>}
        {note && <div className="muted small">{note}</div>}
      </td>
      <td className="source-when">{source.lastModified && fmtDate(source.lastModified)}</td>
      <td className="source-remove">
        {source.kind !== 'upload' && onRemove && (
          <button className="btn btn-small btn-danger" disabled={busy} onClick={onRemove}>
            {ko.sources.remove}
          </button>
        )}
      </td>
    </tr>
  );
}
