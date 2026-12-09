export interface FrameScheduler {
    schedule(callback: () => void): () => void;
}
export declare const defaultFrameScheduler: FrameScheduler;
