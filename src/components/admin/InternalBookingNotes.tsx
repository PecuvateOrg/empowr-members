"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { saveInternalBookingNote } from "@/lib/internal-booking-note-actions";
import type { InternalBookingNote, NoteTarget } from "@/lib/internal-booking-notes";

export function InternalBookingNotes({
  notes,
  target,
}: {
  notes: InternalBookingNote[];
  target?: NoteTarget;
}) {
  if (!notes.length && !target) return null;
  const sorted = [...notes].sort((a, b) =>
    Number(b.no_photo_video) - Number(a.no_photo_video) ||
    Number(b.important) - Number(a.important) ||
    b.updated_at.localeCompare(a.updated_at)
  );
  return (
    <section aria-label="Internal session notes" className="ph-no-capture mt-2 space-y-2 text-sm">
      {sorted.map((note) => (
        <div key={note.id} className={`min-w-0 rounded-lg border p-2 ${note.important || note.no_photo_video ? "border-red-dark bg-red-soft text-red-dark" : "border-line bg-card text-black"}`}>
          <p className="font-bold">
            {note.no_photo_video ? "No photos or video" : note.important ? "Important session note" : "Internal session note"}
            {note.no_photo_video && note.important && " · Important"}
          </p>
          <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{note.body}</p>
          {target && <NoteEditor key={note.revision} note={note} target={target} />}
        </div>
      ))}
      {target && <NoteEditor target={target} />}
    </section>
  );
}

function NoteEditor({ target, note }: { target: NoteTarget; note?: InternalBookingNote }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [newId, setNewId] = useState<string>();

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const fields = {
      body: String(form.get("body") ?? ""),
      important: form.has("important"),
      noPhotoVideo: form.has("noPhotoVideo"),
    };
    const remove = (event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "remove";
    if (remove && !window.confirm("Remove this internal session note?")) return;

    const noteId = note?.id ?? newId ?? crypto.randomUUID();
    if (!note) setNewId(noteId);
    setPending(true);
    setError("");
    try {
      const failure = await saveInternalBookingNote({
        target,
        noteId,
        change: note
          ? remove
            ? { action: "remove", revision: note.revision }
            : { action: "edit", revision: note.revision, ...fields }
          : { action: "create", ...fields },
      });
      if (failure) {
        setError(failure);
      } else {
        setNewId(undefined);
        setOpen(false);
        router.refresh();
      }
    } catch {
      setError("Could not save the change. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  }

  if (!open) return (
    <button type="button" onClick={() => setOpen(true)} className="min-h-9 font-bold text-blue-dark underline">
      {note ? "Edit or remove note" : "Add internal note"}
    </button>
  );

  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-line bg-white p-2 text-black">
      <fieldset disabled={pending} className="space-y-2">
        <label className="block font-semibold">
          Internal session note
          <textarea name="body" defaultValue={note?.body} required maxLength={2000} rows={3} className="block w-full rounded-lg border border-line p-2" />
        </label>
        <label className="block"><input type="checkbox" name="important" defaultChecked={note?.important} /> Important (including safeguarding)</label>
        <label className="block"><input type="checkbox" name="noPhotoVideo" defaultChecked={note?.no_photo_video} /> No photos or video</label>
        <div className="flex flex-wrap gap-3">
          <button type="submit" className="rounded-lg bg-blue px-3 py-2 font-bold text-white">{pending ? "Saving…" : "Save note"}</button>
          <button type="button" onClick={() => { setOpen(false); setError(""); setNewId(undefined); }} className="font-bold underline">Cancel</button>
          {note && <button type="submit" value="remove" formNoValidate className="font-bold text-red-dark underline">Remove note</button>}
        </div>
      </fieldset>
      {error && <p role="alert" className="font-semibold text-red-dark">{error}</p>}
    </form>
  );
}

export function InternalNotesUnavailable() {
  return <p role="alert" className="rounded-lg bg-red-soft p-3 text-sm font-bold text-red-dark">
    Internal session notes are unavailable. Confirm safeguarding and photo restrictions with staff before check-in or photography.
  </p>;
}
