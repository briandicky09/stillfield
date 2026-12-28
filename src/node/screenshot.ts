/**
 * Takes a picture of the page, and takes it again when Chromium refuses. That happened in 2 of 4,379 short recordings,
 * and one refused picture ended the whole check. The page's clock stands still between two steps, so the next try shows
 * the same moment. Any other error is passed on at once.
 */
export async function takePicture(shot: () => Promise<Buffer>, tries = 5): Promise<Buffer> {
  for (let left = tries - 1; ; left--) {
    try {
      return await shot();
    } catch (e) {
      if (left <= 0 || !(e instanceof Error) || !e.message.includes('Unable to capture screenshot')) throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}
