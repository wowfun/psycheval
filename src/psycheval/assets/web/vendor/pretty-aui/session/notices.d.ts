import type { SessionNoticeInput, SessionNoticeItem } from "./store.js";
export declare const DEFAULT_MAX_NOTICES_PER_SESSION = 64;
export declare const MAX_NOTICE_TEXT_CHARS = 16384;
export declare function appendBoundedNotice(notices: SessionNoticeItem[], id: string, notice: SessionNoticeInput, maxNotices?: number): SessionNoticeItem;
export declare function filterNoticesForTurn(notices: readonly SessionNoticeItem[], pinnedTurnId?: string | null): readonly SessionNoticeItem[];
