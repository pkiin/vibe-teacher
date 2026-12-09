import { Link, Navigate } from 'react-router';
import { useAuth } from '../context/AuthContext';
import { ko } from '../i18n/ko';
import { adminSections } from '../lib/admin-sections';

/** 관리자: 볼 수 있는 관리 화면을 늘어놓고 눌러서 들어간다. 하나뿐이면 그 화면으로 바로 보낸다 */
export function AdminPage() {
  const { me } = useAuth();
  if (!me) return null;
  const sections = adminSections(me);
  const only = sections.length === 1 ? sections[0] : undefined;
  if (only) return <Navigate to={only.to} replace />;
  if (sections.length === 0) return <Navigate to="/" replace />;
  return (
    <div className="page">
      <h1>{ko.admin.title}</h1>
      <p className="muted">{ko.admin.intro}</p>
      <div className="card-grid">
        {sections.map((s) => (
          <Link key={s.to} to={s.to} className="card card-link">
            <div className="card-head">
              <span className="card-title">{s.label}</span>
            </div>
            <div className="muted small">{s.text}</div>
          </Link>
        ))}
      </div>
    </div>
  );
}
