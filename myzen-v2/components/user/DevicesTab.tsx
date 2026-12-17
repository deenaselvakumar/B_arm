'use client'

import { Monitor } from 'lucide-react'
import { Card, Empty, stampIST } from './ui'
import type { Device } from './useUserReport'

const ONLINE_MIN = 15

export default function DevicesTab({ devices, now, warnings, loading }: { devices: Device[]; now: string; warnings: string[]; loading: boolean }) {
  return (
    <Card title="Devices" testId="devices-tab">
      <p className="text-xs text-gray-500 mb-4">Reported by the desktop agent at sign-in and every few minutes while it runs. A device counts as online when it synced in the last {ONLINE_MIN} minutes. The IP is the address seen by the server, when available.</p>
      {warnings.filter((w) => w.startsWith('Devices')).map((w) => <p key={w} className="text-sm text-amber-700 mb-3">{w}</p>)}
      {loading && !devices.length ? <Empty>Loading devices…</Empty> : devices.length === 0 ? <Empty>No device has reported yet. It appears after the employee signs in on the desktop app (version with device reporting).</Empty> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-gray-500"><th className="pb-2 font-medium">Device</th><th className="pb-2 font-medium">OS</th><th className="pb-2 font-medium">Agent version</th><th className="pb-2 font-medium">Last sync</th><th className="pb-2 font-medium">IP</th><th className="pb-2 font-medium">Status</th></tr></thead>
            <tbody className="divide-y divide-gray-100">
              {devices.map((d) => {
                const online = Date.parse(now) - Date.parse(d.last_seen) <= ONLINE_MIN * 60000
                return (
                  <tr key={d.machine} data-testid="device-row">
                    <td className="py-2 text-gray-900"><span className="flex items-center gap-2"><Monitor className="w-4 h-4 text-indigo-600" />{d.machine}</span></td>
                    <td className="py-2 text-gray-700">{d.os ?? '-'}</td>
                    <td className="py-2 text-gray-700">{d.agent_version ?? '-'}</td>
                    <td className="py-2 text-gray-700">{stampIST(d.last_seen)}</td>
                    <td className="py-2 text-gray-700">{d.ip ?? 'Not available'}</td>
                    <td className="py-2"><span className={`px-2 py-0.5 rounded-full text-xs ${online ? 'bg-green-100 text-green-800' : 'bg-gray-100 text-gray-700'}`}>{online ? 'Online' : 'Offline'}</span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
