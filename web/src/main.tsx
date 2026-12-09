import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router';
import { App } from './App';
import { startEmailConfirmation } from './auth/email-confirmation';
import './styles/app.css';
import './styles/entry.css';
import './styles/browse.css';
import './styles/session.css';
import './styles/learn.css';
import './styles/repo.css';
import './styles/admin.css';

const emailConfirmation = startEmailConfirmation(window.location, window.history);

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <BrowserRouter>
      <App emailConfirmation={emailConfirmation} />
    </BrowserRouter>
  </React.StrictMode>,
);
