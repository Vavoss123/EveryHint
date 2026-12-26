import { describe, expect, it } from "vitest";
import { trainingConversations } from "../src/main/meetings/training";
import type { MeetingSegment } from "../src/shared/meetings";
let next = 0;
const said = (
  source: MeetingSegment["source"],
  from: number,
  to: number,
  text: string,
  sessionId = "call",
): MeetingSegment => ({
  id: `line-${next++}`,
  meetingId: "meeting",
  sessionId,
  source,
  startMs: from * 1000,
  endMs: to * 1000,
  text,
  state: "final",
  model: "tiny.en",
});
const them = said.bind(null, "systemAudio"),
  me = said.bind(null, "microphone");
describe("AI training conversations", () => {
  it("joins consecutive lines into turns and drops what follows the last reply", () => {
    expect(
      trainingConversations([
        me(0, 1, "Hi, is now a good time?"),
        them(2, 3, "Sure."),
        them(4, 5, "What is it about?"),
        me(6, 7, "Your website."),
        me(8, 9, "It loads slowly."),
        them(10, 11, "Okay, bye."),
      ]),
    ).toEqual([
      [
        { role: "assistant", content: "Hi, is now a good time?" },
        { role: "user", content: "Sure. What is it about?" },
        { role: "assistant", content: "Your website. It loads slowly." },
      ],
    ]);
  });
  it("cleans doubled lines from calls saved before the echo fix", () => {
    expect(
      trainingConversations([
        them(0, 4, "How much does the premium plan cost?"),
        me(0.1, 4.1, "how much does the premium plan cost"),
        them(10, 14, "And how long does it take?"),
        me(
          10.1,
          19,
          "and how long does it take about three weeks from the day you sign",
        ),
      ]),
    ).toEqual([
      [
        {
          role: "user",
          content:
            "How much does the premium plan cost? And how long does it take?",
        },
        {
          role: "assistant",
          content: "about three weeks from the day you sign",
        },
      ],
    ]);
    expect(
      trainingConversations([
        them(0, 4, "How much does the premium plan cost?"),
        me(0.1, 4.1, "how much does the premium plan cost"),
        me(6, 9, "It starts from two hundred pounds."),
      ]),
    ).toEqual([
      [
        { role: "user", content: "How much does the premium plan cost?" },
        {
          role: "assistant",
          content: "It starts from two hundred pounds.",
        },
      ],
    ]);
  });
  it("keeps separate recordings of one meeting as separate conversations", () => {
    const result = trainingConversations([
      them(0, 1, "First question?", "one"),
      me(2, 3, "First answer.", "one"),
      them(50, 51, "Second question?", "two"),
      me(52, 53, "Second answer.", "two"),
    ]);
    expect(result).toHaveLength(2);
    expect(result[1]![0]!.content).toBe("Second question?");
  });
  it("leaves out calls with only one side", () => {
    expect(trainingConversations([me(0, 1, "Only me here.")])).toEqual([]);
    expect(trainingConversations([them(0, 1, "Only them here.")])).toEqual([]);
    expect(trainingConversations([])).toEqual([]);
  });
});
