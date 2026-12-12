import type { TrayBrick } from '../board-tray/board-tray.service';

export const keyOf = (brick: Pick<TrayBrick, 'postId' | 'teacherId' | 'minutes' | 'nth'>): string => `${brick.postId}|${brick.teacherId ?? '-'}|${brick.minutes}|${brick.nth}`;
