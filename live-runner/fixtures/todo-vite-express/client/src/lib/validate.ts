export function validateTitle(text: string): string | null {
  const title = text.trim();
  if (!title) return "Write something first.";
  if (title.length > 80) return "Keep it under 80 characters.";
  return null;
}
