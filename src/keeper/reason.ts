import type { StartFail } from '../contract/index.ts';

// WHPX can report “No space left on device” even when the disk has room.
export function reason(words: string): StartFail {
  if (/^net ended$/m.test(words)) return 'network';
  if (/No accelerator found|invalid accelerator ['"]?whpx|whpx (?:is )?(?:not supported|not available|not installed)|failed to initialize whpx|Failed to query capabilities|WinHv(Platform|Emulation)/i.test(words)) return 'no-virtualization';
  if (/No space left on device|not enough space on the disk/i.test(words)) return 'no-disk';
  if (/not in qcow2 format|Image is corrupt|marked corrupt|could not load kernel|could not open '?[^\n]*(qcow2|vmlinuz|initrd)|could not read (qcow2|L1|refcount)|Could not (open|read) backing file|Unknown driver|Kernel panic|Unable to mount root/i.test(words)) return 'image';
  return 'unknown';
}

/** Copy only recognized diagnostics from the guest serial log. */
export function serialTail(serial: string): string {
  return serial.split(/[\r\n]+/).filter(Boolean).slice(-40).map((line) => {
    const text = line.trim().replace(/^\[\s*\d+\.\d+\]\s*/, '');
    if (/^(dm-check-failed \d{1,4}|deskmuster-pack: ok [a-f0-9]{16}, \d+ written|reboot: (Power down|Restarting system))$/.test(text)) return text;
    if (text.startsWith('deskmuster-pack: old')) return 'deskmuster-pack: old';
    if (text.startsWith('Kernel panic')) return 'Kernel panic';
    if (text.includes('Unable to mount root')) return 'Unable to mount root';
    return '[redacted]';
  }).join('\n').replace(/(\[redacted\]\n)+\[redacted\]/g, '[redacted]');
}

/** Strip echoed QEMU commands first. Drop any remaining paths and credentials. */
export function bootLog(text: string, token?: string): string {
  return text.trim().split(/[\r\n]+/).map((line) => {
    const message = line
      .replace(/^.*?qemu-system-x86_64(?:\.exe)?:\s*/i, '')
      .replace(/^-(?:accel|blockdev|drive|fw_cfg|kernel|initrd) .*?: (?=[A-Za-z])/, '')
      .replace(/'.*'|".*"/g, '<path>');
    return (token && message.includes(token)) || /[\\/]|authorization|bearer|token|credential/i.test(message) ? '[redacted]' : message;
  }).join('\n');
}
