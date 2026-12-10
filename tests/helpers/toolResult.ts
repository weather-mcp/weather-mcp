export interface TextBlocks {
  content: Array<{ type: string; text?: string }>;
}

/** Every text block of a tool result, joined with '\n' — the copied helper, once. */
export function textOf(result: TextBlocks): string {
  return result.content.map((b) => b.text).join('\n');
}
