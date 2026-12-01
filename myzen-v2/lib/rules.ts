export const CATEGORIES = ['productive', 'neutral', 'unproductive'] as const

// Same defaults as supabase/schema.sql (001 + 002), shown in demo mode. AI tools are productive by default.
export const DEFAULT_RULES: { rule_type: 'app' | 'domain'; pattern: string; category: (typeof CATEGORIES)[number] }[] = [
  ...['Visual Studio Code', 'IntelliJ', 'PyCharm', 'Terminal', 'Postman', 'Figma', 'Jupyter', 'Excel', 'ChatGPT', 'Claude', 'Cursor', 'Copilot', 'Gemini', 'Perplexity', 'Windsurf'].map((pattern) => ({ rule_type: 'app' as const, pattern, category: 'productive' as const })),
  ...['Slack', 'Teams', 'Zoom', 'Outlook'].map((pattern) => ({ rule_type: 'app' as const, pattern, category: 'neutral' as const })),
  ...['github.com', 'gitlab.com', 'stackoverflow.com', 'developer.mozilla.org', 'supabase.com', 'arxiv.org', 'chatgpt.com', 'chat.openai.com', 'openai.com', 'claude.ai', 'anthropic.com', 'gemini.google.com', 'perplexity.ai', 'copilot.microsoft.com', 'huggingface.co', 'kaggle.com'].map((pattern) => ({ rule_type: 'domain' as const, pattern, category: 'productive' as const })),
  ...['youtube.com', 'facebook.com', 'instagram.com', 'reddit.com', 'netflix.com', 'x.com'].map((pattern) => ({ rule_type: 'domain' as const, pattern, category: 'unproductive' as const })),
]

export function cleanPattern(type: string, raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  let p = raw.trim()
  if (type === 'domain') p = p.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/[/?#].*$/, '')
  if (!p || p.length > 100) return null
  if (type === 'domain' && !/^[a-z0-9.-]+$/.test(p)) return null
  return p
}
