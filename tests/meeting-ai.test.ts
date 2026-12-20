import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_SUMMARY_CONTEXT_CHARS,
  MAX_SUMMARY_PROMPT_CHARS,
  buildMeetingContext,
  parseMeetingDraft,
} from "../src/main/meetings/ai-context";
import {
  parseMeetingSelection,
  promptExcerpts,
} from "../src/shared/meeting-ai";
import { DEFAULT_CONTEXT } from "../src/shared/ai";
import { meetingHarness, summaryFixture } from "./meeting-ai-helpers";
import type { AIRequest, ProviderEvent } from "../src/shared/ai";
import { deferred } from "./helpers";
const instances: Awaited<ReturnType<typeof meetingHarness>>[] = [];
async function setup(saved = true) {
  const s = await meetingHarness({ saved });
  instances.push(s);
  return s;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1793196000000);
});
afterEach(async () => {
  for (const s of instances.splice(0)) await s.close();
  vi.useRealTimers();
});
const flush = () => vi.advanceTimersByTimeAsync(0);
describe("P8.2 grounded meeting drafts and frozen sharing", () => {
  it("attaches a temporary generated draft only after exact source text is explicitly persisted, then separately applies", async () => {
    const s = await setup(false);
    s.stop();
    const review = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: review, acknowledged: true });
    await flush();
    expect(s.ai.value.draft!.meetingId).toBeNull();
    await s.recorder.configure({
      settings: { enabled: true, autoSave: false, retentionDays: 30 },
      acknowledged: true,
      applyRetention: true,
    });
    const doc = await s.recorder.saveRetained({
      sessionId: "capture-a",
      title: "Saved retained fixture",
      acknowledged: true,
    });
    await s.ai.attachRetainedDraft(doc);
    const draft = s.ai.value.draft!;
    expect(draft.meetingId).toBe(doc.id);
    expect(
      draft.summary.overview!.evidence.every((item) =>
        item.ref.startsWith(`${doc.id}/`),
      ),
    ).toBe(true);
    expect((await s.recorder.requireStore().get(doc.id)).summary).toBeNull();
    const saved = await s.ai.apply({
      draftId: draft.id,
      meetingId: doc.id,
      expectedRevision: doc.revision,
      sections: ["overview"],
      overwriteManual: false,
    });
    expect(saved.summary!.overview!.text).toBeTruthy();
  });
  it("does not attach an old temporary draft to text changed before persistence", async () => {
    const s = await setup(false);
    s.stop();
    const review = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: review, acknowledged: true });
    await flush();
    await s.recorder.configure({
      settings: { enabled: true, autoSave: false, retentionDays: 30 },
      acknowledged: true,
      applyRetention: true,
    });
    s.events[0]!.text =
      "A different final utterance now occupies this fixture ID.";
    const doc = await s.recorder.saveRetained({
      sessionId: "capture-a",
      title: "Changed retained fixture",
      acknowledged: true,
    });
    await s.ai.attachRetainedDraft(doc);
    expect(s.ai.value.draft!.meetingId).toBeNull();
    expect((await s.recorder.requireStore().get(doc.id)).summary).toBeNull();
  });
  it("cannot resurrect old-profile draft content after async temporary attachment completes", async () => {
    const s = await setup(false);
    s.stop();
    const review = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: review, acknowledged: true });
    await flush();
    await s.recorder.configure({
      settings: { enabled: true, autoSave: false, retentionDays: 30 },
      acknowledged: true,
      applyRetention: true,
    });
    const doc = await s.recorder.saveRetained({
        sessionId: "capture-a",
        title: "Scoped retained fixture",
        acknowledged: true,
      }),
      store = s.recorder.requireStore(),
      segments = await store.contextSegments(doc.id, []),
      gate = deferred<typeof segments>();
    vi.spyOn(store, "contextSegments").mockReturnValueOnce(gate.promise);
    const attachment = s.ai.attachRetainedDraft(doc);
    s.connection.accountId = "account-b";
    s.ai.resetProfile();
    gate.resolve(segments);
    await attachment;
    expect(s.ai.value.draft).toBeNull();
    expect(s.ai.value.textDraft).toBeNull();
    expect(s.ai.value.status).toBe("idle");
  });
  it("does not apply old-account sections after an awaited document read", async () => {
    const s = await setup();
    const review = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: review, acknowledged: true });
    await flush();
    const draft = s.ai.value.draft!,
      store = s.recorder.requireStore(),
      doc = await store.get(s.saved!.id),
      gate = deferred<typeof doc>();
    vi.spyOn(store, "get").mockReturnValueOnce(gate.promise);
    const update = vi.spyOn(store, "update"),
      apply = s.ai.apply({
        draftId: draft.id,
        meetingId: doc.id,
        expectedRevision: doc.revision,
        sections: ["overview"],
        overwriteManual: false,
      });
    s.connection.accountId = "account-b";
    s.ai.resetProfile();
    gate.resolve(doc);
    await expect(apply).rejects.toThrow(/profile changed/);
    expect(update).not.toHaveBeenCalled();
    expect(s.ai.value.draft).toBeNull();
  });
  it("does not overwrite newer account draft state when an older save finishes", async () => {
    const s = await setup();
    const review = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: review, acknowledged: true });
    await flush();
    const draft = s.ai.value.draft!,
      store = s.recorder.requireStore(),
      doc = await store.get(s.saved!.id),
      gate = deferred<typeof doc>();
    vi.spyOn(store, "update").mockReturnValueOnce(gate.promise);
    const apply = s.ai.apply({
      draftId: draft.id,
      meetingId: doc.id,
      expectedRevision: doc.revision,
      sections: ["overview"],
      overwriteManual: false,
    });
    await flush();
    s.connection.accountId = "account-b";
    s.ai.resetProfile();
    gate.resolve(doc);
    await expect(apply).rejects.toThrow(/no old-profile result/);
    expect(s.ai.value.draft).toBeNull();
    expect(s.ai.value.textDraft).toBeNull();
  });
  it("excludes retained temporary text after an account/lifecycle cutoff", async () => {
    const s = await setup(false);
    expect(s.ai.temporaryDocument).not.toBeNull();
    s.ai.resetProfile();
    expect(s.ai.temporaryDocument).toBeNull();
    expect(s.ai.temporarySegments).toEqual([]);
    await expect(s.ai.prepare(s.selection)).rejects.toThrow(
      /transcript|meaningful|No /,
    );
  });
  it("prepares only chosen meeting/source text and makes no request before explicit acknowledgement", async () => {
    const s = await setup(),
      selection = {
        ...s.selection,
        sources: { microphone: true, systemAudio: false, notes: false },
      };
    const id = await s.ai.prepare(selection),
      review = s.assistant.value.review!;
    expect(s.mockProvider.respond).not.toHaveBeenCalled();
    expect(review.meetingContext!.excerpts).toHaveLength(1);
    expect(review.meetingContext!.excerpts[0]!.source).toBe("microphone");
    expect(review.screenshot).toBeNull();
    expect(review.history).toEqual([]);
    expect(review.transcripts).toEqual([]);
    await expect(
      s.ai.ask({ reviewId: id, acknowledged: false }),
    ).rejects.toThrow(/acknowledge/);
    expect(s.mockProvider.respond).not.toHaveBeenCalled();
  });
  it("streams through the shared provider/controller, creates an unsaved validated draft, then saves only explicitly applied sections", async () => {
    const s = await setup(),
      id = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    expect(s.ai.value.status).toBe("draft");
    const draft = s.ai.value.draft!;
    expect(draft.actions[0]!.owner).toBe("I");
    expect(draft.actions[0]!.deadline).toBe("Wednesday");
    expect(
      (await s.recorder.requireStore().get(s.saved!.id)).summary,
    ).toBeNull();
    const saved = await s.ai.apply({
      draftId: draft.id,
      meetingId: s.saved!.id,
      expectedRevision: draft.expectedRevision,
      sections: ["overview", "actions", "decisions"],
      overwriteManual: false,
    });
    expect(saved.summary!.overview!.evidence[0]!.quote).toContain("release");
    expect(saved.actions).toHaveLength(1);
    expect(saved.decisions[0]!.at).toBe(s.events[0]!.startMs);
    expect(saved.notes).toBe("");
  });
  it("keeps meeting replies out of the ordinary live conversation history", async () => {
    const s = await setup(),
      id = await s.ai.prepare({
        ...s.selection,
        purpose: "ask",
        question: "What did we decide?",
      });
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    s.assistant.prepare({
      question: "An unrelated question",
      options: {
        ...DEFAULT_CONTEXT,
        microphone: false,
        systemAudio: false,
        screenshot: false,
        history: true,
      },
    });
    expect(s.assistant.value.review!.history).toEqual([]);
  });
  it("rejects deleted/edited/stale meeting context before transmission", async () => {
    const s = await setup(),
      id = await s.ai.prepare(s.selection),
      doc = await s.recorder.requireStore().get(s.saved!.id);
    doc.notes = "User edit after review";
    await s.recorder.requireStore().update(doc, doc.revision, 30);
    await expect(
      s.ai.ask({ reviewId: id, acknowledged: true }),
    ).rejects.toThrow(/again/);
    expect(s.mockProvider.respond).not.toHaveBeenCalled();
  });
  it("rechecks permission after asynchronous provider preparation and cancels late streamed results", async () => {
    const s = await setup(),
      gate = deferred<void>();
    let fakePosts = 0;
    s.mockProvider.respond.mockImplementationOnce(async function* (
      request: AIRequest,
      _signal: AbortSignal,
      guard?: () => boolean,
    ): AsyncGenerator<ProviderEvent> {
      void _signal;
      await gate.promise;
      if (guard && !guard())
        throw Error("Scope changed after fixture token renewal");
      fakePosts++;
      yield {
        type: "complete",
        text: JSON.stringify(summaryFixture(request.meetingContext!)),
      };
    });
    const id = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    await s.recorder.requireStore().delete(s.saved!.id);
    gate.resolve();
    await flush();
    expect(fakePosts).toBe(0);
    expect(s.ai.value.draft).toBeNull();
    expect(s.ai.value.status).toBe("error");
  });
  it("never overwrites manual notes/edited sections during regeneration without explicit replacement approval", async () => {
    const s = await setup(),
      doc = await s.recorder.requireStore().get(s.saved!.id);
    doc.notes = "Manual notes must survive";
    doc.editedSections = ["overview"];
    await s.recorder.requireStore().update(doc, doc.revision, 30);
    const id = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    const draft = s.ai.value.draft!;
    const apply = {
      draftId: draft.id,
      meetingId: doc.id,
      expectedRevision: draft.expectedRevision,
      sections: ["overview"],
      overwriteManual: false,
    };
    await expect(s.ai.apply(apply)).rejects.toThrow(/manual edits/);
    expect((await s.recorder.requireStore().get(doc.id)).notes).toBe(doc.notes);
    const saved = await s.ai.apply({ ...apply, overwriteManual: true });
    expect(saved.notes).toBe(doc.notes);
    expect(saved.summary!.overview!.authorship).toBe("ai");
  });
  it("rejects malformed or unsupported evidence and never automatically saves a failed draft", async () => {
    const s = await setup();
    s.mockProvider.respond.mockImplementationOnce(async function* () {
      yield { type: "complete", text: "Malformed fixture summary" };
    });
    const id = await s.ai.prepare(s.selection);
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    expect(s.ai.value.status).toBe("error");
    expect(s.ai.value.draft).toBeNull();
    expect(
      (await s.recorder.requireStore().get(s.saved!.id)).summary,
    ).toBeNull();
  });
  it("supports retained temporary context after Stop without creating history or reactivating capture", async () => {
    const s = await setup(false);
    s.stop();
    const id = await s.ai.prepare(s.selection);
    expect(s.capture().state).toBe("STOPPED");
    expect(s.ai.temporaryDocument).not.toBeNull();
    expect(s.recorder.value.locked).toBe(true);
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    expect(s.ai.value.draft!.meetingId).toBeNull();
    expect(s.ai.value.status).toBe("draft");
    expect(s.capture().state).toBe("STOPPED");
  });
  it("rejects invalid selections, cross-meeting refs, empty context and expired temporary excerpts", async () => {
    const s = await setup(false);
    expect(() =>
      parseMeetingSelection({ ...s.selection, meetingIds: ["unrelated"] }),
    ).toThrow();
    await expect(
      s.ai.prepare({ ...s.selection, segmentIds: ["other/capture/segment"] }),
    ).rejects.toThrow(/unavailable/);
    const id = await s.ai.prepare(s.selection);
    s.events.splice(0);
    await expect(
      s.ai.ask({ reviewId: id, acknowledged: true }),
    ).rejects.toThrow(/again/);
    expect(s.mockProvider.respond).not.toHaveBeenCalled();
  });
  it("bounds context text and validates literal owners/deadlines while preserving uncertainty", async () => {
    const s = await setup(),
      doc = s.saved!,
      segments = s.db().contextSegments(doc.id, []),
      context = buildMeetingContext([doc], segments, s.selection),
      fixture = summaryFixture(context);
    fixture.actions[0]!.owner = "Imaginary owner";
    fixture.actions[0]!.deadline = "2099-01-01";
    fixture.actions[0]!.uncertainty = "uncertain";
    const draft = parseMeetingDraft(
      JSON.stringify(fixture),
      context,
      "fixture-plan",
      Date.now(),
    );
    expect(draft.actions[0]!.owner).toBeNull();
    expect(draft.actions[0]!.deadline).toBeNull();
    expect(draft.actions[0]!.uncertainty).toBe("uncertain");
    // An unverifiable quote is dropped instead of discarding the notes.
    fixture.actions[0]!.evidence[0]!.quote = "Made up supporting quote";
    const loose = parseMeetingDraft(
      "```json\n" +
        JSON.stringify({ ...fixture, title: "Release review" }) +
        "\n```",
      context,
      null,
      Date.now(),
    );
    expect(loose.actions[0]!.evidence).toEqual([]);
    expect(loose.title).toBe("Release review");
    expect(() =>
      parseMeetingDraft("Sorry, I cannot help.", context, null, Date.now()),
    ).toThrow(/expected format/);
    const long = Array.from({ length: 200 }, (_, index) => ({
      ...segments[0]!,
      id: `large-${index}`,
      text: "Bounded text ".repeat(600),
    }));
    const bounded = buildMeetingContext([doc], long, s.selection);
    expect(
      bounded.excerpts.reduce((sum, excerpt) => sum + excerpt.text.length, 0),
    ).toBeLessThanOrEqual(MAX_SUMMARY_CONTEXT_CHARS);
    expect(JSON.stringify(promptExcerpts(bounded)).length).toBeLessThanOrEqual(
      MAX_SUMMARY_PROMPT_CHARS,
    );
    expect(bounded.notices.some((notice) => notice.includes("bounded"))).toBe(
      true,
    );
  });
  it("writes notes from the whole of a 90-minute meeting, citing short references", async () => {
    const s = await setup(),
      doc = s.saved!,
      [first] = s.db().contextSegments(doc.id, []);
    // A line every 5 seconds for 90 minutes.
    const meeting = Array.from({ length: 1080 }, (_, index) => ({
      ...first!,
      id: `long-${String(index).padStart(4, "0")}`,
      startMs: first!.startMs + index * 5000,
      endMs: first!.startMs + index * 5000 + 4000,
      text: `Point ${index}: ${"we discussed the plan ".repeat(3)}`,
    }));
    const context = buildMeetingContext([doc], meeting, s.selection);
    // Every line fits: notes see the start and the end of the meeting.
    expect(context.excerpts).toHaveLength(1080);
    expect(context.excerpts[0]!.text).toContain("Point 0:");
    expect(context.excerpts.at(-1)!.text).toContain("Point 1079:");
    const sent = promptExcerpts(context) as { ref: string; at: string }[];
    expect(sent[0]).toMatchObject({ ref: "E1", at: "0:00:00" });
    expect(sent.at(-1)).toMatchObject({ ref: "E1080", at: "1:29:55" });
    expect(JSON.stringify(sent)).not.toContain(doc.id);
    // A draft cites the short reference; evidence keeps the full one.
    const quote = "we discussed the plan";
    const draft = parseMeetingDraft(
      JSON.stringify({
        overview: { text: "Plan review.", evidence: [{ ref: "E1080", quote }] },
        decisions: [{ text: "Keep the plan.", evidence: [{ ref: "E2", quote }] }],
      }),
      context,
      null,
      Date.now(),
    );
    expect(draft.summary.overview!.evidence).toEqual([
      { ref: context.excerpts.at(-1)!.ref, quote },
    ]);
    expect(draft.decisions[0]!.at).toBe(meeting[1]!.startMs);
    // An unknown short reference is dropped like any unverifiable quote.
    expect(
      parseMeetingDraft(
        JSON.stringify({
          overview: { text: "Plan.", evidence: [{ ref: "E9999", quote }] },
        }),
        context,
        null,
        Date.now(),
      ).summary.overview!.evidence,
    ).toEqual([]);
  });
  it("refreshes an expired ChatGPT model list before writing notes", async () => {
    let refresh = async () => {};
    const s = await meetingHarness({ ready: () => refresh() });
    instances.push(s);
    const status = await s.mockProvider.inspect();
    // Five minutes after the last answer the model list has expired.
    s.mockProvider.inspect.mockResolvedValue({ ...status, ready: false });
    await s.assistant.inspect();
    expect(s.assistant.routing.ready).toBe(false);
    refresh = async () => {
      s.mockProvider.inspect.mockResolvedValue(status);
      await s.assistant.inspect();
    };
    await s.ai.prepare(s.selection);
    expect(s.assistant.value.review?.meetingContext?.purpose).toBe("summary");
  });
  it("reads every saved segment for notes, not only the newest 100", async () => {
    const s = await setup(),
      doc = s.saved!,
      [first] = s.db().contextSegments(doc.id, []);
    const extra = Array.from({ length: 150 }, (_, index) => ({
      ...s.events[0]!,
      id: `extra-${index}`,
      sessionId: first!.sessionId,
      // Earlier in the same capture: segments cannot end in the future.
      startMs: first!.startMs - 1_000_000 + index * 5000,
      endMs: first!.startMs - 996_000 + index * 5000,
      text: `Extra point number ${index} for the notes.`,
    }));
    // At most 100 segments go in one write.
    for (const part of [extra.slice(0, 75), extra.slice(75)])
      s.db().append(doc.id, first!.sessionId, part, 30);
    expect(s.db().contextSegments(doc.id, [])).toHaveLength(100);
    expect(s.db().contextSegments(doc.id, [], true)).toHaveLength(153);
    await s.ai.prepare(s.selection);
    const review = s.assistant.value.review!;
    expect(review.meetingContext!.excerpts).toHaveLength(153);
    expect(review.prompt).toContain("Extra point number 0 ");
    expect(review.notices.join(" ")).not.toContain("latest 5,000");
  });
  it("cancels in-flight meeting work without accepting a late fixture completion", async () => {
    const s = await setup(),
      gate = deferred<ProviderEvent>();
    s.mockProvider.respond.mockImplementationOnce(async function* () {
      yield { type: "text", text: "Partial fixture" };
      yield await gate.promise;
    });
    const id = await s.ai.prepare({
      ...s.selection,
      purpose: "ask",
      question: "What happened?",
    });
    await s.ai.ask({ reviewId: id, acknowledged: true });
    await flush();
    s.ai.cancel();
    gate.resolve({ type: "complete", text: "Late fixture" });
    await flush();
    expect(s.ai.value.textDraft).toBeNull();
    expect(s.assistant.value.responses.at(-1)!.status).toBe("cancelled");
  });
});
