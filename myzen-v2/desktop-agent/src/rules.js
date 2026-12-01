// Fallback classification rules, mirroring supabase/schema.sql. With Supabase configured the agent
// uses the app_category_rules table (returned at login) so managers can change them centrally.
const DEFAULT_RULES = [
  ['app', 'Visual Studio Code', 'productive'], ['app', 'IntelliJ', 'productive'], ['app', 'PyCharm', 'productive'],
  ['app', 'Postman', 'productive'], ['app', 'Figma', 'productive'],
  ['app', 'Jupyter', 'productive'], ['app', 'Excel', 'productive'],
  // Windows (migration 003). Match by process name (case-insensitive) or the app's display name; title rules look at the window title.
  ['app', 'Google Chrome', 'productive'], ['app', 'chrome.exe', 'productive'], ['app', 'Microsoft Excel', 'productive'], ['app', 'EXCEL.EXE', 'productive'],
  ['app', 'Claude', 'productive'], ['app', 'claude.exe', 'productive'], ['app', 'Grok', 'productive'], ['app', 'Grok Bot', 'productive'], ['app', 'grok.exe', 'productive'],
  ['domain', 'grok.com', 'productive'],
  ['title', 'Claude', 'productive'], ['title', 'Grok', 'productive'], ['title', 'ChatGPT', 'productive'], ['title', 'Gemini', 'productive'],
  ['title', 'Perplexity', 'productive'], ['title', 'Copilot', 'productive'],
  ['app', 'File Explorer', 'unproductive'], ['app', 'Windows Explorer', 'unproductive'], ['app', 'explorer.exe', 'unproductive'],
  ['app', 'Terminal', 'unproductive'], ['app', 'Windows Terminal', 'unproductive'], ['app', 'WindowsTerminal.exe', 'unproductive'],
  ['app', 'cmd.exe', 'unproductive'], ['app', 'Command Prompt', 'unproductive'], ['app', 'powershell.exe', 'unproductive'], ['app', 'Windows PowerShell', 'unproductive'],
  ['app', 'pwsh.exe', 'unproductive'], ['app', 'PowerShell 7', 'unproductive'],
  ['title', 'YouTube', 'unproductive'], ['title', 'Facebook', 'unproductive'], ['title', 'Instagram', 'unproductive'], ['title', 'Netflix', 'unproductive'], ['title', 'Reddit', 'unproductive'],
  // AI tools count as productive by default (same list as migration 002).
  ['app', 'ChatGPT', 'productive'], ['app', 'Claude', 'productive'], ['app', 'Cursor', 'productive'], ['app', 'Copilot', 'productive'],
  ['app', 'Gemini', 'productive'], ['app', 'Perplexity', 'productive'], ['app', 'Windsurf', 'productive'],
  ['domain', 'chatgpt.com', 'productive'], ['domain', 'chat.openai.com', 'productive'], ['domain', 'openai.com', 'productive'],
  ['domain', 'claude.ai', 'productive'], ['domain', 'anthropic.com', 'productive'], ['domain', 'gemini.google.com', 'productive'],
  ['domain', 'perplexity.ai', 'productive'], ['domain', 'copilot.microsoft.com', 'productive'], ['domain', 'huggingface.co', 'productive'],
  ['domain', 'kaggle.com', 'productive'],
  ['app', 'Slack', 'neutral'], ['app', 'Teams', 'neutral'], ['app', 'Zoom', 'neutral'], ['app', 'Outlook', 'neutral'],
  ['domain', 'github.com', 'productive'], ['domain', 'gitlab.com', 'productive'], ['domain', 'stackoverflow.com', 'productive'],
  ['domain', 'developer.mozilla.org', 'productive'], ['domain', 'supabase.com', 'productive'], ['domain', 'arxiv.org', 'productive'],
  ['domain', 'youtube.com', 'unproductive'], ['domain', 'facebook.com', 'unproductive'], ['domain', 'instagram.com', 'unproductive'],
  ['domain', 'reddit.com', 'unproductive'], ['domain', 'netflix.com', 'unproductive'], ['domain', 'x.com', 'unproductive'],
].map(([type, pattern, category]) => ({ type, pattern, category }))

// What a rule is compared with:
//   app    -> the app's display name OR its process name, case-insensitive substring ("chrome.exe" == "Google Chrome")
//   title  -> the window title (read on this PC only; never stored or uploaded)
//   domain -> the browser host, when the OS provides one (macOS); on Windows titles stand in for it
// A domain hit beats a title hit beats an app hit; within one kind the longest (most specific) pattern wins.
function categorize(rules, win, host) {
  const list = rules && rules.length ? rules : DEFAULT_RULES
  const w = typeof win === 'string' || win == null ? { app: win } : win
  const app = (w.app || '').toLowerCase()
  const exe = (w.exe || '').toLowerCase()
  const exeBase = exe.replace(/\.exe$/, '')
  const title = (w.title || '').toLowerCase()
  const best = (test) => {
    let hit = null
    for (const r of list) {
      if (!r.pattern || !test(r)) continue
      if (!hit || r.pattern.length > hit.pattern.length) hit = r
    }
    return hit
  }
  if (host) {
    const h = host.toLowerCase()
    const hit = best((r) => r.type === 'domain' && (h === r.pattern.toLowerCase() || h.endsWith('.' + r.pattern.toLowerCase())))
    if (hit) return hit.category
  }
  if (title) {
    const hit = best((r) => r.type === 'title' && title.includes(r.pattern.toLowerCase()))
    if (hit) return hit.category
  }
  const hit = best((r) => {
    if (r.type !== 'app') return false
    const p = r.pattern.toLowerCase()
    return app.includes(p) || exe.includes(p) || (exeBase && exeBase === p)
  })
  return hit ? hit.category : 'neutral'
}

// Only the host is ever stored: paths and query strings can contain personal data.
function toHost(url) {
  if (!url) return null
  try {
    return new URL(url).hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}

module.exports = { DEFAULT_RULES, categorize, toHost }
