export const MAX_YOUTUBE_BROADCAST_TITLE_LENGTH = 100;

export interface NormalizedBroadcastTitle {
  title: string;
  originalLength: number;
  truncated: boolean;
}

export function countTitleCharacters(value: string): number {
  return Array.from(value).length;
}

export function normalizeBroadcastTitle(value: string, autoTruncate: boolean): NormalizedBroadcastTitle {
  const trimmed = value.trim();
  const characters = Array.from(trimmed);
  const truncated = autoTruncate && characters.length > MAX_YOUTUBE_BROADCAST_TITLE_LENGTH;

  return {
    title: truncated ? characters.slice(0, MAX_YOUTUBE_BROADCAST_TITLE_LENGTH).join("") : trimmed,
    originalLength: characters.length,
    truncated
  };
}

export function validateBroadcastTitle(value: string): void {
  const length = countTitleCharacters(value.trim());
  if (length === 0) {
    throw new Error("Please enter a YouTube title.");
  }

  if (length > MAX_YOUTUBE_BROADCAST_TITLE_LENGTH) {
    throw new Error(
      `YouTube title is ${length} characters; the maximum is ${MAX_YOUTUBE_BROADCAST_TITLE_LENGTH}. ` +
        "Shorten it or enable automatic title truncation."
    );
  }
}
