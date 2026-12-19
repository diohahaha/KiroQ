import { execFile } from 'child_process'
import { stat } from 'fs/promises'
import { win32 } from 'path'
import { VIDEO_EXTENSIONS } from '../../shared/types'
import { isPotPlayerPath } from './potplayerClock'

const userChoiceRoot = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\'
const defaultDropTarget = '{7CAD4875-0AB6-4178-9E77-7EFB04692A19}'

export function parsePotPlayerProgId(stdout: string): string | null {
  return /^\s*ProgId[ \t]+REG_SZ[ \t]+(PotPlayer(?:Mini)?(?:64)?\.[A-Za-z0-9_-]+)[ \t]*$/im.exec(stdout)?.[1] ?? null
}

/** Only the exact local, direct stock association is interchangeable with spawn(exe, [file]). */
export function parseDirectPotPlayerCommand(stdout: string, progId: string): string | null {
  if (/^\s*DelegateExecute\b/im.test(stdout)) return null
  const prefix = ('HKEY_CLASSES_ROOT\\' + progId + '\\shell\\open').toLowerCase()
  let section = ''
  let executable: string | null = null
  let dropTargetSeen = false
  let dropTargetValid = false
  for (const raw of stdout.split(/\r?\n/)) {
    const row = raw.trim()
    if (!row) continue
    if (/^HKEY_/i.test(row)) {
      section = row.toLowerCase()
      if (section !== prefix && section !== prefix+'\\command' && section !== prefix+'\\droptarget') return null
      if (section === prefix+'\\droptarget') dropTargetSeen = true
      continue
    }
    if (section === prefix+'\\droptarget') {
      if (row.toUpperCase() !== ('Clsid    REG_SZ    '+defaultDropTarget).toUpperCase() &&
          !/^Clsid[ \t]+REG_SZ[ \t]+\{7CAD4875-0AB6-4178-9E77-7EFB04692A19\}$/i.test(row)) return null
      dropTargetValid = true
    } else if (section === prefix+'\\command') {
      const match = /^\([^)]*\)[ \t]+REG_SZ[ \t]+"([a-z]:\\[^"%]+)"[ \t]+"%1"$/i.exec(row)
      if (executable || !match || !isPotPlayerPath(match[1])) return null
      executable = match[1]
    }
  }
  return dropTargetSeen && !dropTargetValid ? null : executable
}

function registry(...args: string[]): Promise<string> {
  return new Promise(resolve => {
    const binary = win32.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
    execFile(binary, ['query', ...args], { encoding:'utf8', windowsHide:true, timeout:2000 }, (err, stdout) => resolve(err ? '' : stdout))
  })
}

export async function resolveDefaultPotPlayer(videoPath: string): Promise<string | null> {
  if (process.platform !== 'win32') return null
  const ext = win32.extname(videoPath).toLowerCase()
  if (!VIDEO_EXTENSIONS.some(candidate => candidate === ext)) return null
  try {
    const progId = parsePotPlayerProgId(await registry(userChoiceRoot+ext+'\\UserChoice','/v','ProgId'))
    if (!progId) return null
    const direct = parseDirectPotPlayerCommand(await registry('HKCR\\'+progId+'\\shell\\open','/s'),progId)
    return direct && (await stat(direct)).isFile() ? direct : null
  } catch {
    return null
  }
}
