import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import type { OnboardingProfile, StartStage } from '@vibe-teacher/shared';
import { apiPut } from '../api/client';
import { ErrorBox, Loading } from '../components/Notice';
import { useAuth } from '../context/AuthContext';
import { useApi } from '../hooks/useApi';
import { ko } from '../i18n/ko';
import { ReaderLevelSetup } from '../components/ReaderLevelPicker';
import { OpenRouterKeySetup } from '../components/OpenRouterKeySetup';

export function StartPage() {
  const { me, refresh } = useAuth();
  const saved = useApi<{ profile: OnboardingProfile | null }>('/api/me/onboarding');
  const [stage, setStage] = useState<StartStage | null>(null);
  const [goal, setGoal] = useState('');
  const [features, setFeatures] = useState('');
  const [repository, setRepository] = useState('');
  const [profile, setProfile] = useState<OnboardingProfile | null>(null);
  const [editing, setEditing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const t = ko.start;
  useEffect(() => {
    const p = saved.data?.profile;
    if (p) { setProfile(p); setStage(p.stage); setGoal(p.goal); setFeatures(p.features); setRepository(p.repository); setEditing(false); }
  }, [saved.data]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!stage) return;
    setBusy(true); setError('');
    try {
      const result = await apiPut<{ profile: OnboardingProfile }>('/api/me/onboarding', { stage, goal, features, repository });
      setProfile(result.profile); setEditing(false); setCopied(false);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const prompt = profile ? [t.stages[profile.stage].prompt, profile.goal && `${t.goal}: ${profile.goal}`, profile.features && `${t.features}: ${profile.features}`, profile.repository && `${t.repository}: ${profile.repository}`].filter(Boolean).join('\n\n') : '';
  if (saved.loading) return <Loading />;
  if (saved.error) return <ErrorBox error={saved.error} onRetry={saved.reload} />;
  const stages = Object.keys(t.stages) as StartStage[];
  // 눈금은 고른 지점까지 채운다: 고르는 중에는 지금 고른 단계, 안내를 볼 때는 저장한 단계.
  const at = editing ? stage : profile?.stage;
  const reached = at ? stages.indexOf(at) : -1;
  return <div className="page start-page">
    <header className="start-head">
      <div><h1>{editing ? t.title : t.ready}</h1><p className="muted start-lead">{editing ? t.subtitle : t.readyNote}</p></div>
      {me?.mode === 'supabase' && <ul className="start-status">
        <li>{me.deployment === 'shared' ? t.shared : me.deployment === 'ssh' ? t.ssh : t.local}</li>
        <li>{t.synced}</li>
        {me.deployment === 'ssh' && <li className="start-wide">{me.osUser ? t.sshAccount(me.osUser) : t.sshUnknown}</li>}
        {!me.approved && <li className="start-wait">{t.pending} <button className="link" type="button" onClick={() => void refresh().catch((e: Error) => setError(e.message))}>{t.checkApproval}</button></li>}
        {me.deployment === 'local' && !me.localOwner && <li>{t.otherLocalOwner}</li>}
        {me.openRouterKey === 'saved' && <li>{ko.openRouterKey.savedNote}</li>}
      </ul>}
    </header>
    {me?.openRouterKey === 'none' && <section className="start-key"><h2>{ko.openRouterKey.startTitle}</h2><OpenRouterKeySetup source="none" /></section>}
    {editing ? <form onSubmit={submit} className="start-form">
      <fieldset className="path-fieldset"><legend>{t.stageLabel}</legend><div className="path path-track">{stages.map((id, index) => <label key={id} className={`path-stop${stage === id ? ' is-selected' : ''}${index < reached ? ' is-passed' : ''}`}>
        <input type="radio" name="stage" value={id} checked={stage === id} onChange={() => setStage(id)} required />
        <strong>{t.stages[id].title}</strong><span className="path-note">{t.stages[id].description}</span>
      </label>)}</div></fieldset>
      <div className="start-fields">
        <label className="field"><span className="field-label">{t.goal}</span><textarea rows={3} maxLength={2000} value={goal} onChange={(e) => setGoal(e.target.value)} placeholder={t.goalPlaceholder} /></label>
        {(stage === 'features' || stage === 'repository') && <label className="field"><span className="field-label">{t.features}</span><textarea rows={3} maxLength={4000} value={features} onChange={(e) => setFeatures(e.target.value)} placeholder={t.featuresPlaceholder} /></label>}
        {stage === 'repository' && <label className="field"><span className="field-label">{t.repository}</span><input maxLength={1000} value={repository} onChange={(e) => setRepository(e.target.value)} placeholder={t.repositoryPlaceholder} /><span className="muted small">{t.repositoryNote}</span></label>}
        <div className="start-submit">
          <p className="muted small">{t.optional}</p>
          <button className="btn btn-primary" disabled={!stage || busy} type="submit">{busy ? ko.common.loading : t.submit}</button>
        </div>
      </div>
    </form> : profile && <section className="start-guide">
      <div className="start-where">
        <ol className="path path-track path-readonly" aria-label={t.stageLabel}>{stages.map((id, index) => <li key={id} className={`path-stop${profile.stage === id ? ' is-selected' : ''}${index < reached ? ' is-passed' : ''}`} aria-current={profile.stage === id ? 'step' : undefined}>
          <span className="path-node" aria-hidden="true" /><strong>{t.stages[id].title}</strong>
        </li>)}</ol>
        <button className="link" type="button" onClick={() => { setEditing(true); setError(''); }}>{t.edit}</button>
      </div>
      <div className="start-plan">
        <div className="start-steps">
          <h2>{t.stages[profile.stage].heading}</h2>
          {profile.goal && <p className="start-goal">{profile.goal}</p>}
          <ol>{t.stages[profile.stage].steps.map((step) => <li key={step}>{step}</li>)}</ol>
        </div>
        <div className="start-first">
          <h3>{t.promptTitle}</h3><p className="muted small">{t.promptNote}</p><pre className="start-prompt">{prompt}</pre>
          <div className="start-actions">
            <button className="btn btn-primary" type="button" onClick={() => void navigator.clipboard.writeText(prompt).then(() => setCopied(true)).catch(() => setError(t.copyError))}>{copied ? ko.common.copied : t.copy}</button>
            <Link className="btn" to="/accounts">{profile.stage === 'repository' ? t.openRepository : t.openRecords}</Link>
          </div>
        </div>
      </div>
    </section>}
    {error && <p role="alert" className="notice notice-error">{error}</p>}
    {!editing && me?.reader && !me.reader.chosen && <ReaderLevelSetup />}
    {!editing && profile && <section className="start-next">
      <div><h2>{ko.guide.fromStartTitle}</h2><p className="muted">{ko.guide.fromStartText}</p></div>
      <Link className="btn" to="/guide">{ko.guide.fromStartLink}</Link>
    </section>}
  </div>;
}
