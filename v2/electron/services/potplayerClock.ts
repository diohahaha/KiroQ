import { spawn } from 'child_process'
import { createInterface } from 'readline'
import { basename } from 'path'
import { performance } from 'perf_hooks'
import { PlaybackClock } from './playbackClock'
import type { PlaybackSample } from './playbackClock'

let stopActive: (() => void) | undefined

export function stopPlaybackTiming(): void {
  stopActive?.()
}

export function isPotPlayerPath(player: string): boolean {
  return /^PotPlayer(?:Mini)?(?:64)?\.exe$/i.test(basename(player))
}

export function startPlaybackTiming(pid: number, filePath: string, onElapsed: (ms: number, verifiedFile?: string) => void, onStopped: () => void, siblings: readonly string[] = []): void {
  stopPlaybackTiming()
  if (process.platform !== 'win32' || !Number.isSafeInteger(pid) || pid <= 0) return

  const script = psProbe(pid)
  const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const clock = new PlaybackClock(filePath, siblings)
  const lines = createInterface({ input: child.stdout })
  let closed = false
  let hadElapsed = false
  let latestLine = performance.now()
  let gotHeartbeat = false
  const stop = () => {
    if (closed) return
    closed = true
    clearInterval(idle)
    lines.close()
    child.kill()
    if (stopActive === stop) stopActive = undefined
    if (hadElapsed) onStopped()
  }
  stopActive = stop
  const idle = setInterval(() => {
    if (!gotHeartbeat && performance.now() - latestLine > 18000) stop()
  }, 2500)
  idle.unref()
  child.on('exit', stop)
  child.on('error', stop)
  lines.on('line', line => {
    if (closed) return
    latestLine = performance.now()
    gotHeartbeat = true
    try {
      const sample = JSON.parse(line) as PlaybackSample | null
      const elapsed = clock.observe(sample, latestLine, Date.now())
      if (elapsed > 0) { hadElapsed = true; onElapsed(elapsed, clock.verifiedCurrentFile()) }
      if (clock.isInvalidated()) stop()
    } catch {
      clock.observe(null, latestLine, Date.now())
    }
  })
}

// A single hidden, read-only subprocess per launch. The PID is always a number emitted by spawn.
export function psProbe(pid: number): string {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid player PID')
  return [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
    "Add-Type -AssemblyName System.Windows.Forms",
    "Add-Type -ReferencedAssemblies System.Windows.Forms,System.Drawing -TypeDefinition @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'using System.Windows.Forms;',
    'public static class KiroqPotClock {',
    '  [DllImport("user32.dll", SetLastError=true)] static extern IntPtr SendMessageTimeout(IntPtr h, uint msg, UIntPtr w, IntPtr l, uint flags, uint timeout, out UIntPtr result);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);',
    '  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder t, int size);',
    '  public static string Caption(IntPtr h) { var t = new StringBuilder(1024); GetWindowText(h,t,t.Capacity); return t.ToString(); }',
    '  public static long Read(IntPtr h, uint code) { UIntPtr r; return SendMessageTimeout(h,0x0400,(UIntPtr)code,IntPtr.Zero,2,180,out r)==IntPtr.Zero ? -1 : unchecked((long)r.ToUInt64()); }',
    '}',
    'public sealed class KiroqPotMediaPath : NativeWindow {',
    '  [StructLayout(LayoutKind.Sequential)] struct Packet { public UIntPtr Tag; public int Size; public IntPtr Data; }',
    '  [DllImport("user32.dll", EntryPoint="PostMessageW")] static extern bool PostMessage(IntPtr h, uint msg, UIntPtr w, IntPtr l);',
    '  uint senderPid; string reply;',
    '  public KiroqPotMediaPath() { var p = new CreateParams(); p.Parent = new IntPtr(-3); CreateHandle(p); }',
    '  public string Read(IntPtr player, uint pid) {',
    '    senderPid = 0; reply = null; Application.DoEvents(); senderPid = pid;',
    '    if (PostMessage(player, 0x0400, (UIntPtr)0x6020, Handle)) {',
    '      var wait = System.Diagnostics.Stopwatch.StartNew();',
    '      while (reply == null && wait.ElapsedMilliseconds < 135) { Application.DoEvents(); if (reply == null) System.Threading.Thread.Sleep(5); }',
    '    }',
    '    senderPid = 0; return reply;',
    '  }',
    '  protected override void WndProc(ref Message m) {',
    '    uint pid; if (m.Msg != 0x004A || senderPid == 0 || m.LParam == IntPtr.Zero ||',
    '        KiroqPotClock.GetWindowThreadProcessId(m.WParam, out pid)==0 || pid != senderPid) { base.WndProc(ref m); return; }',
    '    var p = (Packet)Marshal.PtrToStructure(m.LParam, typeof(Packet));',
    '    if (p.Tag.ToUInt64()!=0x6020 || p.Size<=0 || p.Size>32768 || p.Data==IntPtr.Zero) return;',
    '    var bytes = new byte[p.Size]; Marshal.Copy(p.Data,bytes,0,bytes.Length);',
    '    try { reply = new UTF8Encoding(false,true).GetString(bytes).TrimEnd((char)0); m.Result = new IntPtr(1); }',
    '    catch (DecoderFallbackException) { reply = null; }',
    '  }',
    '}',
    "'@",
    "$receiver = [KiroqPotMediaPath]::new()",
    "$startup = [Diagnostics.Stopwatch]::StartNew()",
    '$foundWindow = $false',
    '$launchedProcessStart = $null',
    'while ($true) {',
    '  try {',
    '    $player = Get-Process -Id '+pid+' -ErrorAction SilentlyContinue',
    '    if ($null -eq $player -or $player.ProcessName -notmatch "^PotPlayer(Mini)?(64)?$") { break }',
    '    $start = $player.StartTime.ToFileTimeUtc()',
    '    if ($null -eq $launchedProcessStart) { $launchedProcessStart = $start }',
    '    elseif ($launchedProcessStart -ne $start) { break }',
    '    $h = $player.MainWindowHandle',
    '    $owner = [uint32]0',
    '    if ($h -ne [IntPtr]::Zero -and [KiroqPotClock]::GetWindowThreadProcessId($h,[ref]$owner) -ne 0 -and $owner -eq '+pid+') {',
    '      $foundWindow = $true',
    '      $title = [KiroqPotClock]::Caption($h)',
    '      $mediaPath = $receiver.Read($h,$owner)',
    '      $state = [KiroqPotClock]::Read($h,0x5006)',
    '      $position = [KiroqPotClock]::Read($h,0x5004)',
    '      $duration = [KiroqPotClock]::Read($h,0x5002)',
    '      if ($state -eq [KiroqPotClock]::Read($h,0x5006) -and $title -ceq [KiroqPotClock]::Caption($h)) {',
    "        [Console]::WriteLine((@{handle=$h.ToInt64().ToString();title=$title;mediaPath=$mediaPath;state=$state;position=$position;duration=$duration} | ConvertTo-Json -Compress))",
    "      } else { [Console]::WriteLine('null') }",
    "    } elseif (!$foundWindow -and $startup.Elapsed.TotalSeconds -gt 12) { break }",
    "    else { [Console]::WriteLine('null') }",
    "  } catch { [Console]::WriteLine('null') }",
    '  Start-Sleep -Milliseconds 750',
    '}',
  ].join('\n')
}
