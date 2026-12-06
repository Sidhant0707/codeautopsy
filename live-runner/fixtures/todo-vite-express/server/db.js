// A tiny JSON-file "database" so the demo has a persistence step.
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "data.json");
const tables = load();

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    return { todos: [] };
  }
}

function persist() {
  fs.writeFileSync(FILE, JSON.stringify(tables, null, 2));
}

function all(table) {
  return tables[table] || [];
}

function find(table, id) {
  return all(table).find((row) => row.id === id) || null;
}

function insert(table, row) {
  tables[table] = [...all(table), row];
  persist();
  return row;
}

function update(table, id, changes) {
  let updated = null;
  tables[table] = all(table).map((row) => (row.id === id ? (updated = { ...row, ...changes }) : row));
  persist();
  return updated;
}

function remove(table, id) {
  tables[table] = all(table).filter((row) => row.id !== id);
  persist();
  return true;
}

module.exports = { all, find, insert, update, remove };
