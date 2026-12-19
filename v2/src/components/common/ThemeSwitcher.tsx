/**
 * 主题切换组件：强调色色块按钮组（非下拉）。
 * 6 个常用预设（3 深 3 浅）+ 系统 + 自定义（任意颜色 + 自选深浅底）
 */
import { useState } from 'react'
import { useSettingsStore } from '@/state/settingsStore'
import type { ThemePresetKey } from '@shared/types'

const THEME_OPTIONS: { key: ThemePresetKey; label: string; color: string }[] = [
  { key: 'dark_blue',    label: '深蓝', color: '#3a6eaa' },
  { key: 'dark_purple',  label: '深紫', color: '#6a3aaa' },
  { key: 'dark_teal',    label: '深青', color: '#2a8a7a' },
  { key: 'light_blue',   label: '亮蓝', color: '#3a6eaa' },
  { key: 'light_purple', label: '亮紫', color: '#6a3aaa' },
  { key: 'light_teal',   label: '亮青', color: '#2a8a7a' },
  { key: 'system',       label: '系统', color: '#555588' },
]

export function ThemeSwitcher() {
  const themePreset = useSettingsStore(s => s.themePreset)
  const setThemePreset = useSettingsStore(s => s.setThemePreset)
  const customAccentColor = useSettingsStore(s => s.customAccentColor)
  const customAccentMode = useSettingsStore(s => s.customAccentMode)
  const setCustomAccent = useSettingsStore(s => s.setCustomAccent)
  const [pickerOpen, setPickerOpen] = useState(false)

  const isCustom = themePreset === 'custom'

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-1.5 items-center">
        {THEME_OPTIONS.map(opt => (
          <button
            key={opt.key}
            title={opt.label}
            onClick={() => setThemePreset(opt.key)}
            className="w-7 h-7 rounded-full border-2 transition-all duration-150 hover:scale-110"
            style={{
              backgroundColor: opt.color,
              borderColor: themePreset === opt.key ? 'var(--kq-text-primary)' : 'transparent',
              opacity: themePreset === opt.key ? 1 : 0.6,
              boxShadow: themePreset === opt.key ? `0 0 0 2px ${opt.color}44` : 'none',
            }}
          />
        ))}

        {/* 自定义：小色块本身就是当前自定义色，点一下选中并展开选色器 */}
        <button
          title="自定义"
          onClick={() => { setThemePreset('custom'); setPickerOpen(true) }}
          className="w-7 h-7 rounded-full border-2 transition-all duration-150 hover:scale-110 flex items-center justify-center text-[10px]"
          style={{
            backgroundColor: customAccentColor,
            borderColor: isCustom ? 'var(--kq-text-primary)' : 'transparent',
            opacity: isCustom ? 1 : 0.6,
            boxShadow: isCustom ? `0 0 0 2px ${customAccentColor}44` : 'none',
            color: '#fff',
          }}
        >
          ✎
        </button>
      </div>

      {isCustom && pickerOpen && (
        <div className="flex items-center gap-3 p-2 rounded" style={{ background: 'var(--kq-bg-card)', border: '1px solid var(--kq-border)' }}>
          <label className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--kq-text-dim)' }}>
            颜色
            <input
              type="color"
              value={customAccentColor}
              onChange={e => setCustomAccent(e.target.value, customAccentMode)}
              className="w-7 h-7 rounded cursor-pointer border-0 bg-transparent"
            />
          </label>
          <div className="flex gap-1">
            {(['dark', 'light'] as const).map(m => (
              <button
                key={m}
                onClick={() => setCustomAccent(customAccentColor, m)}
                className="px-2 py-1 text-xs rounded"
                style={{
                  background: customAccentMode === m ? 'var(--kq-accent)' : 'var(--kq-btn)',
                  color: customAccentMode === m ? '#fff' : 'var(--kq-text-dim)',
                }}
              >
                {m === 'dark' ? '深色底' : '浅色底'}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
