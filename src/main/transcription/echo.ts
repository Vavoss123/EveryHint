import { audioLevel } from "../../shared/audio";
/**
 * On speakers, the microphone also hears the other side of the call, so their
 * words are recognised twice: once from system audio and once as if the user
 * had said them. This compares the two by time and by words, and removes from
 * a microphone line only what the other side was saying at that moment.
 */
const BLOCK_MS = 20;
/** Speaker, room and buffer delay before the microphone hears system audio. */
const ECHO_DELAY_MS = 400;
/** Allowance for the two streams' clocks not starting exactly together. */
const CLOCK_SKEW_MS = 150;
/** Longer than any line can be held, plus the longest segment. */
const REMEMBER_MS = 60_000;
/** Below this much shared speech there is nothing to compare. */
const MIN_SHARED_MS = 200;

interface Range {
  startMs: number;
  endMs: number;
}
/** When system audio was audible, for the last minute. */
export class SpeechTimeline {
  private ranges: Range[] = [];
  add(samples: Float32Array, timestamp: number, threshold: number): void {
    for (let offset = 0; offset < samples.length; offset += 320) {
      const block = samples.subarray(offset, offset + 320);
      if (audioLevel(block) < threshold) continue;
      const startMs = timestamp + offset / 16,
        endMs = startMs + block.length / 16,
        last = this.ranges.at(-1);
      if (last && startMs - last.endMs <= BLOCK_MS) last.endMs = endMs;
      else this.ranges.push({ startMs, endMs });
    }
    const cutoff = timestamp - REMEMBER_MS;
    while (this.ranges.length && this.ranges[0]!.endMs < cutoff)
      this.ranges.shift();
  }
  /** Whether sound at this time could be the speakers heard again. */
  audibleAt(time: number): boolean {
    return this.ranges.some(
      (range) =>
        time >= range.startMs - CLOCK_SKEW_MS &&
        time <= range.endMs + ECHO_DELAY_MS,
    );
  }
  /** The end of the last speech that began before the given time. */
  lastBefore(time: number): number | null {
    const range = this.ranges.findLast((item) => item.startMs < time);
    return range ? Math.min(range.endMs, time) : null;
  }
  clear(): void {
    this.ranges = [];
  }
}
/**
 * For each voiced moment of a microphone segment, whether system audio was
 * audible too. Null when they shared too little speech for an echo.
 */
export function sharedSpeech(
  samples: Float32Array,
  startMs: number,
  threshold: number,
  timeline: SpeechTimeline,
): boolean[] | null {
  const shared: boolean[] = [];
  for (let offset = 0; offset + 320 <= samples.length; offset += 320)
    if (audioLevel(samples.subarray(offset, offset + 320)) >= threshold)
      shared.push(timeline.audibleAt(startMs + offset / 16));
  return shared.filter(Boolean).length * BLOCK_MS >= MIN_SHARED_MS
    ? shared
    : null;
}
const normal = (word: string) =>
  word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** An echo is recognised less accurately, so "cash" may stand for "cache". */
function alike(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const longest = Math.max(a.length, b.length);
  if (longest < 4 || Math.abs(a.length - b.length) > longest * 0.4)
    return false;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next.push(
        Math.min(
          row[j]! + 1,
          next[j - 1]! + 1,
          row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    row = next;
  }
  return row[b.length]! <= longest * 0.4;
}
interface Match {
  from: number;
  to: number;
  theirs: number[];
  score: number;
}
/** The best-matching run of words, allowing a few misheard ones inside it. */
function bestRun(mine: string[], theirs: string[]): Match | null {
  const width = theirs.length + 1;
  const scores = new Int32Array((mine.length + 1) * width);
  let best = 0,
    at = 0;
  for (let i = 1; i <= mine.length; i++)
    for (let j = 1; j < width; j++) {
      const cell = i * width + j;
      const score = Math.max(
        0,
        scores[cell - width - 1]! +
          (alike(mine[i - 1]!, theirs[j - 1]!) ? 2 : -1),
        scores[cell - width]! - 1,
        scores[cell - 1]! - 1,
      );
      scores[cell] = score;
      if (score > best) {
        best = score;
        at = cell;
      }
    }
  if (!best) return null;
  const used: number[] = [],
    to = Math.floor(at / width);
  let from = to;
  while (scores[at]! > 0) {
    const i = Math.floor(at / width),
      j = at % width;
    const same = alike(mine[i - 1]!, theirs[j - 1]!);
    if (scores[at] === scores[at - width - 1]! + (same ? 2 : -1)) {
      if (same) used.push(j - 1);
      from = i - 1;
      at -= width + 1;
    } else if (scores[at] === scores[at - width]! - 1) {
      from = i - 1;
      at -= width;
    } else at -= 1;
  }
  return { from, to, theirs: used, score: best };
}
export interface OwnSpeech {
  text: string;
  /** How far into the line the first kept word is, from 0 to 1. */
  offset: number;
}
/**
 * Removes the other side's words from a microphone line. A run of words goes
 * only if they were heard on system audio and most of its estimated time in
 * the line coincides with system audio, so repeating a question back after it
 * was asked, or talking over someone, is kept.
 */
export function removeEcho(
  text: string,
  theirText: string,
  shared: boolean[],
): OwnSpeech {
  const words = text.trim().split(/\s+/),
    mine = words.map(normal),
    theirs = theirText.trim().split(/\s+/).map(normal);
  const kept = words.map(() => true);
  const sharedPart = (from: number, to: number) => {
    const start = Math.floor((from / words.length) * shared.length),
      end = Math.max(start + 1, Math.ceil((to / words.length) * shared.length)),
      slice = shared.slice(start, end);
    return slice.filter(Boolean).length / Math.max(1, slice.length);
  };
  for (let round = 0; round < 12; round++) {
    const run = bestRun(mine, theirs);
    if (!run) break;
    // One or two words in common mean little unless they are the whole line.
    const whole = run.to - run.from === words.length;
    if (run.theirs.length < 3 && !whole) break;
    const echo = sharedPart(run.from, run.to) >= 0.6;
    for (let index = run.from; index < run.to; index++) {
      mine[index] = "";
      if (echo) kept[index] = false;
    }
    // Each word they said can only be echoed once.
    if (echo) for (const index of run.theirs) theirs[index] = "";
  }
  const left = kept.filter(Boolean).length;
  // A misheard scrap around an echo is still the echo.
  const scraps =
    left < words.length &&
    left <= Math.max(1, words.length * 0.2) &&
    sharedPart(0, words.length) >= 0.9;
  if (!left || scraps) return { text: "", offset: 0 };
  return {
    text: words.filter((_, index) => kept[index]).join(" "),
    offset: kept.indexOf(true) / words.length,
  };
}
