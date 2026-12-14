import { type ConversationStoreOptions, type ConversationStore, type SessionStore } from "./transcript-state.js";
export type * from "./transcript-state.js";
export { DEFAULT_MAX_SESSIONS, DEFAULT_MAX_ITEMS_PER_SESSION, DEFAULT_MAX_CHARS_PER_SESSION, DEFAULT_MAX_COLLECTION_ITEMS, DEFAULT_MAX_PENDING_INTERACTIONS, DEFAULT_MAX_NOTICES_PER_SESSION, defaultFrameScheduler, } from "./transcript-state.js";
export declare function createSessionStore(options?: ConversationStoreOptions): SessionStore;
export declare function createConversationStore(options?: ConversationStoreOptions): ConversationStore;
