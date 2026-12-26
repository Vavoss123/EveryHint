import { useState } from "react";
import type { MeetingState } from "../../shared/meetings";
import { MAX_TRAINING_MEETINGS } from "../../shared/meeting-sharing";
import { meetingResult, meetingScope } from "./useMeetings";
/** Exports the ticked calls as one file for training an AI model. */
export function TrainingExport({
  state,
  selected,
  listed,
  onSelect,
}: {
  state: MeetingState;
  selected: string[];
  listed: string[];
  onSelect: (ids: string[]) => void;
}) {
  const [ack, setAck] = useState(false),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState<string | null>(null),
    [error, setError] = useState<string | null>(null);
  const days = state.preferences.retentionDays;
  async function run() {
    setBusy(true);
    setMessage(null);
    setError(null);
    try {
      const result = meetingResult(
        await window.everyhint.meetings.exportTraining(
          meetingScope(state, { ids: selected, acknowledged: ack }),
        ),
      );
      setMessage(
        result.cancelled
          ? "Export cancelled; no file created."
          : `Exported ${result.conversations} conversation(s) to ${result.name}.${
              result.skipped.length
                ? ` Left out, because only one side was recorded: ${result.skipped.join(", ")}.`
                : ""
            }`,
      );
      setAck(false);
    } catch (error) {
      setError(
        error instanceof Error ? error.message : "The training export failed.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card panel-stack" aria-label="AI training export">
      <h2>Export for AI training</h2>
      <p>
        Tick calls below to save them as one JSONL file, with one conversation
        per line. What they said becomes the user's messages and what you said
        becomes the assistant's, so a model learns to reply as you do.
      </p>
      <small>
        Names, numbers and anything else said on the calls stay in the file. It
        is not encrypted.
        {days
          ? ` Saved calls are deleted after ${days} days, so export them before then or change this in Settings → Privacy & Data.`
          : ""}
      </small>
      <div className="button-row">
        <button
          className="secondary"
          disabled={busy || !listed.some((id) => !selected.includes(id))}
          onClick={() =>
            onSelect(
              [...new Set([...selected, ...listed])].slice(
                0,
                MAX_TRAINING_MEETINGS,
              ),
            )
          }
        >
          Select all on this page
        </button>
        <button
          className="secondary"
          disabled={busy || !selected.length}
          onClick={() => onSelect([])}
        >
          Clear selection
        </button>
      </div>
      <label className="ai-choice">
        <input
          type="checkbox"
          aria-label="Confirm calls may be used for AI training"
          checked={ack}
          onChange={(event) => setAck(event.target.checked)}
        />
        The people on these calls agreed to their words being used to train an
        AI, and I authorise creating this unencrypted copy.
      </label>
      <button
        className="primary"
        disabled={!ack || busy || !selected.length}
        onClick={() => void run()}
      >
        Export {selected.length} call(s)
      </button>
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="error-message">
          {error}
        </p>
      )}
    </section>
  );
}
