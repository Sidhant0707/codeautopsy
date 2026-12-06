import { TodoForm } from "./components/TodoForm";
import { TodoList } from "./components/TodoList";
import { useTodos } from "./hooks/useTodos";

export default function App() {
  const { todos, error, addTodo, toggleTodo, removeTodo } = useTodos();
  return (
    <main className="app">
      <h1>Todos</h1>
      <TodoForm onAdd={addTodo} />
      {error && <p className="error">{error}</p>}
      <TodoList todos={todos} onToggle={toggleTodo} onRemove={removeTodo} />
    </main>
  );
}
