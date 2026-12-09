import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import type { Account, AuthMeResponse } from '@vibe-teacher/shared';
import { Layout } from '../src/components/Layout';
import { AccountsPage } from '../src/pages/AccountsPage';
import { AdminPage } from '../src/pages/AdminPage';
import { adminSections } from '../src/lib/admin-sections';
import { SourcesPage } from '../src/pages/SourcesPage';

const state = vi.hoisted(() => ({ me: null as AuthMeResponse | null, accounts: null as Account[] | null }));
vi.mock('../src/context/AuthContext', () => ({ useAuth: () => ({ me: state.me, refresh: async () => {}, logout: async () => {} }) }));
vi.mock('../src/hooks/useApi', () => ({ useApi: (path: string | null) => ({ data: path === '/api/accounts' ? state.accounts : null, error: null, loading: false, reload: () => {} }) }));
// 탭 표시만 검사하므로 화면 설정·진행 표시·수준 선택은 비운다.
vi.mock('../src/components/SettingsPopover', () => ({ SettingsPopover: () => null }));
vi.mock('../src/components/NetworkActivity', () => ({ NetworkActivity: () => null }));
vi.mock('../src/components/ReaderLevelPicker', () => ({ ReaderLevelSetup: () => null }));

const render = (me: Partial<AuthMeResponse>) => {
  state.me = { mode: 'supabase', authenticated: true, isAdmin: true, deployment: 'ssh', ...me } as AuthMeResponse;
  const nav = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(Layout, null, null)));
  const page = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(SourcesPage)));
  /** 관리자 탭 안에서 들어갈 수 있는 화면 주소 */
  const admin = adminSections(state.me).map((s) => s.to);
  return { nav, page, admin };
};

describe('소스 설정 탭', () => {
  it('SSH 터널 서버에 다른 계정으로 접속한 관리자에게는 탭과 화면을 보여 주지 않고 회원 관리는 남긴다', () => {
    const { nav, page, admin } = render({ osUser: 'user99', canManageInstallation: false });
    expect(nav).toContain('href="/admin"');
    expect(admin).not.toContain('/sources');
    expect(admin).toContain('/members');
    expect(page).not.toContain('<h2>스캔 범위</h2>');
  });

  it('서버 실행 계정으로 접속한 관리자에게는 탭과 스캔 범위를 보여 준다', () => {
    const { nav, page, admin } = render({ osUser: 'ubuntu', canManageInstallation: true });
    expect(nav).toContain('href="/admin"');
    expect(admin).toContain('/sources');
    expect(page).toContain('<h2>스캔 범위</h2>');
    expect(page).toContain('/home 전체 (모든 계정)');
  });
});

describe('관리자 탭', () => {
  it('소스 설정·회원 관리·사용 현황을 위쪽 메뉴에 따로 두지 않고 관리자 탭 안의 목록에서 들어간다', () => {
    const { nav, admin } = render({ canManageInstallation: true });
    for (const to of ['/sources', '/members', '/admin/usage', '/upload']) expect(nav).not.toContain(`href="${to}"`);
    expect(nav).toContain('>관리자</a>');
    expect(admin).toEqual(['/sources', '/members', '/admin/usage']);
    const hub = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AdminPage)));
    for (const to of admin) expect(hub).toContain(`href="${to}"`);
    expect(hub).toContain('<h1>관리자</h1>');
  });

  it('관리 화면을 하나도 볼 수 없는 회원에게는 관리자 탭을 보여 주지 않는다', () => {
    const { nav, admin } = render({ isAdmin: false, canManageInstallation: false });
    expect(admin).toEqual([]);
    expect(nav).not.toContain('href="/admin"');
  });

  it('기록을 올릴 수 있는 사람에게는 내 프로젝트 화면 안에 기록 올리기 버튼을 보여 준다', () => {
    render({ canUpload: true });
    const page = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AccountsPage)));
    expect(page).toContain('href="/upload"');
    render({ canUpload: false });
    expect(renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AccountsPage)))).not.toContain('href="/upload"');
  });
});

describe('상단 탭 이름', () => {
  it('맨 앞 탭과 목록 제목을 내 프로젝트로 표시하고 계정을 고르라는 안내를 넣지 않는다', () => {
    const { nav } = render({ canManageInstallation: false });
    expect(nav).toContain('>내 프로젝트</a>');
    expect(nav).not.toContain('>계정</a>');
    const page = renderToStaticMarkup(createElement(MemoryRouter, null, createElement(AccountsPage)));
    expect(page).toContain('<h1>내 프로젝트</h1>');
    expect(page).not.toContain('계정을 고르면');
  });

  it('계정이 여럿일 때의 상단 드롭다운은 계정 이름 목록이므로 계정 레이블을 유지한다', () => {
    state.accounts = [
      { id: 'a1', username: 'ubuntu', homePath: '/synthetic/ubuntu', readable: 'ok', sessionCount: 3 },
      { id: 'a2', username: 'user99', homePath: '/synthetic/user99', readable: 'ok', sessionCount: 1 },
    ] as Account[];
    try {
      const { nav } = render({ canManageInstallation: true });
      expect(nav).toContain('aria-label="계정"');
      expect(nav).toContain('>내 프로젝트</a>');
    } finally {
      state.accounts = null;
    }
  });
});
