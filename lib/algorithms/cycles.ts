// lib/algorithms/cycles.ts
//
// Finds groups of files that import each other in a loop (strongly connected
// components with more than one file, or a file that imports itself), using an
// iterative Tarjan so deep graphs can't overflow the call stack.

export function findImportCycles(graph: Record<string, string[]>): string[][] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const groups: string[][] = [];
  let counter = 0;

  const neighbours = (node: string) => graph[node] ?? [];

  for (const start of Object.keys(graph)) {
    if (index.has(start)) continue;

    // Each frame: node and the position of the next neighbour to visit.
    const work: Array<[string, number]> = [[start, 0]];
    index.set(start, counter);
    low.set(start, counter);
    counter++;
    stack.push(start);
    onStack.add(start);

    while (work.length) {
      const frame = work[work.length - 1];
      const [node, i] = frame;
      const next = neighbours(node)[i];

      if (next !== undefined) {
        frame[1]++;
        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter);
          counter++;
          stack.push(next);
          onStack.add(next);
          work.push([next, 0]);
        } else if (onStack.has(next)) {
          low.set(node, Math.min(low.get(node)!, index.get(next)!));
        }
        continue;
      }

      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent)!, low.get(node)!));
      }

      if (low.get(node) === index.get(node)) {
        const group: string[] = [];
        let member: string;
        do {
          member = stack.pop()!;
          onStack.delete(member);
          group.push(member);
        } while (member !== node);

        if (group.length > 1 || neighbours(node).includes(node)) groups.push(group.sort());
      }
    }
  }

  return groups;
}
