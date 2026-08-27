import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";

async function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

test("health endpoint returns ok", async () => {
  const { server, base } = await listen(createApp(createStore(false)));
  try {
    const res = await fetch(`${base}/api/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, "ok");
  } finally {
    server.close();
  }
});

test("create, list and delete a note", async () => {
  const { server, base } = await listen(createApp(createStore(false)));
  try {
    const created = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "Buy milk", color: "sky" }),
    });
    assert.equal(created.status, 201);
    const note = await created.json();
    assert.equal(note.text, "Buy milk");
    assert.equal(note.color, "sky");

    const listed = await (await fetch(`${base}/api/notes`)).json();
    assert.equal(listed.length, 1);

    const del = await fetch(`${base}/api/notes/${note.id}`, {
      method: "DELETE",
    });
    assert.equal(del.status, 204);

    const empty = await (await fetch(`${base}/api/notes`)).json();
    assert.equal(empty.length, 0);
  } finally {
    server.close();
  }
});

test("rejects empty note text", async () => {
  const { server, base } = await listen(createApp(createStore(false)));
  try {
    const res = await fetch(`${base}/api/notes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "   " }),
    });
    assert.equal(res.status, 400);
  } finally {
    server.close();
  }
});
