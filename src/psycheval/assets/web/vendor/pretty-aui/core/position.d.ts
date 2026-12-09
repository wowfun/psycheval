import { type Destroyable } from "./dom.js";
export type LogicalSide = "top" | "bottom" | "left" | "right" | "inline-start" | "inline-end";
export type PhysicalSide = "top" | "bottom" | "left" | "right";
export type PlacementAlign = "start" | "center" | "end";
export interface RectLike {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
}
export interface SizeLike {
    readonly width: number;
    readonly height: number;
}
export interface PlacementInput {
    anchor: RectLike;
    floating: SizeLike;
    boundary: RectLike;
    side?: LogicalSide;
    align?: PlacementAlign;
    dir?: "ltr" | "rtl";
    sideOffset?: number;
    alignOffset?: number;
    collisionPadding?: number;
    avoidCollisions?: boolean;
}
export interface PlacementResult {
    x: number;
    y: number;
    side: PhysicalSide;
    align: PlacementAlign;
    availableWidth: number;
    availableHeight: number;
}
export declare function resolvePhysicalSide(side: LogicalSide, dir: "ltr" | "rtl"): PhysicalSide;
export declare function computePlacement(input: PlacementInput): PlacementResult;
export interface TrackPositionOptions {
    anchor: HTMLElement | (() => RectLike);
    floating: HTMLElement;
    side?: LogicalSide;
    align?: PlacementAlign;
    sideOffset?: number;
    alignOffset?: number;
    collisionPadding?: number;
    avoidCollisions?: boolean;
    observeMutations?: boolean;
    onUpdate?: (result: PlacementResult) => void;
}
export interface PositionTracker extends Destroyable {
    updateNow(): PlacementResult;
    wake(): void;
}
export declare function trackPosition(options: TrackPositionOptions): PositionTracker;
