export interface Todo {
  id: string;
  title: string;
  done: boolean;
  createdAt: string;
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  if (!res.ok) throw new Error(`Request failed: ${res.status}`);
  return res.json() as Promise<T>;
}

export function fetchTodos() {
  return request<Todo[]>("/todos");
}

export function createTodo(title: string) {
  return request<Todo>("/todos", { method: "POST", body: JSON.stringify({ title }) });
}

export function updateTodo(id: string) {
  return request<Todo>(`/todos/${id}/toggle`, { method: "PATCH" });
}

export function deleteTodo(id: string) {
  return request<{ ok: boolean }>(`/todos/${id}`, { method: "DELETE" });
}
