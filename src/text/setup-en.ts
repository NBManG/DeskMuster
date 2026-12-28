import type { setup, SetupCauses } from './setup.ts';

/** The one check a person can do themselves when setup can't say what's wrong with an image. */
const elsewhere = 'the image starts in another virtual machine app';
const again = 'then create the computer again.';
const causes: SetupCauses = {
  missing: 'Can’t find the file you chose. It may have been moved. Choose it again.',
  changed: 'The original file changed while it was being copied. Close any app that’s using it, ' + again,
  path: 'DeskMuster couldn’t open this path. Use a short English file name. Move the image to a folder with an English name, such as D:\\images, then try again.',
  launch: 'DeskMuster couldn’t start the installer. Check that the image is still there and you can open it, then try again.',
  busy: 'The file is in use, or you don’t have permission to read it. Close any app that’s using it, then choose it again.',
  format: 'This file isn’t supported. Choose a qcow2, vhdx, vmdk, vdi or img file that already has an operating system on it.',
  root: 'Can’t find a system partition to use. The image must be unencrypted, with the system and personal files on the same ext4 partition.',
  system: 'For now, the image has to be 64-bit (amd64) Debian 13 with apt, systemd and Python 3.13. Choose a different one.',
  runtime: 'The system files that came with DeskMuster are too old for this image. Update DeskMuster, ' + again,
  compat: 'This version of DeskMuster doesn’t support Ubuntu 24.04 yet. Update DeskMuster or use a Debian 13 image.',
  account: 'The image has no regular account the AI can use. The account needs a home folder under /home and a primary group with the same name.',
  chain: 'DeskMuster couldn’t verify that this disk image is self-contained. Export it as a single file without snapshots in your virtual machine app and try again.',
  encrypted: 'The image is encrypted and can’t be read. Export an unencrypted copy from the original system first.',
  desktop: 'The desktop (X11 and Xfce) couldn’t be installed. Make sure the image’s package sources work and there’s enough disk space, ' + again,
  secure: 'DeskMuster couldn’t confirm that the AI has no admin rights. Use a Debian 13 image whose permissions haven’t been changed.',
  install: 'Some components couldn’t be installed. Make sure you’re online and the image’s package sources work, ' + again,
  check: 'The computer was set up but failed its final test of clicking and typing. Make sure ' + elsewhere + ' and you can type in it, ' + again,
  record: 'The test results couldn’t be saved to this PC. Make sure there’s enough disk space and the folder can be written to, ' + again,
  stopped: 'The computer shut down during setup. Make sure there’s enough disk space and you’re online, ' + again,
  'download-limit': 'The components didn’t finish downloading in 3 hours. Try a faster connection, ' + again,
  timeout: 'That step took too long. Make sure you’re online and ' + elsewhere + ', ' + again,
  interrupted: 'It can’t pick up where it left off. Choose the image and create the computer again.',
  cancelled: 'Setup canceled.',
  'no-measure': 'Couldn’t check how much memory is free, so nothing was started. Try again in a bit.',
  'no-memory': 'Not enough memory. Shut down a computer, then create this one again.',
  'no-disk': 'Not enough disk space. If this PC still has room, give the new computer a bigger disk. Otherwise, free up some space first.',
  'no-virtualization': 'Virtualization is turned off. In “Turn Windows features on or off”, select the Windows Hypervisor Platform checkbox and restart Windows. If that doesn’t help, turn on SVM or VT-x in the BIOS settings.',
  'no-image': 'The built-in system files are incomplete. Copy the whole image folder to %LOCALAPPDATA%\\DeskMuster\\images, ' + again,
  image: 'The image is incomplete or damaged. Export or download it again, ' + again,
  network: 'The connection dropped, and setup can’t pick up where it left off. Get back online, ' + again,
  download: 'The system files didn’t finish downloading. Check your connection and choose the image again. The download will pick up where it left off.',
  packages: 'The components didn’t finish downloading, and setup can’t pick up where it left off. Make sure you’re online and the image’s package sources work, ' + again,
  unknown: 'DeskMuster couldn’t tell why. Make sure you’re online and ' + elsewhere + ', ' + again,
};
const amount = (n: number) => n < 1e6 ? Math.floor(n / 1000) + ' KB' : Math.floor(n / 1e6) + ' MB';
export const setupEn: typeof setup = {
  steps: {
    read: 'Check the image file', boot: 'Start the installer', system: 'Identify the operating system', desktop: 'Check desktop components',
    account: 'Choose an account', copy: 'Copy the system', install: 'Download and install components (about 300 MB)',
    secure: 'Remove admin rights', check: 'Start up, then test the mouse and keyboard',
  },
  removed: ({ count, paths }) => `For safety, ${count} ${count === 1 ? 'setting' : 'settings'} that ran at startup ${count === 1 ? 'was' : 'were'} removed from the new computer (${paths.join(', ')}${count > paths.length ? ' and more' : ''}). The original image wasn’t changed.`,
  unsafe: ({ path, reason }) => reason === 'owner'
    ? `The AI’s account can change ${path} or a folder above it, which isn’t safe. In the original system, make them writable only by the administrator, ${again}`
    : reason === 'python' ? `${path} makes Python run unchecked code every time it starts. In the original system, remove that setting, ${again}`
      : `${path} runs with admin rights but loads a file that the AI’s account can change. In the original system, remove the line that loads that file, ${again}`,
  addDesktop: 'Setup will also install the Xfce components the image is missing.', installing: 'Downloading components',
  downloading: n => 'Downloading components, ' + n, unpack: 'Installing components',
  bytes: ({ done, total }) => amount(done) + (total ? ' of ' + amount(total) : ''),
  dismiss: 'Got it',
  cleanup: name => 'It isn’t fully canceled yet. I couldn’t tell whether ' + name + ' had been set up, so I haven’t deleted it. Select Cancel task again or reopen DeskMuster, and I’ll check once more.',
  preparing: 'Before the first start, setup installs what the AI needs to use this computer.',
  moving: 'Copying the system. Components will be downloaded next.',
  reassign: 'The computer you chose for this wasn’t set up. Choose another one, or tell me the name once you’ve created a new one.',
  space: (host, n) => host ? 'This PC needs ' + n + ' GB more disk space. Free some up, ' + again : 'The new computer needs ' + n + ' GB more disk space. Give it a bigger disk, ' + again,
  which: name => name + ' has more than one account. Which one should the AI use?',
  ready: name => name + ' is ready for tasks.', title: name => 'Set up ' + name,
  failed: (name, line, code, os) => {
    if (code === 'network' && (line === setupEn.steps.install || line === setupEn.installing)) code = 'packages';
    const why = Object.hasOwn(causes, code) ? causes[code as keyof SetupCauses] : causes.unknown;
    const found = code === 'system' && os ? 'The image has ' + os.replace(/^[a-z]/, letter => letter.toUpperCase()) + '. ' : '';
    return 'Setup for ' + name + ' stopped at “' + line + '”. ' + found + why;
  },
};
