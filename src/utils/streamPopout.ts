export const STREAM_POPOUT_CHANNEL = "campfire-desktop-stream-popout-v1";
export const STREAM_POPOUT_MAX_WIDTH = 960;
export const STREAM_POPOUT_MAX_BYTES = 512 * 1024;
export const STREAM_POPOUT_FOCUSED_INTERVAL_MS = 50; // ~20 FPS when any pop-out is focused
export const STREAM_POPOUT_UNFOCUSED_INTERVAL_MS = 165; // ~6 FPS when all pop-outs are unfocused

export function computeStreamPopoutIntervalMs(anyFocused: boolean): number {
  return anyFocused ? STREAM_POPOUT_FOCUSED_INTERVAL_MS : STREAM_POPOUT_UNFOCUSED_INTERVAL_MS;
}
