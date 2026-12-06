const { randomUUID } = require("crypto");
const db = require("./db");

function normalizeTitle(input) {
  const title = String((input && input.title) || "").trim();
  if (!title) throw new Error("Title is required");
  if (title.length > 80) throw new Error("Title is too long");
  return title;
}

function listTodos() {
  return db.all("todos");
}

function addTodo(input) {
  const title = normalizeTitle(input);
  const todo = { id: randomUUID(), title, done: false, createdAt: new Date().toISOString() };
  db.insert("todos", todo);
  return todo;
}

function toggleTodo(id) {
  const todo = db.find("todos", id);
  if (!todo) return null;
  return db.update("todos", id, { done: !todo.done });
}

function removeTodo(id) {
  return db.remove("todos", id);
}

module.exports = { listTodos, addTodo, toggleTodo, removeTodo };
