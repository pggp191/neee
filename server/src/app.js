import express from "express";
import cors from "cors";
import { createStore } from "./store.js";

export function createApp(store = createStore()) {
  const app = express();
  app.use(cors());
  app.use(express.json());

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", uptime: process.uptime() });
  });

  app.get("/api/notes", (_req, res) => {
    res.json(store.list());
  });

  app.post("/api/notes", (req, res) => {
    try {
      const note = store.add({
        text: req.body?.text,
        color: req.body?.color,
      });
      res.status(201).json(note);
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  app.delete("/api/notes/:id", (req, res) => {
    const removed = store.remove(req.params.id);
    if (!removed) {
      return res.status(404).json({ error: "Note not found" });
    }
    res.status(204).end();
  });

  return app;
}
