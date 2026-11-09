/* SPDX-License-Identifier: AGPL-3.0-or-later */
// The devices this computer knows: address and session cookie per alias, plus which one is current.
//
// The session cookie is a credential (it is what the browser holds after pairing): the file lives in the user's own
// config folder, is written owner-only where the OS has file modes, is replaced atomically, and its cookies never
// appear in any output of the tool.
import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function configDir(env = process.env) {
  if (env.NUCLEO_CONFIG_DIR) return env.NUCLEO_CONFIG_DIR;
  if (process.platform === 'win32') return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'nucleo');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'nucleo');
  return join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'nucleo');
}

const empty = () => ({ version: 1, current: null, devices: {} });

export function loadConfig(env = process.env) {
  const file = join(configDir(env), 'devices.json');
  let data;
  try { data = JSON.parse(readFileSync(file, 'utf8')); } catch { data = empty(); }
  if (!data || typeof data !== 'object' || typeof data.devices !== 'object' || !data.devices) data = empty();
  return {
    file,
    data,
    get(alias) { return Object.hasOwn(data.devices, alias) ? data.devices[alias] : null; },
    // the alias saved for a device address, if any
    aliasOf(url) { return Object.keys(data.devices).find((a) => data.devices[a].url === url) || null; },
    set(alias, entry) { data.devices[alias] = entry; },
    remove(alias) { delete data.devices[alias]; if (data.current === alias) data.current = Object.keys(data.devices)[0] || null; },
    save() { write(file, env, data); },
    // Change one saved device's fields, on top of what the file holds NOW: a long-running process (nucleo mcp,
    // nucleo watch) renewing its cookie must not write back an old copy over a `nucleo connect` made meanwhile.
    patch(alias, fields) {
      let disk;
      try { disk = JSON.parse(readFileSync(file, 'utf8')); } catch { disk = null; }
      if (!disk || typeof disk.devices !== 'object' || !disk.devices) disk = data;
      if (!Object.hasOwn(disk.devices, alias)) return;           // forgotten meanwhile: leave it forgotten
      Object.assign(disk.devices[alias], fields);
      if (Object.hasOwn(data.devices, alias)) Object.assign(data.devices[alias], fields);
      write(file, env, disk);
    },
  };
}

function write(file, env, data) {
  mkdirSync(configDir(env), { recursive: true, mode: 0o700 });
  const tmp = file + '.' + process.pid + '.' + Date.now() + '.tmp';
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
  try { chmodSync(tmp, 0o600); } catch {}
  renameSync(tmp, file);
}

// A short alias for a new device: its edition ("cardputer"), else "device"; "-2", "-3"… when taken.
export function freeAlias(cfg, base) {
  const b = String(base || 'device').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'device';
  if (!cfg.get(b)) return b;
  for (let i = 2; ; i++) if (!cfg.get(`${b}-${i}`)) return `${b}-${i}`;
}

export const validAlias = (a) => /^[a-z0-9][a-z0-9_-]{1,31}$/i.test(String(a));
