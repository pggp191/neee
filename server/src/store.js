import { randomUUID } from "node:crypto";

// Simple in-memory store. Data resets when the process restarts; this keeps the
// development environment dependency-free (no database required to run locally).
export function createStore(seed = true) {
  const notes = new Map();

  function add({ text, color }) {
    const trimmed = String(text ?? "").trim();
    if (!trimmed) {
      throw new Error("Note text is required");
    }
    const note = {
      id: randomUUID(),
      text: trimmed,
      color: color || "amber",
      createdAt: new Date().toISOString(),
    };
    notes.set(note.id, note);
    return note;
  }

  function list() {
    return [...notes.values()].sort((a, b) =>
      b.createdAt.localeCompare(a.createdAt)
    );
  }

  function remove(id) {
    return notes.delete(id);
  }

  if (seed) {
    add({ text: "Welcome to neee — click + to add a note", color: "amber" });
    add({ text: "Notes are served by the Express API", color: "sky" });
  }

  return { add, list, remove };
}
