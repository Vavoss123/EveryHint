import type {
  TranscriptEvent,
  TranscriptionSettings,
} from "../../shared/transcription";
/** Words in the labels Whisper writes for sounds, such as "(applause)". */
const SOUND =
  /\b(?:blank[_ ]audio|music\w*|applause|laugh\w*|chuckl\w*|giggl\w*|cough\w*|sigh(?:s|ing|ed)?|sniff\w*|breath(?:s|ing|es)?|clap\w*|cheer(?:s|ing)?|silence|silent|noise\w*|beep\w*|typing|inaudible|indistinct\w*|unintelligible|crosstalk|mumbl\w*|chatter\w*|gasp\w*|groan\w*|speaking in \w+|foreign language)\b/i;
/**
 * Removes what Whisper writes for audio without speech, such as
 * "[BLANK_AUDIO]", "(upbeat music)", "*sighs*" and "♪" lyrics, so it is
 * neither shown nor sent as something someone said. Square brackets are only
 * ever such labels; round brackets and asterisks are removed only around a
 * sound word, so a spoken aside such as "(about 40k)" stays.
 */
export function stripNonSpeech(text: string): string {
  const kept = text
    .replace(/\[[^[\]]{0,80}\]/g, " ")
    .replace(/\([^()]{0,80}\)/g, (span) => (SOUND.test(span) ? " " : span))
    .replace(/\*[^*]{1,60}\*/g, (span) => (SOUND.test(span) ? " " : span))
    .replace(/[♪♫][^♪♫]*[♪♫]|[♪♫]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return /[\p{L}\p{N}]/u.test(kept) ? kept : "";
}
export function removeOverlap(previous: string, next: string): string {
  const before = previous.trim().split(/\s+/),
    after = next.trim().split(/\s+/);
  const normal = (word: string) =>
    word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  for (
    let size = Math.min(20, before.length, after.length);
    size >= 2;
    size--
  ) {
    if (
      before.slice(-size).map(normal).join(" ") ===
      after.slice(0, size).map(normal).join(" ")
    )
      return after.slice(size).join(" ");
  }
  return next.trim();
}
/** Enough for about 90 minutes of speech; the oldest text goes first. */
export const MAX_RETAINED_CHARS = 120_000;
export class TranscriptStore {
  private events: TranscriptEvent[] = [];
  constructor(
    private settings: TranscriptionSettings,
    private readonly now: () => number = Date.now,
  ) {}
  get value(): TranscriptEvent[] {
    this.trim();
    return this.events.map((event) => ({ ...event }));
  }
  configure(settings: TranscriptionSettings): void {
    this.settings = settings;
    this.trim();
  }
  upsert(event: TranscriptEvent): void {
    const previous = this.events.find((item) => item.id === event.id);
    if (previous?.state === "final" && event.state !== "final") return;
    this.events = this.events.filter((item) => item.id !== event.id);
    if (event.text.trim())
      this.events.push({ ...event, text: event.text.trim().slice(0, 8000) });
    this.events.sort(
      (a, b) =>
        a.startMs - b.startMs ||
        a.source.localeCompare(b.source) ||
        a.id.localeCompare(b.id),
    );
    this.trim();
  }
  previousFinal(
    source: TranscriptEvent["source"],
    startMs: number,
  ): TranscriptEvent | undefined {
    return this.events
      .filter(
        (event) =>
          event.source === source &&
          event.state === "final" &&
          event.startMs < startMs,
      )
      .at(-1);
  }
  removePartial(id?: string): void {
    this.events = this.events.filter(
      (event) =>
        event.state === "final" || (id !== undefined && event.id !== id),
    );
  }
  clear(): void {
    this.events = [];
  }
  private trim(): void {
    const cutoff = this.now() - this.settings.retentionMinutes * 60000;
    this.events = this.events
      .filter((event) => event.endMs >= cutoff)
      .slice(-this.settings.maxEvents);
    let characters = this.events.reduce(
      (sum, event) => sum + event.text.length,
      0,
    );
    while (characters > MAX_RETAINED_CHARS)
      characters -= this.events.shift()!.text.length;
  }
}
