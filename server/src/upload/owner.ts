import type { AuthUser } from '../auth/service';
import { shortId } from '../lib/hash';

/**
 * 올린 기록의 주인. 회원 모드는 검증한 UUID, 그 밖에는 로그인한 OS 사용자 이름으로 정한다.
 * 이메일·요청 값으로 만들지 않는다 (learnerIdFor 와 같은 원칙).
 */
export function uploadOwnerKey(user: Pick<AuthUser, 'username' | 'cloud'>): string {
  return user.cloud ? `supabase:${user.cloud.userId}` : `user:${user.username}`;
}

/** 올린 기록이 모이는 계정 id. 홈 디렉터리 계정 id(accountIdFor)와 겹치지 않는 입력으로 만든다 */
export function uploadAccountId(ownerKey: string): string {
  return shortId(`upload-account:${ownerKey}`);
}

/** 앱 저장소 안의 폴더 이름. 사용자 이름·UUID 를 경로에 그대로 쓰지 않는다 */
export function uploadOwnerDir(ownerKey: string): string {
  return `u-${shortId(`upload-owner:${ownerKey}`, 24)}`;
}

/** 계정 목록에 보일 이름. 회원 모드는 본인만 보므로 이메일을 디스크에 남기지 않는다 */
export function uploadAccountLabel(user: Pick<AuthUser, 'username' | 'cloud'>): string {
  return user.cloud ? '올린 기록' : `올린 기록 (${user.username})`;
}
