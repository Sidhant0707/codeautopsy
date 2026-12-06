const express = require("express");
const { listTodos, addTodo, toggleTodo, removeTodo } = require("./todos");

const app = express();
app.use(express.json());

app.get("/api/todos", (req, res) => {
  res.json(listTodos());
});

app.post("/api/todos", (req, res) => {
  try {
    const todo = addTodo(req.body);
    res.status(201).json(todo);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.patch("/api/todos/:id/toggle", (req, res) => {
  const todo = toggleTodo(req.params.id);
  if (!todo) return res.status(404).json({ error: "Not found" });
  res.json(todo);
});

app.delete("/api/todos/:id", (req, res) => {
  removeTodo(req.params.id);
  res.json({ ok: true });
});

const port = process.env.API_PORT || 3001;
app.listen(port, () => console.log(`API listening on http://localhost:${port}`));
