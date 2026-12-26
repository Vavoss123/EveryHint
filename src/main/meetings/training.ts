import type { MeetingSegment } from "../../shared/meetings";
import { removeEcho } from "../transcription/echo";
/**
 * Turns a saved call into a fine-tuning example in the common chat format: one
 * conversation in which the other side is the "user" and the person using
 * EveryHint is the "assistant", so a model learns to answer as they do. Only
 * what was said is used, never notes, summaries or AI answers.
 */
export interface TrainingMessage {
  role: "user" | "assistant";
  content: string;
}
interface Line {
  sessionId: string;
  role: TrainingMessage["role"];
  startMs: number;
  text: string;
}
const SLICES = 100;
/** Clocks and speaker delay can put an echo slightly outside the original. */
const MARGIN_MS = 150;
/**
 * Calls saved by earlier versions can contain the other side twice, once as
 * the microphone hearing the speakers. The words are compared again here, with
 * the saved times standing in for the audio.
 */
function ownWords(
  line: MeetingSegment,
  theirs: MeetingSegment[],
): { text: string; startMs: number } {
  const duration = line.endMs - line.startMs;
  const together = theirs.filter(
    (other) =>
      other.sessionId === line.sessionId &&
      other.startMs < line.endMs &&
      other.endMs > line.startMs,
  );
  if (!together.length || duration <= 0)
    return { text: line.text, startMs: line.startMs };
  const shared = Array.from({ length: SLICES }, (_, index) => {
    const at = line.startMs + ((index + 0.5) / SLICES) * duration;
    return together.some(
      (other) =>
        at >= other.startMs - MARGIN_MS && at <= other.endMs + MARGIN_MS,
    );
  });
  const own = removeEcho(
    line.text,
    together.map((other) => other.text).join(" "),
    shared,
  );
  return { text: own.text, startMs: line.startMs + own.offset * duration };
}
/**
 * One conversation per capture session of a call. A session is left out when
 * only one side was recorded, or the user never spoke after the other side.
 */
export function trainingConversations(
  segments: readonly MeetingSegment[],
): TrainingMessage[][] {
  const theirs = segments.filter((item) => item.source === "systemAudio");
  const lines: Line[] = [];
  for (const segment of segments) {
    const { text, startMs } =
      segment.source === "microphone"
        ? ownWords(segment, theirs)
        : { text: segment.text, startMs: segment.startMs };
    if (text.trim())
      lines.push({
        sessionId: segment.sessionId,
        role: segment.source === "microphone" ? "assistant" : "user",
        startMs,
        text: text.trim(),
      });
  }
  const sessions = new Map<string, Line[]>();
  for (const line of lines.sort((a, b) => a.startMs - b.startMs))
    sessions.set(line.sessionId, [
      ...(sessions.get(line.sessionId) ?? []),
      line,
    ]);
  const conversations: TrainingMessage[][] = [];
  for (const session of sessions.values()) {
    const messages: TrainingMessage[] = [];
    for (const { role, text } of session) {
      const last = messages.at(-1);
      if (last?.role === role) last.content += ` ${text}`;
      else messages.push({ role, content: text });
    }
    // Nothing is learned from what the other side said after the last reply.
    if (messages.at(-1)?.role === "user") messages.pop();
    if (messages.some((message) => message.role === "user"))
      conversations.push(messages);
  }
  return conversations;
}
