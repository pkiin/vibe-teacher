import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { ko } from '../i18n/ko';
import { activityLevel, countAxis, dateTicks, LEVEL_STARTS, longDay, shortDay, type FeatureTotal } from '../lib/admin-usage';

const t = ko.adminUsage;

/** 기능 이름 → 화면 문구. 이름은 회원이 쓴 글자에서 오므로 문구 표에 직접 있는 것만 찾고(constructor 같은 이름 제외) 나머지는 기타로 적는다 */
export function featureLabel(feature: string): string {
  const known = Object.prototype.hasOwnProperty.call(t.feature, feature) ? t.feature[feature] : undefined;
  return known ?? t.feature.other ?? feature;
}

/** 가장자리 칸의 말풍선이 그림 밖으로 나가지 않게 붙이는 쪽을 고른다 */
function tipSide(i: number, n: number): string {
  if (n > 4 && i < n * 0.2) return ' is-start';
  if (n > 4 && i >= n * 0.8) return ' is-end';
  return '';
}

/**
 * 날짜별 활동한 회원 수 (세로 막대). 계열이 하나라 범례 없이 제목이 이름을 대신한다.
 * 값은 마우스를 올리거나 방향키로 옮겨 보고, 아래 '표로 보기'에서도 모두 읽을 수 있다.
 */
export function DailyColumns({ dates, values }: { dates: string[]; values: number[] }) {
  const [at, setAt] = useState<number | null>(null);
  const n = dates.length;
  const max = Math.max(0, ...values);
  const axis = countAxis(max);
  const peak = max > 0 ? values.indexOf(max) : -1;
  const move = (e: KeyboardEvent) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (e.key === 'Escape') return setAt(null);
    if (!step || !n) return;
    e.preventDefault();
    setAt((cur) => Math.min(n - 1, Math.max(0, (cur ?? (step > 0 ? -1 : n)) + step)));
  };
  return (
    <figure className="viz-figure">
      <figcaption className="viz-title">{t.daily.title} <span className="viz-unit">{t.daily.unit}</span></figcaption>
      <p className="muted small">{t.daily.note}</p>
      {max === 0 && <p className="muted">{t.daily.empty}</p>}
      <div className="viz-columns">
        <div className="viz-yaxis" aria-hidden="true">
          {axis.ticks.map((tick) => <span key={tick} style={{ bottom: `${(tick / axis.top) * 100}%` }}>{tick}</span>)}
        </div>
        <div className="viz-plot" tabIndex={0} role="group" aria-label={`${t.daily.title}. ${t.daily.keys}`} onKeyDown={move} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)}>
          {axis.ticks.map((tick) => <i key={tick} className={tick ? 'viz-grid' : 'viz-grid viz-base'} style={{ bottom: `${(tick / axis.top) * 100}%` }} />)}
          {values.map((v, i) => (
            <div key={dates[i]} className={at === i ? 'viz-slot is-on' : 'viz-slot'} onPointerEnter={() => setAt(i)}>
              {v > 0 && <span className="viz-bar" style={{ height: `${(v / axis.top) * 100}%` }} />}
              {i === peak && at === null && <span className="viz-peak" style={{ bottom: `${(v / axis.top) * 100}%` }}>{v}</span>}
            </div>
          ))}
          <div className="viz-live" role="status">
            {at !== null && (
              <span className={`viz-tip${tipSide(at, n)}`} style={{ left: `${((at + 0.5) / n) * 100}%` }}>
                <strong>{t.daily.tooltip(values[at] ?? 0)}</strong>
                <span>{longDay(dates[at] ?? '')}</span>
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="viz-xaxis" aria-hidden="true">
        {dateTicks(n).map((i) => <span key={i} style={{ left: `${((i + 0.5) / n) * 100}%` }}>{shortDay(dates[i] ?? '')}</span>)}
      </div>
      <details className="viz-table">
        <summary>{t.daily.table}</summary>
        <div className="viz-table-scroll">
          <table className="table">
            <thead><tr><th scope="col">{t.daily.date}</th><th scope="col" className="num">{t.daily.members}</th></tr></thead>
            <tbody>{dates.map((date, i) => <tr key={date}><td>{longDay(date)}</td><td className="num">{values[i] ?? 0}</td></tr>)}</tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}

/** 기능별로 마친 AI 작업 수 (많은 순서의 가로 막대, 한 색). 값과 쓴 회원 수는 막대 옆에 글자로 적는다 */
export function FeatureBars({ rows }: { rows: FeatureTotal[] }) {
  const max = Math.max(1, ...rows.map((r) => r.runs));
  return (
    <figure className="viz-figure">
      <figcaption className="viz-title">{t.features.title}</figcaption>
      <p className="muted small">{t.features.note}</p>
      {!rows.length && <p className="muted">{t.features.empty}</p>}
      <ul className="viz-rank">
        {rows.map((r) => (
          <li key={r.feature}>
            <span className="viz-rank-name">{featureLabel(r.feature)}</span>
            <span className="viz-rank-track" aria-hidden="true"><span className="viz-rank-bar" style={{ width: `${(r.runs / max) * 100}%` }} /></span>
            <span className="viz-rank-value">{t.features.value(r.runs, r.members)}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

/**
 * 회원 한 명의 날짜별 활동 띠. 칸이 진할수록 그날 활동이 많다 (한 색의 단계).
 * 칸이 좁아도 읽을 수 있게 마우스의 가로 위치에서 가장 가까운 날을 고른다.
 * 날짜별 값은 회원 줄의 '자세히'에서 글자로도 볼 수 있다.
 */
export function ActivityStrip({ dates, daily, label }: { dates: string[]; daily: number[]; label: string }) {
  const [at, setAt] = useState<number | null>(null);
  const n = dates.length;
  const unit = n > 60 ? 4 : n > 10 ? 8 : 16;
  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width > 0) setAt(Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * n))));
  };
  return (
    <div className={n > 60 ? 'viz-strip viz-strip-dense' : 'viz-strip'} role="img" aria-label={label} style={{ width: n * unit, gridTemplateColumns: `repeat(${n}, 1fr)` }} onPointerMove={pick} onPointerLeave={() => setAt(null)}>
      {daily.map((v, i) => <i key={dates[i]} className={`viz-cell viz-level-${activityLevel(v)}${at === i ? ' is-on' : ''}`} />)}
      {at !== null && (
        <span className={`viz-tip${tipSide(at, n)}`} style={{ left: `${((at + 0.5) / n) * 100}%` }}>
          <strong>{t.table.cell(daily[at] ?? 0)}</strong>
          <span>{longDay(dates[at] ?? '')}</span>
        </span>
      )}
    </div>
  );
}

/** 활동 띠의 진하기 기준. 색만으로 읽지 않도록 단계마다 횟수 범위를 글자로 적는다 */
export function LevelLegend() {
  return (
    <p className="viz-legend small muted">
      <span><i className="viz-cell viz-level-0" />{t.legend.none}</span>
      {LEVEL_STARTS.map((from, i) => {
        const next = LEVEL_STARTS[i + 1];
        return <span key={from}><i className={`viz-cell viz-level-${i + 1}`} />{t.legend.level(from, next ? next - 1 : undefined)}</span>;
      })}
    </p>
  );
}
