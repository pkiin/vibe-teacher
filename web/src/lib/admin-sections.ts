import type { AuthMeResponse } from '@vibe-teacher/shared';
import { ko } from '../i18n/ko';

export interface AdminSection {
  to: string;
  label: string;
  text: string;
}

/**
 * 지금 사용자에게 보이는 관리 화면 목록. 위쪽 메뉴의 관리자 탭은 이 목록이 비어 있지 않을 때만 보이고,
 * 관리자 화면(/admin)은 이 목록을 그대로 늘어놓는다. 표시용 조건이며 서버 권한은 각 화면의 API 가 따로 검사한다.
 */
export function adminSections(me: AuthMeResponse | null | undefined): AdminSection[] {
  if (!me) return [];
  const member = me.mode === 'supabase' && !!me.isAdmin;
  return [
    ...(me.canManageInstallation ? [{ to: '/sources', label: ko.nav.sources, text: ko.admin.sources }] : []),
    ...(member ? [{ to: '/members', label: ko.members.nav, text: ko.admin.members }, { to: '/admin/usage', label: ko.adminUsage.nav, text: ko.admin.usage }] : []),
  ];
}

/** 위쪽 메뉴에서 '내 프로젝트'와 '관리자'가 켜지는 주소 (그 안으로 들어간 화면 포함) */
export const inProjectsArea = (path: string) => /^\/(accounts|projects|sessions|upload)(\/|$)/.test(path);
export const inAdminArea = (path: string) => /^\/(admin|sources|members)(\/|$)/.test(path);
