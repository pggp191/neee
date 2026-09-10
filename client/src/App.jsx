import { useEffect, useState } from "react";
import { api } from "./api.js";

const COLORS = [
  { id: "amber", label: "Amber" },
  { id: "sky", label: "Sky" },
  { id: "rose", label: "Rose" },
  { id: "lime", label: "Lime" },
];

export default function App() {
  const [notes, setNotes] = useState([]);
  const [text, setText] = useState("");
  const [color, setColor] = useState("amber");
  const [status, setStatus] = useState("loading");
  const [error, setError] = useState(null);

  async function refresh() {
    try {
      const data = await api.listNotes();
      setNotes(data);
      setStatus("ready");
    } catch (err) {
      setError(err.message);
      setStatus("error");
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function handleAdd(e) {
    e.preventDefault();
    if (!text.trim()) return;
    try {
      await api.addNote(text, color);
      setText("");
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDelete(id) {
    try {
      await api.deleteNote(id);
      await refresh();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="app">
      <header className="header">
        <h1>
          <span className="dot" /> neee
        </h1>
        <p className="subtitle">A tiny notes board · React + Express</p>
      </header>

      <form className="composer" onSubmit={handleAdd}>
        <input
          className="composer-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Write a note…"
          aria-label="Note text"
        />
        <div className="swatches" role="radiogroup" aria-label="Note color">
          {COLORS.map((c) => (
            <button
              type="button"
              key={c.id}
              className={`swatch swatch-${c.id} ${
                color === c.id ? "swatch-active" : ""
              }`}
              onClick={() => setColor(c.id)}
              aria-label={c.label}
              aria-pressed={color === c.id}
            />
          ))}
        </div>
        <button className="add-btn" type="submit">
          + Add
        </button>
      </form>

      {error && <div className="banner error">{error}</div>}
      {status === "loading" && <div className="banner">Loading notes…</div>}

      <section className="board">
        {notes.map((note) => (
          <article key={note.id} className={`note note-${note.color}`}>
            <p className="note-text">{note.text}</p>
            <footer className="note-footer">
              <time>{new Date(note.createdAt).toLocaleTimeString()}</time>
              <button
                className="delete-btn"
                onClick={() => handleDelete(note.id)}
                aria-label="Delete note"
              >
                ×
              </button>
            </footer>
          </article>
        ))}
        {status === "ready" && notes.length === 0 && (
          <div className="empty">No notes yet — add your first one above.</div>
        )}
      </section>
    </div>
  );
}
