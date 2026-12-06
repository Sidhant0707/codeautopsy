import type { Todo } from "../lib/api";

interface Props {
  todos: Todo[];
  onToggle: (id: string) => void;
  onRemove: (id: string) => void;
}

export function TodoList({ todos, onToggle, onRemove }: Props) {
  if (!todos.length) return <p className="empty">Nothing to do yet.</p>;
  return (
    <ul className="todo-list">
      {todos.map((todo) => (
        <li key={todo.id} className={todo.done ? "done" : ""}>
          <label>
            <input type="checkbox" checked={todo.done} onChange={() => onToggle(todo.id)} />
            {todo.title}
          </label>
          <button type="button" aria-label={`Delete ${todo.title}`} onClick={() => onRemove(todo.id)}>
            ×
          </button>
        </li>
      ))}
    </ul>
  );
}
