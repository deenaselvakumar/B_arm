'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { 
  LayoutDashboard, 
  Users, 
  FileText, 
  Activity, 
  BarChart3, 
  LogOut,
  Camera,
  UserPlus,
  Settings as SettingsIcon,
  Tags,
  CalendarDays,
  Moon,
  Sun,
  Menu,
  X
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSnapshot } from '@/components/SnapshotProvider'

interface SidebarProps {
  children: React.ReactNode
}

export default function Sidebar({ children }: SidebarProps) {
  const pathname = usePathname()
  const router = useRouter()
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false)

  const navigation = [
    { name: 'Dashboard', href: '/dashboard', icon: LayoutDashboard },
    { name: 'Real Time', href: '/real-time', icon: Activity },
    { name: 'Analytics', href: '/analytics', icon: BarChart3 },
    { name: 'Reports', href: '/reports', icon: FileText },
    { name: 'User Detail', href: '/user-detail', icon: Users },
    { name: 'Screenshots', href: '/screenshots', icon: Camera },
    { name: 'Employees', href: '/employees', icon: UserPlus },
    { name: 'Calendar', href: '/calendar', icon: CalendarDays },
    { name: 'Productivity Rules', href: '/rules', icon: Tags },
    { name: 'Settings', href: '/settings', icon: SettingsIcon },
  ]

  const { snap } = useSnapshot()
  const [dark, setDark] = useState(false)
  useEffect(() => { setDark(document.documentElement.classList.contains('dark')) }, [])
  const toggleTheme = () => {
    const next = !dark
    document.documentElement.classList.toggle('dark', next)
    try { localStorage.setItem('myzen-theme', next ? 'dark' : 'light') } catch { /* private mode */ }
    setDark(next)
  }

  const handleLogout = async () => {
    await fetch('/api/logout', { method: 'POST' })
    router.push('/')
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="print:hidden lg:hidden fixed top-0 left-0 right-0 bg-white border-b border-gray-200 z-40 px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center space-x-3">
            <div className="w-8 h-8 bg-blue-500 rounded-lg flex items-center justify-center">
              <span className="text-sm font-bold text-white">MZ</span>
            </div>
            <span className="text-lg font-bold text-gray-900">MyZenV2</span>
          </div>
          <button
            onClick={() => setIsMobileMenuOpen(!isMobileMenuOpen)}
            className="p-2 rounded-lg hover:bg-gray-100"
          >
            {isMobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
          </button>
        </div>
      </div>

      <div
        className={`print:hidden fixed inset-0 bg-black/50 z-30 lg:hidden transition-opacity ${
          isMobileMenuOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
        onClick={() => setIsMobileMenuOpen(false)}
      />

      <aside
        className={`print:hidden fixed top-0 left-0 h-full w-64 bg-white border-r border-gray-200 z-40 transition-transform lg:translate-x-0 ${
          isMobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex flex-col h-full">
          <div className="p-6 border-b border-gray-200">
            <div className="flex items-center space-x-3">
              <div className="w-10 h-10 bg-blue-500 rounded-xl flex items-center justify-center">
                <span className="text-lg font-bold text-white">MZ</span>
              </div>
              <div>
                <h1 className="text-xl font-bold text-gray-900">MyZenV2</h1>
                <p className="text-xs text-gray-500">B-Arm India</p>
              </div>
            </div>
          </div>

          <nav className="flex-1 p-4 space-y-1 overflow-y-auto">
            {navigation.map((item) => {
              const isActive = pathname === item.href
              return (
                <Link
                  key={item.name}
                  href={item.href}
                  onClick={() => setIsMobileMenuOpen(false)}
                  className={`flex items-center space-x-3 px-4 py-3 rounded-lg transition-colors ${
                    isActive
                      ? 'bg-blue-50 text-blue-600'
                      : 'text-gray-700 hover:bg-gray-50'
                  }`}
                >
                  <item.icon className="w-5 h-5" />
                  <span className="font-medium">{item.name}</span>
                </Link>
              )
            })}
          </nav>

          <div className="p-4 border-t border-gray-200 space-y-3">
            {snap && <p className="text-xs text-gray-500 px-1">Signed in as <b className="text-gray-700">{snap.manager.name}</b></p>}
            {snap && (
              <div className={`text-xs px-3 py-2 rounded-lg ${snap.mode === 'supabase' ? 'bg-green-50 text-green-700' : 'bg-amber-50 text-amber-700'}`}>
                {snap.mode === 'supabase' ? 'Live: Supabase connected' : 'Demo data (Supabase not configured)'}
              </div>
            )}
            <button
              onClick={toggleTheme}
              aria-pressed={dark}
              className="flex items-center space-x-3 px-4 py-2 w-full rounded-lg text-gray-700 hover:bg-gray-50 transition-colors"
            >
              {dark ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
              <span className="font-medium">{dark ? 'Light mode' : 'Dark mode'}</span>
            </button>
            <button
              onClick={handleLogout}
              className="flex items-center space-x-3 px-4 py-3 w-full rounded-lg text-red-600 hover:bg-red-50 transition-colors"
            >
              <LogOut className="w-5 h-5" />
              <span className="font-medium">Logout</span>
            </button>
          </div>
        </div>
      </aside>

      <main className="lg:pl-64 pt-16 lg:pt-0 print:pt-0 print:pl-0">
        <div className="p-6 lg:p-8">
          {snap?.warning && (
            <div className="mb-6 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">{snap.warning}</div>
          )}
          {children}
        </div>
      </main>
    </div>
  )
}
