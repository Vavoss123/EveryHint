import { describe, expect, it } from "vitest";
import {
  removeEcho,
  sharedSpeech,
  SpeechTimeline,
} from "../src/main/transcription/echo";
/** Shared-speech flags where the first part of a line overlaps the speakers. */
const overlap = (part: number, length = 100) =>
  Array.from({ length }, (_, index) => index < part * length);
const tone = (ms: number, value = 0.2) => new Float32Array(ms * 16).fill(value);
describe("microphone echo of the other side", () => {
  it("removes an echo that was recognised slightly differently", () => {
    expect(
      removeEcho(
        "how would you design a cash for this servers",
        "How would you design a cache for this service?",
        overlap(1),
      ).text,
    ).toBe("");
  });
  it("keeps the reply after an echo and says where it starts", () => {
    const own = removeEcho(
      "what is your notice period it is four weeks",
      "What is your notice period?",
      overlap(0.55),
    );
    expect(own.text).toBe("it is four weeks");
    expect(own.offset).toBeCloseTo(5 / 9, 2);
  });
  it("keeps a reply that reuses their words after a brief overlap", () => {
    const reply = "I would use a hash map because lookups are constant time";
    expect(
      removeEcho(reply, "Would you use a hash map or a tree?", overlap(0.1))
        .text,
    ).toBe(reply);
  });
  it("removes each of their words only once, keeping the repeat", () => {
    expect(
      removeEcho(
        "tell me about pricing tell me about pricing sure",
        "Tell me about pricing.",
        overlap(1),
      ).text,
    ).toBe("tell me about pricing sure");
  });
  it("keeps unrelated speech that shares a few common words", () => {
    const mine = "sorry could I just come in on the budget there";
    expect(
      removeEcho(
        mine,
        "The rollout starts in March and the team is ready",
        overlap(1),
      ).text,
    ).toBe(mine);
  });
  it("removes a short echo only when it is the whole line", () => {
    expect(removeEcho("okay", "Okay.", overlap(1)).text).toBe("");
    expect(removeEcho("yes we can", "Can you?", overlap(1)).text).toBe(
      "yes we can",
    );
  });
  it("needs speech at the same time, allowing for the speaker delay", () => {
    const timeline = new SpeechTimeline();
    timeline.add(tone(1000), 5000, 0.01);
    expect(sharedSpeech(tone(1000), 5200, 0.01, timeline)).not.toBeNull();
    expect(sharedSpeech(tone(1000), 6500, 0.01, timeline)).toBeNull();
    expect(sharedSpeech(tone(1000, 0), 5200, 0.01, timeline)).toBeNull();
    expect(timeline.lastBefore(5500)).toBe(5500);
    expect(timeline.lastBefore(9000)).toBe(6000);
    timeline.add(tone(20), 90000, 0.01);
    expect(timeline.audibleAt(5500)).toBe(false);
  });
});
