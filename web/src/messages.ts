// Messages the page shows about a video's frame rate, shared with the tests.

export interface RateInfo {
  /** Typical frame rate (from the median frame duration). */
  fps: number;
  /** Fastest rate held for 3 frames in a row, or by 3 short frames within a second. */
  maxFps: number;
}

/**
 * How the page names the video's own frame rate in the sampling warning. A maxFps far above the
 * typical rate is a container artifact (concatenated segments, edit lists), not a real frame rate;
 * then the typical rate is shown marked as an average, so no absurd number reaches the user.
 */
export function ownRateText(rate: RateInfo): string {
  const plausible = rate.maxFps <= rate.fps * 8;
  if (!plausible) return `a variable frame rate, ${rate.fps.toFixed(2)} frames a second on average`;
  if (rate.maxFps > rate.fps * 1.001) return `up to ${rate.maxFps.toFixed(2)} frames a second (its frame rate)`;
  return `${rate.fps.toFixed(2)} frames a second (its frame rate)`;
}
