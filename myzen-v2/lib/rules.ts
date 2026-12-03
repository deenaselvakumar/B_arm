export const CATEGORIES = ['productive', 'neutral', 'unproductive'] as const

// Same defaults as supabase/schema.sql (001 + 002 + 003), shown in demo mode. AI tools are productive by default.
export const RULE_TYPES = ['app', 'domain', 'title'] as const
export type RuleType = (typeof RULE_TYPES)[number]

export const DEFAULT_RULES: { rule_type: RuleType; pattern: string; category: (typeof CATEGORIES)[number] }[] = [
  ...['Visual Studio Code', 'IntelliJ', 'PyCharm', 'Postman', 'Figma', 'Jupyter', 'Excel', 'EXCEL.EXE', 'Microsoft Excel', 'ChatGPT', 'Claude', 'claude.exe', 'Grok', 'Grok Bot', 'grok.exe', 'Cursor', 'Copilot', 'Gemini', 'Perplexity', 'Windsurf', 'Google Chrome', 'chrome.exe'].map((pattern) => ({ rule_type: 'app' as const, pattern, category: 'productive' as const })),
  ...['Slack', 'Teams', 'Zoom', 'Outlook'].map((pattern) => ({ rule_type: 'app' as const, pattern, category: 'neutral' as const })),
  ...['github.com', 'gitlab.com', 'stackoverflow.com', 'developer.mozilla.org', 'supabase.com', 'arxiv.org', 'chatgpt.com', 'chat.openai.com', 'openai.com', 'anthropic.com', 'gemini.google.com', 'perplexity.ai', 'copilot.microsoft.com', 'huggingface.co', 'kaggle.com'].map((pattern) => ({ rule_type: 'domain' as const, pattern, category: 'productive' as const })),
  ...['File Explorer', 'Windows Explorer', 'explorer.exe', 'Terminal', 'Windows Terminal', 'WindowsTerminal.exe', 'cmd.exe', 'Command Prompt', 'powershell.exe', 'Windows PowerShell', 'pwsh.exe', 'PowerShell 7'].map((pattern) => ({ rule_type: 'app' as const, pattern, category: 'unproductive' as const })),
  ...['Claude', 'Grok', 'ChatGPT', 'Gemini', 'Perplexity', 'Copilot'].map((pattern) => ({ rule_type: 'title' as const, pattern, category: 'productive' as const })),
  ...['YouTube', 'Facebook', 'Instagram', 'Netflix', 'Reddit'].map((pattern) => ({ rule_type: 'title' as const, pattern, category: 'unproductive' as const })),
  ...['claude.ai', 'grok.com'].map((pattern) => ({ rule_type: 'domain' as const, pattern, category: 'productive' as const })),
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
