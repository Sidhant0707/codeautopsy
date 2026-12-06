import { useCallback, useEffect, useState } from "react";
import { createTodo, deleteTodo, fetchTodos, updateTodo, type Todo } from "../lib/api";
import { validateTitle } from "../lib/validate";

export function useTodos() {
  const [todos, setTodos] = useState<Todo[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchTodos()
      .then(setTodos)
      .catch((err) => setError(err.message));
  }, []);

  const addTodo = useCallback(async (text: string) => {
    const problem = validateTitle(text);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    const todo = await createTodo(text.trim());
    setTodos((current) => [...current, todo]);
  }, []);

  const toggleTodo = useCallback(async (id: string) => {
    const updated = await updateTodo(id);
    setTodos((current) => current.map((t) => (t.id === id ? updated : t)));
  }, []);

  const removeTodo = useCallback(async (id: string) => {
    await deleteTodo(id);
    setTodos((current) => current.filter((t) => t.id !== id));
  }, []);

  return { todos, error, addTodo, toggleTodo, removeTodo };
}
