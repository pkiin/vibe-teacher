import { useEffect, useState } from 'react';
import { ko } from '../i18n/ko';
import type { EmailConfirmationResult, EmailConfirmationStatus } from '../auth/email-confirmation';
import { ResendConfirmation } from '../components/ResendConfirmation';

export function EmailConfirmationPage({ status }: { status: EmailConfirmationStatus }) {
  const text = ko.emailConfirmation;
  const message = text.states[status];
  const checking = status === 'checking';
  const confirmed = status === 'confirmed';
  // 눈금은 지금 서 있는 단계까지 채운다: 가입 요청은 끝났고, 인증이 확인되면 로그인만 남는다.
  const reached = confirmed ? 2 : 1;
  return <div className="entry">
    <header className="topbar"><span className="brand"><span className="brand-name">{ko.appName}</span></span></header>
    <main className="entry-body">
      <section className="entry-head" aria-labelledby="email-confirmation-title">
        <div role={checking || confirmed ? 'status' : 'alert'} aria-live="polite" aria-busy={checking}>
          <h1 id="email-confirmation-title">{message.title}</h1>
          <p className="entry-lead">{message.description}</p>
        </div>
        {!checking && <a className="btn btn-primary" href="/">{text.login}</a>}
        {!checking && !confirmed && <ResendConfirmation initiallyOpen />}
      </section>
      <ol className="path entry-side" aria-label={text.stepsLabel}>
        {text.steps.map((step, index) => (
          <li key={step} aria-current={index === reached ? 'step' : undefined} className={`path-stop${index < reached ? ' is-passed' : ''}${index === reached ? ' is-selected' : ''}`}>
            <span className="path-node" aria-hidden="true" /><strong>{step}</strong>
          </li>
        ))}
      </ol>
    </main>
  </div>;
}

export function EmailConfirmationFlow({ result }: { result: Promise<EmailConfirmationResult> }) {
  const [status, setStatus] = useState<EmailConfirmationStatus>('checking');
  useEffect(() => {
    let active = true;
    void result.then((next) => { if (active) setStatus(next); });
    return () => { active = false; };
  }, [result]);
  return <EmailConfirmationPage status={status} />;
}
